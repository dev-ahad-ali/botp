import type { AutomationService, ServiceView } from '../types';
import { waitForPage } from '../wait';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Pauses that abort immediately when Stop is pressed. */
const sleepStoppable = async (ms: number, stop: () => boolean) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    await sleep(Math.min(100, deadline - Date.now()));
  }
  if (stop()) throw new Error('Stopped');
};

const START_URL =
  'https://auth.bumrungrad.com/bhcustomer.onmicrosoft.com/oauth2/v2.0/authorize?p=B2C_1A_WEBSITE_PHONESUSI&client_id=f69ed5ba-0572-474a-81ca-85a78c63c117&nonce=defaultNonce&redirect_uri=https%3A%2F%2Fwww.bumrungrad.com%2Faccount%2FloadingProfile&scope=openid&response_type=id_token&prompt=login';

const DOC = `
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.05));
  };
  const q = (sel) => Array.from(document.querySelectorAll(sel)).filter(visible);
  const textOf = (el) => ((el?.innerText || el?.textContent || el?.value || '') + '').replace(/\\s+/g, ' ').trim();
  const digits = (value) => String(value || '').replace(/\\D/g, '');
  const setVal = (el, value) => {
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    if (setter) setter.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('keyup', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return true;
  };
  const clickEl = (el) => {
    if (!el) return false;
    el.scrollIntoView?.({ block: 'center' });
    for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) {
      const Ctor = type.startsWith('pointer') && typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
      try { el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window })); } catch {}
    }
    return true;
  };
`;

const AT_STAGE = `(stage) => {
  ${DOC}
  const phoneInput = document.querySelector('#telInput') || document.querySelector('input[type="tel"]') || document.querySelector('#mfaPhoneNumber');
  const sendBtn = document.querySelector('#phoneSUSIVerificationControl_but_send_code');
  const codeInput = document.querySelector('#verificationCode') || document.querySelector('input[autocomplete="one-time-code"]');
  const resendBtn = document.querySelector('#phoneSUSIVerificationControl_but_send_new_code');
  const phoneVisible = !!(phoneInput && visible(phoneInput));
  const codeVisible = !!(codeInput && visible(codeInput));
  const sendVisible = !!(sendBtn && visible(sendBtn) && sendBtn.getAttribute('aria-hidden') !== 'true');
  const resendVisible = !!(resendBtn && visible(resendBtn) && resendBtn.getAttribute('aria-hidden') !== 'true');
  const restarting = !!window.__bmRestarting;
  // Form 2 still keeps the phone input visible, so use the Resend button to tell the stages apart.
  if (stage === 'phone') return !restarting && !resendVisible && (phoneVisible || sendVisible);
  if (stage === 'code') return !restarting && !sendVisible && (codeVisible || resendVisible);
  return false;
}`;

const FILL_PHONE = `(arg) => {
  ${DOC}
  const input = document.querySelector('#telInput')
    || document.querySelector('input[type="tel"]')
    || document.querySelector('#mfaPhoneNumber');
  if (!input) return { ok: false, reason: 'phone-input-not-found' };

  const full = String(arg.phone || '').trim();
  // intl-tel-input parses the dial code and selects the matching country.
  const iti = window.intlTelInputGlobals?.getInstance?.(input) || window.intlTelInput?.getInstance?.(input) || window.iti || window.intlTelInput;
  if (iti && typeof iti.setNumber === 'function') {
    try { iti.setNumber(full); } catch {}
  }
  if (digits(input.value) !== digits(full)) setVal(input, full);
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.dispatchEvent(new Event('keyup', { bubbles: true }));

  const hidden = document.querySelector('#mfaPhoneNumber');
  if (hidden && hidden !== input) {
    // Keep hidden in sync; page code usually copies the normalized value on change.
    if (!hidden.value || digits(hidden.value) !== digits(full)) setVal(hidden, input.value || full);
  }
  return { ok: true, value: input.value || '' };
}`;

const READ_PHONE_STATE = `() => {
  ${DOC}
  const input = document.querySelector('#telInput')
    || document.querySelector('input[type="tel"]')
    || document.querySelector('#mfaPhoneNumber');
  // Only visible messages count: the form keeps hidden validation templates in the DOM.
  const errorText = q('.bm-validation__message, .error, [class*="error"], [role="alert"]')
    .map((el) => textOf(el))
    .join(' | ');
  const hasInvalid = /please enter a valid phone number|invalid phone|valid phone number/i.test(errorText);
  const btn = document.querySelector('#phoneSUSIVerificationControl_but_send_code')
    || Array.from(document.querySelectorAll('button')).find((b) => /continue|send code/i.test(textOf(b)));
  return {
    value: ((input && input.value) || '').trim(),
    invalid: hasInvalid,
    continueEnabled: !!(btn && !btn.disabled && visible(btn)),
  };
}`;

const SUBMIT_PHONE = `() => {
  ${DOC}
  const btn = document.querySelector('#phoneSUSIVerificationControl_but_send_code')
    || q('button').find((b) => /^continue$/i.test(textOf(b)) || /send code/i.test(textOf(b)));
  if (!btn) return { ok: false, reason: 'continue-not-found' };
  if (btn.disabled) return { ok: false, reason: 'continue-disabled' };
  clickEl(btn);
  return { ok: true, text: textOf(btn).slice(0, 40) };
}`;

