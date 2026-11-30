import type { AutomationService, ServiceView } from '../types';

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

const pause = (stop: () => boolean) => sleepStoppable(400, stop);

/** OpenAI form 1 must settle for a few seconds before the next phone attempt. */
const FORM1_SETTLE_MS = 5_000;

/** Once the code form is reached, stay on it briefly without touching it. */
const CODE_FORM_WAIT_MS = 2_500;

const AT_STAGE = `(stage) => {
  const text = (document.body && document.body.innerText || '').toLowerCase();
  const phoneStart = Array.from(document.querySelectorAll('button')).some((b) =>
    (b.textContent || b.innerText || '').toLowerCase().includes('continue with phone'));
  const phoneForm = !!document.querySelector('#login-phone') || !!document.querySelector('input[name="phone"]');
  const passwordForm = !!document.querySelector('input[type="password"][name="new-password"]')
    || !!document.querySelector('input[autocomplete="new-password"]')
    || (text.includes('create a password') && !!document.querySelector('input[type="password"]'));
  if (stage === 'start') return phoneStart && !phoneForm && !passwordForm;
  if (stage === 'phone') return phoneForm;
  if (stage === 'password') return passwordForm;
  return false;
}`;

/** The "Check your phone" page rendered after the password form is submitted. */
const AT_CODE_FORM = `() => {
  const text = (document.body && document.body.innerText || '').toLowerCase();
  const codeInput = !!document.querySelector('input[name="code"]')
    || !!document.querySelector('input[autocomplete="one-time-code"]')
    || !!document.querySelector('input[inputmode="numeric"][placeholder="code"]');
  const contactForm = !!document.querySelector('form[action*="/contact-verification"]');
  const heading = Array.from(document.querySelectorAll('h1')).some((h) =>
    (h.textContent || h.innerText || '').toLowerCase().includes('check your phone'));
  const resend = Array.from(document.querySelectorAll('button')).some((b) =>
    (b.textContent || b.innerText || '').toLowerCase().includes('resend text message'));
  return codeInput && (contactForm || heading || resend || text.includes('verification code'));
}`;

const SET_VALUE = `(el, value) => {
  if (!el) return false;
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}`;

const CLICK_PHONE = `() => {
  const button = Array.from(document.querySelectorAll('button')).find((b) =>
    (b.textContent || b.innerText || '').trim().toLowerCase().includes('continue with phone'));
  if (button && !button.disabled) { button.click(); return true; }
  return false;
}`;

const FILL_PHONE = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('#login-phone')
    || document.querySelector('input[name="phone"]')
    || document.querySelector('input[autocomplete="tel-national"]');
  return set(input, arg.phone);
}`;

const READ_PHONE = `() => {
  const input = document.querySelector('#login-phone')
    || document.querySelector('input[name="phone"]')
    || document.querySelector('input[autocomplete="tel-national"]');
  return ((input && input.value) || '').trim();
}`;

const SUBMIT_PHONE = `() => {
  const phone = document.querySelector('#login-phone') || document.querySelector('input[name="phone"]');
  const form = (phone && phone.closest('form')) || document.querySelector('form');
  if (!form) return false;
  const button = Array.from(form.querySelectorAll('button[type="submit"]'))
    .find((b) => (b.textContent || b.innerText || '').trim().toLowerCase() === 'continue')
    || form.querySelector('button[type="submit"]');
  if (button && !button.disabled) { button.click(); return true; }
  return false;
}`;

const FILL_PASSWORD = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('input[type="password"][name="new-password"]')
    || document.querySelector('input[autocomplete="new-password"]')
    || document.querySelector('input[type="password"]');
  return set(input, arg.password);
}`;

const READ_PASSWORD = `() => {
  const input = document.querySelector('input[type="password"][name="new-password"]')
    || document.querySelector('input[autocomplete="new-password"]')
    || document.querySelector('input[type="password"]');
  return ((input && input.value) || '').trim();
}`;

const SUBMIT_PASSWORD = `() => {
  const password = document.querySelector('input[type="password"]');
  const form = (password && password.closest('form')) || document.querySelector('form');
  if (!form) return false;
  const button = Array.from(form.querySelectorAll('button[type="submit"]'))
    .find((b) => (b.textContent || b.innerText || '').trim().toLowerCase() === 'continue')
    || form.querySelector('button[type="submit"]');
  if (button && !button.disabled) { button.click(); return true; }
  return false;
}`;

export async function waitForStage(
  view: ServiceView,
  stage: 'start' | 'phone' | 'password' | 'code',
  stop: () => boolean,
  timeoutMs = 45_000,
) {
  const detector = stage === 'code' ? AT_CODE_FORM : AT_STAGE;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    if (await view.evaluate<boolean>(detector, stage)) return;
    await sleep(250);
  }
  throw new Error(`OpenAI: ${stage} stage not reached`);
}

export const openaiService: AutomationService = {
  key: 'openai',
  name: 'OpenAI',
  startUrl: 'https://platform.openai.com/login',
  usesTempMail: false,

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'start', stop, timeoutMs ?? 30_000);
    // Form 1 has a CAPTCHA/session token that needs a moment before the next attempt.
    await sleepStoppable(FORM1_SETTLE_MS, stop);
  },

  async run(ctx) {
    const { view, password, number, log, stop } = ctx;

    await view.goto(this.startUrl);
    await waitForStage(view, 'start', stop);
    await pause(stop);
    if (!await view.evaluate<boolean>(CLICK_PHONE)) throw new Error('OpenAI: Continue with phone button not found');
    await log('continue with phone clicked');
    await pause(stop);

    await waitForStage(view, 'phone', stop);
    await pause(stop);

    // OpenAI auto-detects the country from the full number, so no picker interaction is needed.
    const dialPrefix = (number.dialCode || '').trim();
    const withPlus = dialPrefix && !dialPrefix.startsWith('+') ? `+${dialPrefix}` : dialPrefix;
    const fullNumber = number.full || (withPlus ? `${withPlus}${number.national}` : number.phone);
    await view.evaluate<boolean>(FILL_PHONE, { phone: fullNumber });
    await pause(stop);
    // Give the input time to parse the country code and reformat the value.
    await sleepStoppable(800, stop);
    const entered = await view.evaluate<string>(READ_PHONE);
    const digits = (value: string) => (value || '').replace(/\D/g, '');
    if (digits(entered) !== digits(fullNumber)) {
      throw new Error('OpenAI: full phone number was not entered');
    }
    await log(`full number entered: ${fullNumber} (country auto-detected by OpenAI)`);
    if (!await view.evaluate<boolean>(SUBMIT_PHONE)) throw new Error('OpenAI: phone continue button not found');
    await log(`phone submitted: ${fullNumber}`);
    await pause(stop);

    await waitForStage(view, 'password', stop);
    await pause(stop);
    await view.evaluate<boolean>(FILL_PASSWORD, { password });
    await pause(stop);
    if ((await view.evaluate<string>(READ_PASSWORD)) !== password) {
      throw new Error('OpenAI: password was not entered');
    }
    if (!await view.evaluate<boolean>(SUBMIT_PASSWORD)) throw new Error('OpenAI: password continue button not found');
    await log('password submitted');
    // Wait for the "Check your phone" page itself, then stay there without
    // interacting before the engine returns to the login URL.
    await waitForStage(view, 'code', stop);
    await log('code form reached');
    await sleepStoppable(CODE_FORM_WAIT_MS, stop);
    await log(`code form left untouched for ${CODE_FORM_WAIT_MS}ms after loading`);

    if (stop()) return;
  },
};
