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

const OPEN_COUNTRY = `() => {
  const picker = document.querySelector('.PhoneInput [aria-haspopup="dialog"], [aria-haspopup="dialog"]');
  if (!picker) return false;
  picker.click();
  return true;
}`;

const READ_COUNTRY = `() => {
  const picker = document.querySelector('[aria-haspopup="dialog"]');
  return ((picker && (picker.textContent || picker.innerText)) || '').replace(/\\s+/g, ' ').trim();
}`;

const FILTER_COUNTRY = `(arg) => {
  const set = ${SET_VALUE};
  const scope = document.querySelector('[role="dialog"]') || document;
  const input = Array.from(scope.querySelectorAll('input')).find((el) =>
    /search|country/i.test((el.placeholder || '') + ' ' + (el.getAttribute('aria-label') || '')));
  return input ? set(input, arg.query) : false;
}`;

const SELECT_COUNTRY = `(arg) => {
  const normalize = (s) => (s || '').toLowerCase().replace(/[^a-z0-9+]/g, '');
  const names = [arg.country, arg.countryCode].filter(Boolean).map(normalize)
    .filter((w) => w.length > 1 && !/^\\d+$/.test(w));
  const dial = (arg.dialCode || '').replace(/\\D/g, '');
  const scope = document.querySelector('[role="dialog"]') || document;
  const options = Array.from(scope.querySelectorAll(
    '[role="option"], [role="listitem"], [data-radix-collection-item], li, button',
  ))
    .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
    .map((el) => ({ el, text: ((el.textContent || el.innerText || '') + '').trim().replace(/\\s+/g, ' ') }))
    .filter((o) => o.text && o.text.length < 120 && (/\\+\\d+/.test(o.text) || names.some((w) => normalize(o.text).includes(w))));
  const match = options.find((o) => names.some((w) => normalize(o.text).includes(w)))
    || (dial && options.find((o) => {
      const optionDial = ((o.text.match(/\\+\\d+/) || [''])[0] || '').replace(/\\D/g, '');
      return optionDial === dial || normalize(o.text).includes(dial);
    }));
  if (!match) return '';
  match.el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
  match.el.click();
  return match.text;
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
  stage: 'start' | 'phone' | 'password',
  stop: () => boolean,
  timeoutMs = 45_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    if (await view.evaluate<boolean>(AT_STAGE, stage)) return;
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

    // The country picker is a Radix dialog that is only rendered after the click.
    let opened = false;
    for (let attempt = 0; attempt < 10 && !opened; attempt += 1) {
      opened = await view.evaluate<boolean>(OPEN_COUNTRY);
      if (!opened) await pause(stop);
    }
    await pause(stop);

    const countryArgs = {
      country: number.country,
      countryCode: number.countryCode,
      dialCode: number.dialCode,
    };
    let selectedCountry = '';
    for (const query of [number.country, number.dialCode].filter(Boolean)) {
      await view.evaluate<boolean>(FILTER_COUNTRY, { query });
      await pause(stop);
      selectedCountry = await view.evaluate<string>(SELECT_COUNTRY, countryArgs);
      if (selectedCountry) break;
    }
    const dialDigits = (number.dialCode || '').replace(/\D/g, '');
    await pause(stop);
    const currentCountry = await view.evaluate<string>(READ_COUNTRY);
    if (!selectedCountry && (!dialDigits || !currentCountry.includes(`+${dialDigits}`))) {
      throw new Error('OpenAI: country was not selected');
    }
    await log('country selected', { selectedCountry: selectedCountry || currentCountry, dialCode: number.dialCode });
    await pause(stop);

    await view.evaluate<boolean>(FILL_PHONE, { phone: number.national });
    await pause(stop);
    if ((await view.evaluate<string>(READ_PHONE)) !== number.national) {
      throw new Error('OpenAI: phone was not entered');
    }
    if (!await view.evaluate<boolean>(SUBMIT_PHONE)) throw new Error('OpenAI: phone continue button not found');
    await log(`phone submitted: ${number.phone}`);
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
    await pause(stop);

    if (stop()) return;
  },
};