const CLICK_RESEND_CODE = `() => {
  ${DOC}
  const btn = document.querySelector('#phoneSUSIVerificationControl_but_send_new_code')
    || q('button').find((b) => /resend code|send new code/i.test(textOf(b)) || /resend/i.test((b.getAttribute('aria-label')||'')));
  if (!btn) return { ok: false, reason: 'resend-not-found' };
  if (btn.disabled || btn.getAttribute('aria-hidden') === 'true') return { ok: false, reason: 'resend-disabled' };
  clickEl(btn);
  return { ok: true, text: textOf(btn).slice(0, 40) };
}`;

async function waitForStage(
  view: ServiceView,
  stage: 'phone' | 'code',
  stop: () => boolean,
  timeoutMs = 90_000,
) {
  await waitForPage(view, stop, {
    label: `Bumrungrad ${stage} page`,
    readyFn: AT_STAGE,
    arg: stage,
    timeoutMs,
  });
}

function fullPhoneNumber(number: { full?: string; dialCode?: string; national?: string; phone?: string }) {
  const full = (number.full || '').trim();
  if (full) return full.startsWith('+') ? full : `+${full.replace(/\D/g, '')}`;
  const dial = (number.dialCode || '').trim();
  const dialNorm = dial ? (dial.startsWith('+') ? dial : `+${dial}`) : '';
  return `${dialNorm}${(number.national || number.phone || '').replace(/\D/g, '')}`;
}

async function waitForPhoneOutcome(
  view: ServiceView,
  stop: () => boolean,
  timeoutMs = 20_000,
): Promise<'code' | 'invalid' | 'timeout'> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (stop()) throw new Error('Stopped');
    const stage = await view.evaluate<boolean>(AT_STAGE, 'code').catch(() => false);
    if (stage) return 'code';
    const state = await view.evaluate<{ invalid: boolean }>(READ_PHONE_STATE).catch(() => ({ invalid: false }));
    if (state.invalid) return 'invalid';
    await sleep(300);
  }
  return 'timeout';
}

