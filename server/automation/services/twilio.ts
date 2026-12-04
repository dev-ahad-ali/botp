import type { NumberInfo } from '../../numbers/client';
import type { AutomationService, ServiceView } from '../types';
import { waitForPage } from '../wait';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Deliberate pause between steps so the page can settle before the next action. */
const pause = () => sleep(400);
/** Stage-1 CAPTCHA needs time to issue its token before the form is submitted. */
const SIGNUP_CAPTCHA_WAIT_MS = 5_000;
/** After each phone submission the two-factor page needs a moment to settle. */
const NUMBER_RETRY_WAIT_MS = 2_000;
/** Wait before each number submission so the form/CAPTCHA has time to settle. */
const BEFORE_NUMBER_SUBMIT_MS = 5_000;
/** Extra numbers tried after the first form-3 submission, before re-authenticating. */
const FIRST_NUMBER_RETRIES = 3;
/** Extra numbers tried on form-3 after returning from the login forms. */
const RETURN_NUMBER_RETRIES = 2;
/** Login password form needs time for the invisible CAPTCHA to finish. */
const LOGIN_CAPTCHA_WAIT_MS = 5_000;
const LOGIN_URL = 'https://auth.twilio.com/login?iss=https%3A%2F%2Flogin.twilio.com%2F';

/** Sleep that aborts quickly so Stop is not delayed by the longer waits. */
const sleepStoppable = async (ms: number, stop: () => boolean) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    await sleep(Math.min(100, deadline - Date.now()));
  }
  if (stop()) throw new Error('Stopped');
};

const AT_STAGE = `(stage) => {
  const heading = (document.querySelector('#form-heading')?.textContent || '').toLowerCase();
  if (stage === 'signup') return !!document.querySelector('#first-name') && !!document.querySelector('#email');
  if (stage === 'email') return heading.includes('verify your email') || !!document.querySelector('[data-testid="verify-btn"]');
  if (stage === 'phone') return heading.includes('two-factor') || !!document.querySelector('#phone-input');
  if (stage === 'login-email') return !!document.querySelector('#email-next') || (!!document.querySelector('input[name="email_input"]') && !document.querySelector('#first-name'));
  if (stage === 'login-password') return !!document.querySelector('#password') && !document.querySelector('#first-name') && (!!document.querySelector('#username') || !!document.querySelector('form[data-form-primary]'));
  return false;
}`;

const SET_VALUE = `(el, value) => {
  if (!el) return false;
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}`;

const FILL_SIGNUP = `(arg) => {
  const set = ${SET_VALUE};
  const firstName = set(document.querySelector('#first-name') || document.querySelector('input[name="ulp-first-name"]'), arg.firstName);
  const lastName = set(document.querySelector('#last-name') || document.querySelector('input[name="ulp-last-name"]'), arg.lastName);
  const email = set(document.querySelector('#email') || document.querySelector('input[name="email"]'), arg.email);
  const password = set(document.querySelector('#password') || document.querySelector('input[name="password"]'), arg.password);
  const checkbox = document.querySelector('#terms-of-service') || document.querySelector('input[name="ulp-terms-of-service"]') || document.querySelector('input[type="checkbox"]');
  if (checkbox && !checkbox.checked) checkbox.click();
  return { firstName, lastName, email, password, terms: !!(checkbox && checkbox.checked) };
}`;

const READ_SIGNUP = `() => {
  const value = (selector) => (document.querySelector(selector)?.value || '').trim();
  const checkbox = document.querySelector('#terms-of-service') || document.querySelector('input[name="ulp-terms-of-service"]') || document.querySelector('input[type="checkbox"]');
  return {
    firstName: value('#first-name') || value('input[name="ulp-first-name"]'),
    lastName: value('#last-name') || value('input[name="ulp-last-name"]'),
    email: value('#email') || value('input[name="email"]'),
    password: value('#password') || value('input[name="password"]'),
    terms: !!(checkbox && checkbox.checked),
  };
}`;

