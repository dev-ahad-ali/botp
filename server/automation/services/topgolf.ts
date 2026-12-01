import type { AutomationService, ServiceView } from '../types';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const sleepStoppable = async (ms: number, stop: () => boolean) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    await sleep(Math.min(100, deadline - Date.now()));
  }
  if (stop()) throw new Error('Stopped');
};

const pause = (stop: () => boolean) => sleepStoppable(400, stop);
const STEP_WAIT_MS = 5_000;

const AT_STAGE = `(stage) => {
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const country = document.querySelector('#phone-country');
  const phone = document.querySelector('#phone');
  const continueBtn = Array.from(document.querySelectorAll('button')).find((b) =>
    visible(b) && /continue/i.test((b.textContent || '').trim()));
  const phoneVisible = visible(phone);
  const countryVisible = visible(country);
  if (stage === 'phone') return !!(phoneVisible && countryVisible && continueBtn);
  if (stage === 'next') return !phoneVisible && !countryVisible;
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

const SELECT_COUNTRY = `(arg) => {
  const select = document.querySelector('#phone-country');
  if (!select) return false;
  const dialDigits = String(arg.dialCode || '').replace(/\\D/g, '');
  const code = String(arg.countryCode || '').toUpperCase();
  const name = String(arg.country || '').toLowerCase();
  const options = Array.from(select.options || []);
  let best = options.find((o) => code && o.value.toUpperCase() === code) || null;
  if (!best) {
    best = options.find((o) => {
      const text = (o.textContent || '').toLowerCase();
      return (dialDigits && text.includes('+' + dialDigits)) || (name && text.includes(name));
    }) || null;
  }
  if (!best) return false;
  const set = ${SET_VALUE};
  set(select, best.value);
  select.value = best.value;
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));
  return best.textContent?.trim() || best.value;
}`;

const FILL_PHONE = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('#phone');
  return set(input, arg.phone);
}`;

const READ_STATE = `() => {
  const country = document.querySelector('#phone-country');
  const phone = document.querySelector('#phone');
  const selected = country && country.selectedOptions && country.selectedOptions[0];
  return {
    country: ((selected && selected.textContent) || '').trim(),
    countryValue: (country && country.value) || '',
    phone: ((phone && phone.value) || '').trim(),
  };
}`;

const SUBMIT = `() => {
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const btn = Array.from(document.querySelectorAll('button')).find((b) =>
    visible(b) && /continue/i.test((b.textContent || '').trim()));
  if (btn && !btn.disabled) { btn.click(); return true; }
  return false;
}`;

async function waitForStage(view: ServiceView, stage: 'phone' | 'next', stop: () => boolean, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    if (await view.evaluate<boolean>(AT_STAGE, stage).catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`Topgolf: ${stage} stage not reached`);
}

export const topgolfService: AutomationService = {
  key: 'topgolf',
  name: 'Topgolf',
  startUrl: 'https://auth-foundation.dev1.tee.topgolf.com/journeys/8THLk6YtvS4JDbcLHAW5KjmCNsPgBPH-bakLBUrn0tM',
  usesTempMail: false,

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'phone', stop, timeoutMs ?? 30_000);
  },

  async run(ctx) {
    const { view, number, log, stop } = ctx;

    await view.goto(this.startUrl);
    await waitForStage(view, 'phone', stop);
    await pause(stop);

    const selectedCountry = await view.evaluate<string | false>(SELECT_COUNTRY, {
      country: number.country,
      countryCode: number.countryCode,
      dialCode: number.dialCode,
    }).catch(() => false);
    await sleepStoppable(600, stop);

    await view.evaluate<boolean>(FILL_PHONE, { phone: number.national }).catch(() => false);
    await sleepStoppable(600, stop);

    const state = await view.evaluate<{ country: string; countryValue: string; phone: string }>(READ_STATE).catch(() => ({ country: '', countryValue: '', phone: '' }));
    const dialDigits = String(number.dialCode || '').replace(/\D/g, '');
    if (dialDigits && !state.country.includes(`+${dialDigits}`) && !state.country.includes(dialDigits)) {
      throw new Error(`Topgolf: country was not selected correctly (${state.country || 'empty'})`);
    }
    const enteredDigits = String(state.phone || '').replace(/\D/g, '');
    const wantDigits = String(number.national || '').replace(/\D/g, '');
    if (!enteredDigits || enteredDigits !== wantDigits) {
      throw new Error('Topgolf: national number was not entered');
    }

    await log('country and phone entered', { selectedCountry: selectedCountry || state.country, phone: state.phone });

    const submitDeadline = Date.now() + 10_000;
    let submitted = false;
    while (Date.now() < submitDeadline) {
      if (stop()) return;
      submitted = await view.evaluate<boolean>(SUBMIT).catch(() => false);
      if (submitted) break;
      await sleep(250);
    }
    if (!submitted) throw new Error('Topgolf: Continue button not found or disabled');
    await log('form submitted');

    await waitForStage(view, 'next', stop, 30_000).catch(() => undefined);
    if (stop()) return;
    await log('next page reached; waiting 5s');
    await sleepStoppable(STEP_WAIT_MS, stop);
    if (stop()) return;

    await view.goto(this.startUrl);
    await log('returned to base URL; waiting 5s');
    await sleepStoppable(STEP_WAIT_MS, stop);
  },
};
