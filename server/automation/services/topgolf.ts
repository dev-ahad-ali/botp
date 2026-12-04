import type { AutomationService, ServiceView } from '../types';
import { waitForPage } from '../wait';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const sleepStoppable = async (ms: number, stop: () => boolean) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    await sleep(Math.min(100, deadline - Date.now()));
  }
  if (stop()) throw new Error('Stopped');
};

const pause = (stop: () => boolean, proxyEnabled = false) => sleepStoppable(proxyEnabled ? 25_000 : 10_000, stop);
const STEP_WAIT_MS = 5_000;

const AT_STAGE = `(stage) => {
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const phone = document.querySelector('#phone');
  const continueBtn = Array.from(document.querySelectorAll('form.auth-section button[type="submit"], button')).find((b) =>
    visible(b) && /continue/i.test((b.textContent || '').trim()));
  const otp = document.querySelector('#journey-otp');
  const otpVisible = visible(otp);
  const codeText = /enter the code sent to/i.test((document.body.innerText || ''));
  const codePage = otpVisible || codeText;
  if (stage === 'clean-phone') {
    const error = document.querySelector('.auth-error');
    return !!(visible(phone) && continueBtn && !codePage && !phone.value && !visible(error));
  }
  if (stage === 'phone') return !!(visible(phone) && continueBtn && !codePage);
  if (stage === 'next') return codePage;
  return false;
}`;

const SET_VALUE = `(el, value) => {
  if (!el) return false;
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
  return true;
}`;

/** Topgolf auto-detects the country from the full number, so only the phone field is filled. */
const FILL_PHONE = `(arg) => {
  const input = document.querySelector('#phone');
  if (!input) return false;
  const raw = String(arg.phone || '').trim();
  const digits = raw.replace(/\\D/g, '').replace(/^00/, '');
  const value = digits ? '+' + digits : '';
  const set = ${SET_VALUE};
  return set(input, value);
}`;

const READ_STATE = `() => {
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const country = document.querySelector('#phone-country');
  const phone = document.querySelector('#phone');
  const selected = country && country.selectedOptions && country.selectedOptions[0];
  const btn = Array.from(document.querySelectorAll('form.auth-section button[type="submit"], button')).find((b) =>
    visible(b) && /continue/i.test((b.textContent || '').trim()));
  const err = document.querySelector('#phone-error') || document.querySelector('.auth-error');
  return {
    country: ((selected && selected.textContent) || '').trim(),
    phone: ((phone && phone.value) || '').trim(),
    submitDisabled: !btn || !!btn.disabled,
    error: visible(err) ? (err.textContent || '').trim() : '',
  };
}`;

const READ_SERVER_ERROR = `() => {
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const main = document.querySelector('main.auth-page__main');
  if (main && main.getAttribute('aria-busy') === 'true') return '';
  const err = document.querySelector('.auth-error[aria-live="assertive"]');
  return visible(err) ? (err.textContent || '').trim() : '';
}`;

const SUBMIT = `() => {
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const btn = Array.from(document.querySelectorAll('form.auth-section button[type="submit"], button')).find((b) =>
    visible(b) && /continue/i.test((b.textContent || '').trim()));
  if (!btn || btn.disabled) return false;
  // The button is type="submit"; stop the browser's default reload while still
  // letting the app's own click/submit handlers run and advance to the next page.
  const form = btn.form || btn.closest('form');
  if (form) form.addEventListener('submit', (event) => event.preventDefault(), { once: true });
  btn.click();
  return true;
}`;

function fullNumber(number: { full?: string; phone?: string; national?: string; dialCode?: string }): string {
  const rawFull = (number.full || '').trim();
  if (rawFull) {
    const digits = rawFull.replace(/\D/g, '').replace(/^00/, '');
    return digits ? `+${digits}` : '';
  }
  const dial = String(number.dialCode || '').replace(/\D/g, '');
  const national = String(number.national || '').replace(/\D/g, '');
  if (dial && national) return `+${dial}${national}`;
  const rawPhone = (number.phone || '').trim();
  if (rawPhone) {
    const digits = rawPhone.replace(/\D/g, '').replace(/^00/, '');
    return digits ? `+${digits}` : '';
  }
  return national;
}