const SUBMIT_SIGNUP = `() => {
  const button = document.querySelector('button[data-action-button-primary][type="submit"]')
    || document.querySelector('form[data-form-primary] button[type="submit"]')
    || document.querySelector('button[type="submit"]');
  if (button) { button.click(); return true; }
  return false;
}`;

const FILL_CODE = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('#mui-1') || document.querySelector('input[placeholder=" "]') || document.querySelector('input[type="text"]');
  return set(input, arg.code);
}`;

const READ_CODE = `() => {
  const input = document.querySelector('#mui-1') || document.querySelector('input[placeholder=" "]') || document.querySelector('input[type="text"]');
  return (input?.value || '').trim();
}`;

const SUBMIT_CODE = `() => {
  const button = document.querySelector('[data-testid="verify-btn"]')
    || Array.from(document.querySelectorAll('button')).find((b) => /verify/i.test(b.textContent || ''));
  if (button) { button.click(); return true; }
  return false;
}`;

const COUNTRY_OPTIONS = `() => {
  const input = document.querySelector('#mui-2') || document.querySelector('input[role="combobox"]');
  if (input) input.focus();
  const open = document.querySelector('button[aria-label="Open"]') || document.querySelector('button[title="Open"]');
  if (open) open.click();
  return Array.from(document.querySelectorAll('[role="option"], li'))
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
    .map((el) => ((el.textContent || el.innerText || '') + '').trim().replace(/\\s+/g, ' '))
    .filter((text) => text && text.length < 100)
    .slice(0, 300);
}`;

const SELECT_COUNTRY = `(arg) => {
  const normalize = (s) => (s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const names = [arg.country, arg.countryCode].filter(Boolean).map(normalize).filter((w) => w.length > 1 && !/^\\d+$/.test(w));
  const dial = normalize(arg.dialCode);
  const fullDigits = (arg.full || '').replace(/\\D/g, '');
  const options = Array.from(document.querySelectorAll('[role="option"], li'))
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
    .map((el) => ({ el, text: ((el.textContent || el.innerText || '') + '').trim().replace(/\\s+/g, ' ') }))
    .filter((o) => o.text && o.text.length < 100);
  const match = options.find((o) => names.some((w) => normalize(o.text).includes(w)))
    || (dial && options.find((o) => normalize(o.text).includes(dial)))
    || (fullDigits && options.find((o) => {
      const optionDial = (o.text.match(/\\+\\d+/) || [''])[0].replace(/\\D/g, '');
      return optionDial && fullDigits.startsWith(optionDial);
    }));
  if (match) {
    match.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    match.el.click();
    return match.text;
  }
  return '';
}`;

const FILL_PHONE = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('#phone-input') || document.querySelector('input[name="phoneNumber"]') || document.querySelector('input[type="tel"]');
  return set(input, arg.phone);
}`;

const READ_PHONE = `() => {
  const input = document.querySelector('#phone-input') || document.querySelector('input[name="phoneNumber"]') || document.querySelector('input[type="tel"]');
  return (input?.value || '').trim();
}`;

const SUBMIT_PHONE = `() => {
  const button = document.querySelector('#send-sms-btn') || document.querySelector('button[type="submit"]');
  if (button) { button.click(); return true; }
  return false;
}`;

const READ_PHONE_ERROR = `() => {
  const text = (document.body?.innerText || '').toLowerCase();
  if (text.includes('too many attempts')) return 'too-many-attempts';
  return '';
}`;

const FILL_LOGIN_EMAIL = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('input[name="email_input"]') || document.querySelector('#email');
  return set(input, arg.email);
}`;

const READ_LOGIN_EMAIL = `() => {
  const input = document.querySelector('input[name="email_input"]') || document.querySelector('#email');
  return (input?.value || '').trim();
}`;

const SUBMIT_LOGIN_EMAIL = `() => {
  const button = document.querySelector('#email-next')
    || document.querySelector('form button[type="submit"]')
    || document.querySelector('button[type="submit"]');
  if (button) { button.click(); return true; }
  return false;
}`;

const FILL_LOGIN_PASSWORD = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('#password') || document.querySelector('input[name="password"]');
  return set(input, arg.password);
}`;

