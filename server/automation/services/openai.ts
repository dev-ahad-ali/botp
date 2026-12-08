import type { NumberInfo } from '../../numbers/client';
import type { AutomationService, ServiceView } from '../types';
import { waitForPage } from '../wait';

export type OpenAIOutcome = 'ok' | 'failed-to-create-account';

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

const pause = (stop: () => boolean, ms: number) => sleepStoppable(ms, stop);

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

const READ_ERRORS = `() => {
  const text = (document.body?.innerText || '').toLowerCase();
  return {
    invalidNumber: text.includes('phone number is not valid'),
    failedToCreate: text.includes('failed to create account'),
  };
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
  timeoutMs = 90_000,
) {
  await waitForPage(view, stop, {
    label: `OpenAI ${stage} page`,
    readyFn: stage === 'code' ? AT_CODE_FORM : AT_STAGE,
    arg: stage,
    timeoutMs,
  });
}

export const openaiService: AutomationService = {
  key: 'openai',
  name: 'OpenAI',
  startUrl: 'https://platform.openai.com/login',
  usesTempMail: false,

  async waitForStart(view, stop, timeoutMs, _proxyEnabled, waitMs) {
    await waitForStage(view, 'start', stop, timeoutMs ?? 90_000);
    await sleepStoppable(waitMs ? waitMs('form1_settle') : 5_000, stop);
  },

  async run(ctx): Promise<OpenAIOutcome | void> {
    const { view, proxyEnabled, stepPause, waitMs, password, number, getNumber, log, stop } = ctx;
    const pageSettleMs = waitMs('page_settle');
    const actionPauseMs = waitMs('action_pause');
    const form1SettleMs = waitMs('form1_settle');
    const codeFormWaitMs = waitMs('code_form_wait');

    await view.goto(this.startUrl);
    await waitForStage(view, 'start', stop, 90_000);
    await stepPause(pageSettleMs);
    await pause(stop, actionPauseMs);
    if (!await view.evaluate<boolean>(CLICK_PHONE)) throw new Error('OpenAI: Continue with phone button not found');
    await log('continue with phone clicked');
    await pause(stop, actionPauseMs);

    await waitForStage(view, 'phone', stop, 90_000);
    await stepPause(pageSettleMs);
    await pause(stop, actionPauseMs);

    const digits = (value: string) => (value || '').replace(/\D/g, '');

    const submitPhone = async (next: NumberInfo, label: string) => {
      const dialPrefix = (next.dialCode || '').trim();
      const withPlus = dialPrefix && !dialPrefix.startsWith('+') ? `+${dialPrefix}` : dialPrefix;
      const fullNumber = next.full || (withPlus ? `${withPlus}${next.national}` : next.phone);
      await view.evaluate<boolean>(FILL_PHONE, { phone: fullNumber });
      await pause(stop, actionPauseMs);
      // Give the input time to parse the country code and reformat the value.
      await sleepStoppable(800, stop);
      const entered = await view.evaluate<string>(READ_PHONE);
      if (digits(entered) !== digits(fullNumber)) {
        throw new Error('OpenAI: full phone number was not entered');
      }
      await log(`${label}: full number entered: ${fullNumber} (country auto-detected by OpenAI)`);
      await stepPause(pageSettleMs);
      if (!await view.evaluate<boolean>(SUBMIT_PHONE)) throw new Error('OpenAI: phone continue button not found');
      await log(`${label}: phone submitted: ${fullNumber}`);
    };

    await submitPhone(number, 'phone');

    // If the phone is rejected, fetch a fresh number and retry until we reach the password form.
    for (;;) {
      if (stop()) return;
      const result = await Promise.race([
        waitForStage(view, 'password', stop, 60_000).then(() => 'password' as const),
        (async () => {
          const deadline = Date.now() + 60_000;
          while (Date.now() < deadline) {
            if (stop()) throw new Error('Stopped');
            const errors = await view.evaluate<{ invalidNumber: boolean; failedToCreate: boolean }>(READ_ERRORS).catch(() => ({
              invalidNumber: false,
              failedToCreate: false,
            }));
            if (errors.invalidNumber) return 'invalid-number' as const;
            await sleep(250);
          }
          return 'timeout' as const;
        })(),
      ]);

      if (result === 'password') break;
      if (result !== 'invalid-number') throw new Error('OpenAI: password stage not reached');

      await log('phone invalid; fetching a new number');
      const retry = await getNumber();
      if (stop()) return;
      await pause(stop, actionPauseMs);
      await stepPause(pageSettleMs);
      await submitPhone(retry, 'phone retry');
    }

    await pause(stop, actionPauseMs);
    await view.evaluate<boolean>(FILL_PASSWORD, { password });
    await pause(stop, actionPauseMs);
    if ((await view.evaluate<string>(READ_PASSWORD)) !== password) {
      throw new Error('OpenAI: password was not entered');
    }
    if (!await view.evaluate<boolean>(SUBMIT_PASSWORD)) throw new Error('OpenAI: password continue button not found');
    await log('password submitted');

    // After password submission, either the code form appears or account creation fails.
    const outcome = await Promise.race([
      waitForStage(view, 'code', stop, 90_000).then(() => 'code' as const),
      (async () => {
        const deadline = Date.now() + 90_000;
        while (Date.now() < deadline) {
          if (stop()) throw new Error('Stopped');
          const errors = await view.evaluate<{ invalidNumber: boolean; failedToCreate: boolean }>(READ_ERRORS).catch(() => ({
            invalidNumber: false,
            failedToCreate: false,
          }));
          if (errors.failedToCreate) return 'failed-to-create-account' as const;
          await sleep(250);
        }
        return 'timeout' as const;
      })(),
    ]);

    if (outcome === 'failed-to-create-account') {
      await log('failed to create account; counting as a completed flow and restarting from form 1');
      return 'failed-to-create-account';
    }
    if (outcome !== 'code') throw new Error('OpenAI: code stage not reached');

    await log('code form reached');
    await stepPause(codeFormWaitMs);
    await log(`code form left untouched for ${codeFormWaitMs}ms after loading`);

    if (stop()) return;
  },
};
