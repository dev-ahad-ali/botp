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

const pause = (stop: () => boolean, proxyEnabled = false) => sleepStoppable(proxyEnabled ? 25_000 : 10_000, stop);

/** After submit/code-screen transition and after returning to base URL. */
const STEP_WAIT_MS = 5_000;

const AT_STAGE = `(stage) => {
  const text = (document.body && document.body.innerText || '').toLowerCase();
  const phoneInput = document.querySelector('#telInput') || document.querySelector('input[type="tel"]');
  const sendBtn = document.querySelector('#phoneSUSIVerificationControl_but_send_code');
  const codeInput = document.querySelector('#verificationCode') || document.querySelector('input[autocomplete="one-time-code"]');
  const phoneVisible = !!(phoneInput && phoneInput.offsetParent !== null);
  const codeVisible = !!(codeInput && codeInput.offsetParent !== null);
  const sendVisible = !!(sendBtn && sendBtn.offsetParent !== null);
  if (stage === 'phone') return phoneVisible || sendVisible;
  if (stage === 'code') return codeVisible || text.includes('enter your verification code') || text.includes('verification code has been sent');
  return false;
}`;

const SET_VALUE = `(el, value) => {
  if (!el) return false;
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('keyup', { bubbles: true }));
  return true;
}`;

const FILL_PHONE = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('#telInput')
    || document.querySelector('input[type="tel"]')
    || document.querySelector('#mfaPhoneNumber');
  if (!input) return false;
  const digits = (value) => String(value || '').replace(/\\D/g, '');

  // intl-tel-input parses the dial code and selects the matching country.
  const iti = window.intlTelInput;
  if (iti && typeof iti.setNumber === 'function') {
    try { iti.setNumber(arg.phone); } catch (error) { /* fall back to direct fill */ }
  }
  if (digits(input.value) !== digits(arg.phone)) set(input, arg.phone);

  // The page listens for change/keyup to copy the normalized value into #mfaPhoneNumber.
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.dispatchEvent(new Event('keyup', { bubbles: true }));

  const hidden = document.querySelector('#mfaPhoneNumber');
  if (hidden && hidden !== input && !hidden.value) set(hidden, input.value || arg.phone);
  return true;
}`;

const READ_PHONE = `() => {
  const input = document.querySelector('#telInput')
    || document.querySelector('input[type="tel"]')
    || document.querySelector('#mfaPhoneNumber');
  return ((input && input.value) || '').trim();
}`;

const SUBMIT_PHONE = `() => {
  const btn = document.querySelector('#phoneSUSIVerificationControl_but_send_code')
    || Array.from(document.querySelectorAll('button')).find((b) =>
      /continue|send code/i.test((b.textContent || b.innerText || '').trim()));
  if (btn && !btn.disabled) { btn.click(); return true; }
  return false;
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

export const bumrungradService: AutomationService = {
  key: 'bumrungrad',
  name: 'Bumrungrad',
  startUrl: 'https://auth.bumrungrad.com/bhcustomer.onmicrosoft.com/oauth2/v2.0/authorize?p=B2C_1A_WEBSITE_PHONESUSI&client_id=f69ed5ba-0572-474a-81ca-85a78c63c117&nonce=defaultNonce&redirect_uri=https%3A%2F%2Fwww.bumrungrad.com%2Faccount%2FloadingProfile&scope=openid&response_type=id_token&prompt=login',
  usesTempMail: false,

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'phone', stop, timeoutMs ?? 90_000);
  },

  async run(ctx) {
    const { view, proxyEnabled, stepPause, number, log, stop } = ctx;

    await view.goto(this.startUrl);
    await waitForStage(view, 'phone', stop, 90_000);
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    await pause(stop);

    const dialCode = number.dialCode
      ? (number.dialCode.startsWith('+') ? number.dialCode : `+${number.dialCode}`)
      : '';
    const fullNumber = number.full || `${dialCode}${number.national}`;
    await view.evaluate<boolean>(FILL_PHONE, { phone: fullNumber });
    await pause(stop);
    // Let intl-tel-input/B2C validation settle and auto-detect country.
    await sleepStoppable(800, stop);

    const entered = await view.evaluate<string>(READ_PHONE);
    const digits = (v: string) => (v || '').replace(/\D/g, '');
    if (!entered || (digits(entered) && digits(fullNumber) && digits(entered) !== digits(fullNumber) && !digits(fullNumber).endsWith(digits(entered)))) {
      // Some intl-tel-input setups reformat; accept if meaningful digits were entered.
      await log(`phone input value: ${entered}`);
    }

    await log(`full number entered: ${fullNumber} (country auto-detected by site)`);

    // The continue/send-code button can stay disabled briefly while validation runs.
    const submitDeadline = Date.now() + 25_000;
    let submitted = false;
    while (Date.now() < submitDeadline) {
      if (stop()) return;
      submitted = await view.evaluate<boolean>(SUBMIT_PHONE);
      if (submitted) break;
      await sleep(250);
    }
    if (!submitted) throw new Error('Bumrungrad: continue button not found or disabled');
    await log(`phone submitted: ${fullNumber}`);

    // After submit, wait for the next screen/code form, then let it settle.
    await waitForStage(view, 'code', stop, 90_000);
    if (stop()) return;
    await log('next screen reached; waiting for it to settle');
    await waitForPage(view, stop, {
      label: 'Bumrungrad verification page',
      timeoutMs: 90_000,
      settleMs: STEP_WAIT_MS,
    });
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    if (stop()) return;

    // Return to the base URL and wait for the phone form before the next round.
    await view.goto(this.startUrl);
    await waitForStage(view, 'phone', stop, 90_000);
    await log('returned to base URL; phone form ready');
    await waitForPage(view, stop, {
      label: 'Bumrungrad start page',
      timeoutMs: 90_000,
      settleMs: STEP_WAIT_MS,
    });
    await stepPause(proxyEnabled ? 25_000 : 10_000);
  },
};