const READ_LOGIN_PASSWORD = `() => {
  const input = document.querySelector('#password') || document.querySelector('input[name="password"]');
  return (input?.value || '').trim();
}`;

const SUBMIT_LOGIN_PASSWORD = `() => {
  const button = document.querySelector('form[data-form-primary] button[type="submit"]')
    || document.querySelector('button[data-action-button-primary]')
    || Array.from(document.querySelectorAll('button')).find((b) => /continue/i.test(b.textContent || ''));
  if (button) { button.click(); return true; }
  return false;
}`;

export type TwilioStage = 'signup' | 'email' | 'phone' | 'login-email' | 'login-password';

export async function waitForStage(view: ServiceView, stage: TwilioStage, stop: () => boolean, timeoutMs = 90_000) {
  await waitForPage(view, stop, {
    label: `Twilio ${stage} page`,
    readyFn: AT_STAGE,
    arg: stage,
    timeoutMs,
  });
}

export const twilioService: AutomationService = {
  key: 'twilio',
  name: 'Twilio',
  startUrl: 'https://www.twilio.com/try-twilio',

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'signup', stop, timeoutMs ?? 90_000);
  },

  async run(ctx) {
    const { view, proxyEnabled, stepPause, email, password, firstName, lastName, number, getNumber, getCode, log, stop } = ctx;
    const fields = { firstName, lastName, email, password };

    /** Selects the country, enters the number on form-3 and submits it. */
    const submitNumber = async (next: NumberInfo, label: string) => {
      await view.evaluate<string[]>(COUNTRY_OPTIONS);
      await pause();
      const selectedCountry = await view.evaluate<string>(SELECT_COUNTRY, {
        country: next.country,
        countryCode: next.countryCode,
        dialCode: next.dialCode,
        full: next.full,
      });
      await log(`${label}: country selected`, { selectedCountry });
      await pause();
      await view.evaluate<boolean>(FILL_PHONE, { phone: next.national });
      await pause();
      if ((await view.evaluate<string>(READ_PHONE)) !== next.national) {
        throw new Error(`Twilio: ${label} phone was not entered`);
      }
      await pause();
      // The phone form can be temperamental; give it a moment before each submission.
      await sleepStoppable(BEFORE_NUMBER_SUBMIT_MS, stop);
      await stepPause(proxyEnabled ? 25_000 : 10_000);
      if (!await view.evaluate<boolean>(SUBMIT_PHONE)) throw new Error(`Twilio: ${label} send SMS button not found`);
      await log(`${label}: phone submitted: ${next.phone}`, { selectedCountry });
    };

    const hasTooManyAttempts = async () => (await view.evaluate<string>(READ_PHONE_ERROR).catch(() => '')) === 'too-many-attempts';

    await view.goto(this.startUrl);
    await waitForStage(view, 'signup', stop, 90_000);
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    await pause();

    let read = await view.evaluate<typeof fields & { terms: boolean }>(READ_SIGNUP);
    const matches = (v: typeof read) => v.firstName === firstName && v.lastName === lastName && v.email === email && v.password === password && v.terms;
    if (!matches(read)) {
      await view.evaluate(FILL_SIGNUP, fields);
      await pause();
      read = await view.evaluate<typeof read>(READ_SIGNUP);
    }
    if (!matches(read)) throw new Error('Twilio: signup form was not filled correctly');
    await pause();
    if (stop()) return;
    await sleepStoppable(SIGNUP_CAPTCHA_WAIT_MS, stop);
    if (stop()) return;
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    if (!await view.evaluate<boolean>(SUBMIT_SIGNUP)) throw new Error('Twilio: signup submit button not found');
    await log('signup form submitted', read);
    await pause();

    await waitForStage(view, 'email', stop, 90_000);
    if (stop()) return;
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    await pause();
    await log('waiting for email verification code');
    const code = await getCode();
    if (stop()) return;
    await pause();
    await view.evaluate<boolean>(FILL_CODE, { code });
    await pause();
    if ((await view.evaluate<string>(READ_CODE)) !== code) throw new Error('Twilio: code was not entered');
    await pause();
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    if (!await view.evaluate<boolean>(SUBMIT_CODE)) throw new Error('Twilio: verify button not found');
    await log(`email code submitted: ${code}`);
    await pause();

    await waitForStage(view, 'phone', stop, 90_000);
    if (stop()) return;
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    await pause();

    // Form-3: submit the first number, then try three fresh numbers one at a time.
    // A "Too many attempts" error means new numbers are pointless, so skip to login.
    await submitNumber(number, 'form-3');
    await sleepStoppable(NUMBER_RETRY_WAIT_MS, stop);

    let tooManyAttempts = await hasTooManyAttempts();
    if (tooManyAttempts) {
      await log('form-3: too many attempts detected; skipping number retries');
    }

    for (let i = 1; i <= FIRST_NUMBER_RETRIES && !tooManyAttempts; i++) {
      if (stop()) return;
      await waitForStage(view, 'phone', stop, 60_000);
      const retry = await getNumber();
      if (stop()) return;
      await log(`form-3 retry ${i}/${FIRST_NUMBER_RETRIES}: trying ${retry.phone}`);
      await submitNumber(retry, `form-3 retry ${i}`);
      await stepPause(NUMBER_RETRY_WAIT_MS);
      tooManyAttempts = await hasTooManyAttempts();
      if (tooManyAttempts) await log('form-3: too many attempts detected; skipping remaining number retries');
    }

    // Re-authenticate with the email and password from form-1.
    await log('form-3 retries complete; opening Twilio login');
    await view.goto(LOGIN_URL);
    await waitForStage(view, 'login-email', stop, 90_000);
    if (stop()) return;
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    await pause();
    await view.evaluate<boolean>(FILL_LOGIN_EMAIL, { email });
    await pause();
    if ((await view.evaluate<string>(READ_LOGIN_EMAIL)) !== email) throw new Error('Twilio: login email was not entered');
    await pause();
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    if (!await view.evaluate<boolean>(SUBMIT_LOGIN_EMAIL)) throw new Error('Twilio: login continue button not found');
    await log(`login email submitted: ${email}`);
    await pause();

    await waitForStage(view, 'login-password', stop, 90_000);
    if (stop()) return;
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    await pause();
    await log(`login password form reached; waiting ${LOGIN_CAPTCHA_WAIT_MS / 1000}s for CAPTCHA`);
    await sleepStoppable(LOGIN_CAPTCHA_WAIT_MS, stop);
    await view.evaluate<boolean>(FILL_LOGIN_PASSWORD, { password });
    await pause();
    if ((await view.evaluate<string>(READ_LOGIN_PASSWORD)) !== password) throw new Error('Twilio: login password was not entered');
    await pause();
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    if (!await view.evaluate<boolean>(SUBMIT_LOGIN_PASSWORD)) throw new Error('Twilio: login password continue button not found');
    await log('login password submitted');
    await pause();

    // After logging in, form-3 is shown again: try two more fresh numbers.
    await waitForStage(view, 'phone', stop, 90_000);
    if (stop()) return;
    await stepPause(proxyEnabled ? 25_000 : 10_000);
    await pause();

    tooManyAttempts = await hasTooManyAttempts();
    if (tooManyAttempts) {
      await log('returning form-3: too many attempts detected; skipping number retries');
    }

    for (let i = 1; i <= RETURN_NUMBER_RETRIES && !tooManyAttempts; i++) {
      if (stop()) return;
      const retry = await getNumber();
      if (stop()) return;
      await log(`returning form-3 retry ${i}/${RETURN_NUMBER_RETRIES}: trying ${retry.phone}`);
      await submitNumber(retry, `returning form-3 retry ${i}`);
      await stepPause(NUMBER_RETRY_WAIT_MS);
      tooManyAttempts = await hasTooManyAttempts();
      if (tooManyAttempts) await log('returning form-3: too many attempts detected; skipping remaining number retries');
      if (i < RETURN_NUMBER_RETRIES && !tooManyAttempts) await waitForStage(view, 'phone', stop, 60_000);
    }

    await log('Twilio flow complete; resetting to signup for a fresh email');
    if (stop()) return;
  },
};
