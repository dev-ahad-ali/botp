import type { ServiceView } from './types';

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Sleep that aborts quickly when Stop is pressed. */
export const sleepStoppable = async (ms: number, stop: () => boolean) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    await sleep(Math.min(100, deadline - Date.now()));
  }
  if (stop()) throw new Error('Stopped');
};

export type PageProbe = {
  ready: boolean;
  challenge: boolean;
  readyState: string;
  url: string;
  title: string;
  textLength: number;
};

/**
 * Runs in the page. `ready` is only true once the document has left the loading
 * state, has actual content, and is not showing a browser-verification interstitial.
 * Challenge pages are waited out, not bypassed.
 */
const PAGE_PROBE = String.raw`
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return false;
    const rect = el.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  };
  const bodyText = ((document.body && document.body.innerText) || '').trim();
  const challengeSelectors = [
    '#cf-challenge-running',
    '.cf-browser-verification',
    '#challenge-running',
    '#challenge-stage',
    '#challenge-form',
    'iframe[src*="challenges.cloudflare.com"]',
  ];
  const challengeNode = challengeSelectors.some((selector) =>
    Array.from(document.querySelectorAll(selector)).some(visible)
  );
  const challengeText = /just a moment|checking your browser|verify you are human|verifying you are human|attention required|enable javascript and cookies to continue|complete the security check|security verification|please wait while we check/i.test(bodyText);
  const challenge = challengeNode || challengeText;
  const readyState = document.readyState;
  const pageReady = readyState !== 'loading' && bodyText.length > 0;
`;

export type WaitForPageOptions = {
  label: string;
  /** A JavaScript arrow function that returns true when the target screen is usable. */
  readyFn?: string;
  arg?: unknown;
  timeoutMs?: number;
  pollMs?: number;
  /** Extra uninterrupted settle time after the target screen becomes ready. */
  settleMs?: number;
  onPoll?: (probe: PageProbe) => void | Promise<void>;
};

async function probePage(view: ServiceView, readyFn: string, arg: unknown): Promise<PageProbe | null> {
  return view.evaluate<PageProbe>(
    `(arg) => {
      ${PAGE_PROBE}
      let target = false;
      try {
        target = !!(${readyFn})(arg);
      } catch (error) {
        target = false;
      }
      return {
        ready: target && pageReady && !challenge,
        challenge,
        readyState,
        url: location.href,
        title: document.title || '',
        textLength: bodyText.length,
      };
    }`,
    arg,
  ).catch(() => null);
}

/**
 * Polls the page until it is loaded, challenge-free, and (optionally) the target
 * screen is present. This is intentionally bounded: a challenge that does not
 * clear becomes a clear error instead of an automation racing through a blank page.
 */
export async function waitForPage(
  view: ServiceView,
  stop: () => boolean,
  options: WaitForPageOptions,
): Promise<PageProbe> {
  const {
    label,
    readyFn = '() => true',
    arg = null,
    timeoutMs = 90_000,
    pollMs = 250,
    settleMs = 0,
    onPoll,
  } = options;
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  let last: PageProbe | null = null;
  let settled = false;

  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    const probe = await probePage(view, readyFn, arg);
    if (probe) {
      last = probe;
      await onPoll?.(probe);
    }
    if (probe?.ready) {
      if (settleMs > 0 && !settled) {
        // Let the page finish its own post-load work, then confirm it did not
        // immediately replace the form with a verification challenge.
        settled = true;
        await sleepStoppable(settleMs, stop);
        const afterSettle = await probePage(view, readyFn, arg);
        if (afterSettle) {
          last = afterSettle;
          await onPoll?.(afterSettle);
        }
        if (afterSettle?.ready) return afterSettle;
        continue;
      }
      return probe;
    }
    await sleepStoppable(pollMs, stop);
  }

  const elapsed = Math.round((Date.now() - startedAt) / 1000);
  const reason = last?.challenge
    ? ' (a verification/CAPTCHA challenge is still visible; complete it in the embedded browser and retry)'
    : last && last.readyState === 'loading'
      ? ' (the page is still loading)'
      : '';
  throw new Error(`${label}: page not ready after ${elapsed}s${reason}${last?.url ? ` [${last.url}]` : ''}`);
}