/**
 * Topgolf's PhoneInput parses a pasted `+...` number, auto-selects the country,
 * and reformats `#phone` to national format (stripping the dial code and sometimes
 * adding a trunk `0`), so verify against either full digits or national digits
 * matching the auto-selected country's dial code.
 */
function phoneMatches(wantDigits: string, enteredDigits: string, countryLabel: string): boolean {
  if (!enteredDigits) return false;
  if (enteredDigits === wantDigits) return true;
  const dialMatch = countryLabel.match(/\+(\d+)/);
  const dialDigits = dialMatch?.[1] || '';
  if (!dialDigits || !wantDigits.startsWith(dialDigits)) return false;
  const wantNational = wantDigits.slice(dialDigits.length);
  if (!wantNational) return false;
  return enteredDigits === wantNational || enteredDigits.replace(/^0+/, '') === wantNational.replace(/^0+/, '');
}

async function waitForStage(view: ServiceView, stage: 'phone' | 'next', stop: () => boolean, timeoutMs = 90_000) {
  await waitForPage(view, stop, {
    label: `Topgolf ${stage} page`,
    readyFn: AT_STAGE,
    arg: stage,
    timeoutMs,
    onPoll: stage === 'next'
      ? async (probe) => {
          if (probe.challenge || probe.ready) return;
          const serverError = await view.evaluate<string>(READ_SERVER_ERROR).catch(() => '');
          if (serverError) throw new Error(`Topgolf: ${serverError}`);
        }
      : undefined,
  });
}

export const topgolfService: AutomationService = {
  key: 'topgolf',
  name: 'Topgolf',
  startUrl: 'https://mobile.dev1.tee.topgolf.com/',
  usesTempMail: false,

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'phone', stop, timeoutMs ?? 90_000);
  },

  async run(ctx) {
    const { view, proxyEnabled, stepPause, number, log, stop } = ctx;

    // The environment can be applied after the previous reset, so confirm the page
    // and any verification challenge are settled before inspecting the phone form.
    await waitForPage(view, stop, {
      label: 'Topgolf phone page before round',
      readyFn: AT_STAGE,
      arg: 'phone',
      timeoutMs: 90_000,
    });

    const alreadyClean = await view.evaluate<boolean>(AT_STAGE, 'clean-phone').catch(() => false);
    if (!alreadyClean) {
      await view.goto(this.startUrl);
      await waitForStage(view, 'phone', stop);
    }
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    await pause(stop);

    const phone = fullNumber(number);
    await view.evaluate<boolean>(FILL_PHONE, { phone }).catch(() => false);
    await sleepStoppable(600, stop);

    const state = await view.evaluate<{ country: string; phone: string; submitDisabled: boolean; error: string }>(READ_STATE)
      .catch(() => ({ country: '', phone: '', submitDisabled: true, error: '' }));
    const enteredDigits = String(state.phone || '').replace(/\D/g, '');
    const wantDigits = phone.replace(/\D/g, '');
    if (!phoneMatches(wantDigits, enteredDigits, state.country)) {
      throw new Error(`Topgolf: full number was not entered (got "${state.phone}", country "${state.country}")`);
    }
    await log('full number entered; country auto-detected', {
      phone: state.phone,
      autoCountry: state.country || null,
    });

    const submitDeadline = Date.now() + 25_000;
    let submitted = false;
    while (Date.now() < submitDeadline) {
      if (stop()) return;
      submitted = await view.evaluate<boolean>(SUBMIT).catch(() => false);
      if (submitted) break;
      await sleep(250);
    }
    if (!submitted) {
      const latest = await view.evaluate<{ error: string }>(READ_STATE).catch(() => ({ error: '' }));
      throw new Error(latest.error ? `Topgolf: Continue disabled (${latest.error})` : 'Topgolf: Continue button not found or disabled');
    }
    await log('form submitted');

    await waitForStage(view, 'next', stop, 90_000);
    if (stop()) return;
    await log('verification code page reached; waiting for it to settle');
    await waitForPage(view, stop, {
      label: 'Topgolf verification page',
      timeoutMs: 90_000,
      settleMs: STEP_WAIT_MS,
    });
    await stepPause(proxyEnabled ? 25_000 : 10_000);
  },
};