export const bumrungradService: AutomationService = {
  key: 'bumrungrad',
  name: 'Bumrungrad',
  startUrl: START_URL,
  usesTempMail: false,
  rotateRangeEveryNumbers: 5,
  noResetOnFailure: true,

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'phone', stop, timeoutMs ?? 90_000);
  },

  async run(ctx) {
    const { view, stepPause, waitMs, log, stop } = ctx;
    const pageSettleMs = waitMs('page_settle');
    const actionPauseMs = waitMs('action_pause');

    const waitStoppable = async (ms: number) => {
      await sleepStoppable(ms, stop);
    };

    const goToBase = async (opts?: { force?: boolean }) => {
      const force = opts?.force ?? false;
      if (!force) {
        const onPhone = await view.evaluate<boolean>(AT_STAGE, 'phone').catch(() => false);
        if (onPhone) {
          await stepPause(pageSettleMs);
          return;
        }
        const onCode = await view.evaluate<boolean>(AT_STAGE, 'code').catch(() => false);
        if (onCode) return;
      }
      // Mark the outgoing document so the stage wait cannot succeed on the old code screen
      // before the reload has produced a fresh form-1 document.
      await view.evaluate('() => { window.__bmRestarting = true; }').catch(() => undefined);
      if (view.reload) await view.reload(START_URL);
      else await view.goto(START_URL);
      await waitForStage(view, 'phone', stop, 90_000);
      await stepPause(pageSettleMs);
    };

    const resendTriesRaw = (ctx.getConfig?.('service_resend_tries_bumrungrad') ?? '').trim();
    const parsedResendTries = Number(resendTriesRaw);
    const resendTries = Number.isFinite(parsedResendTries) && parsedResendTries >= 0
      ? Math.floor(parsedResendTries)
      : 4;

    let currentNumber = ctx.number;

    // Initial load (normal flow). On later failures we recover without reloading/resetting.
    await goToBase();

    while (!stop()) {
      try {
        const fullNumber = () => fullPhoneNumber(currentNumber);
        await log(`bumrungrad: entering full number: ${fullNumber()}`);

        let accepted = false;
        for (let attempt = 0; attempt < 8 && !stop(); attempt++) {
          // Ensure we're on the phone form; if we ended up on code screen, finish its cycle.
          const onCode = await view.evaluate<boolean>(AT_STAGE, 'code').catch(() => false);
          if (onCode) {
            accepted = true;
            break;
          }

          const onPhone = await view.evaluate<boolean>(AT_STAGE, 'phone').catch(() => false);
          if (!onPhone) {
            // Unknown state: wait briefly for page to settle, then continue (no reload).
            await waitStoppable(1_000);
            continue;
          }

          const phone = fullNumber();
          const filled = await view.evaluate<{ ok: boolean; reason?: string }>(FILL_PHONE, { phone }).catch((e) => ({ ok: false as const, reason: String(e) }));
          if (!filled.ok) {
            await log(`bumrungrad: phone input not ready (${filled.reason || 'unknown'}), retrying`);
            await waitStoppable(1_000);
            continue;
          }

          // Let intl-tel-input/B2C validation settle and auto-detect country.
          await stepPause(waitMs('validation_wait'));
          await waitStoppable(1_000);

          let state = await view.evaluate<{ value: string; invalid: boolean; continueEnabled: boolean }>(READ_PHONE_STATE).catch(() => ({ value: '', invalid: false, continueEnabled: false }));
          if (state.invalid) {
            await log('bumrungrad: invalid phone number detected, changing number/range', { value: state.value, attempt: attempt + 1 });
            currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
            await log(`bumrungrad: trying next number: ${fullNumber()}`);
            continue;
          }

          // Click continue when enabled.
          const submitDeadline = Date.now() + Math.max(pageSettleMs, 12_000);
          let submitted = false;
          while (Date.now() < submitDeadline && !stop()) {
            const res = await view.evaluate<{ ok: boolean; reason?: string }>(SUBMIT_PHONE).catch(() => ({ ok: false as const, reason: 'eval-error' }));
            if (res.ok) {
              submitted = true;
              await log(`bumrungrad: phone submitted: ${fullNumber()}`);
              break;
            }
            if (res.reason === 'continue-disabled') {
              state = await view.evaluate<{ value: string; invalid: boolean; continueEnabled: boolean }>(READ_PHONE_STATE).catch(() => state);
              if (state.invalid) break;
              await sleep(300);
              continue;
            }
            await sleep(250);
          }

          if (!submitted) {
            const latest = await view.evaluate<{ invalid: boolean; value: string }>(READ_PHONE_STATE).catch(() => ({ invalid: false, value: '' }));
            if (latest.invalid) {
              await log('bumrungrad: invalid phone number (continue disabled), changing number/range', { value: latest.value });
              currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
              continue;
            }
            // No reload: wait and try again with a new number.
            await log('bumrungrad: continue not ready, switching number and retrying');
            currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
            await waitStoppable(1_000);
            continue;
          }

          const outcome = await waitForPhoneOutcome(view, stop, 20_000);
          if (outcome === 'code') {
            accepted = true;
            break;
          }
          if (outcome === 'invalid') {
            await log('bumrungrad: invalid phone number after submit; changing number/range');
            currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
            continue;
          }

          // Timeout: stay on page, switch number and retry (no reload).
          const invalid = await view.evaluate<{ invalid: boolean }>(READ_PHONE_STATE).catch(() => ({ invalid: false }));
          if (invalid.invalid) {
            await log('bumrungrad: invalid phone number after timeout; changing number/range');
            currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
            continue;
          }
          await log('bumrungrad: no code screen after submit, switching number and retrying');
          currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
          await waitStoppable(1_000);
          continue;
        }

        if (stop()) return;
        if (!accepted) {
          // Couldn't get through; try a fresh number without reloading.
          await log('bumrungrad: could not reach code screen, switching number and continuing');
          currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
          await waitStoppable(1_000);
          continue;
        }

        // Form 2: wait 2s then click Resend code, then 16s + click for each remaining try.
        if (resendTries > 0) {
          await log(`bumrungrad: code screen reached; starting resend-code cycle (${resendTries} tries)`);
          await waitStoppable(2_000);
          let resend = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_RESEND_CODE).catch(() => ({ ok: false as const, reason: 'eval-error' }));
          if (!resend.ok) {
            await log(`bumrungrad: first resend not clicked (${resend.reason || 'unknown'})`);
          } else {
            await log(`bumrungrad: resend code clicked (1/${resendTries})`);
          }

          for (let i = 2; i <= resendTries && !stop(); i++) {
            await waitStoppable(16_000);
            resend = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_RESEND_CODE).catch(() => ({ ok: false as const, reason: 'eval-error' }));
            if (!resend.ok) {
              // Try waiting a bit more for button to enable.
              const deadline = Date.now() + 10_000;
              while (!stop() && Date.now() < deadline) {
                await waitStoppable(500);
                resend = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_RESEND_CODE).catch(() => ({ ok: false as const, reason: 'eval-error' }));
                if (resend.ok) break;
              }
            }
            if (resend.ok) await log(`bumrungrad: resend code clicked (${i}/${resendTries})`);
            else await log(`bumrungrad: resend code not clicked (${i}/${resendTries}): ${resend.reason || 'unknown'}`);
          }
        } else {
          await log('bumrungrad: code screen reached; resend tries = 0, skipping resend clicks');
        }

        if (stop()) return;
        await waitStoppable(1_000);
        await log('bumrungrad: restarting flow from base URL');
        currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
        await goToBase({ force: true });
      } catch (err) {
        if (stop()) return;
        const message = err instanceof Error ? err.message : String(err);
        await log(`bumrungrad: error, switching number and continuing without reload: ${message}`);
        // Never reset/reload on failure: just rotate range/get a new number and continue.
        currentNumber = await ctx.getNextNumber().catch(() => currentNumber);
        await waitStoppable(1_000);
      }
    }
  },
};
