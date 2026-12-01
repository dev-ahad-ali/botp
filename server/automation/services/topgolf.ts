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
  const tag = el.tagName;
  const proto = tag === 'SELECT'
    ? HTMLSelectElement.prototype
    : tag === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  if (tag !== 'SELECT') el.dispatchEvent(new Event('blur', { bubbles: true }));
  return true;
}`;

const SELECT_COUNTRY = `(arg) => {
  const select = document.querySelector('#phone-country');
  if (!select) return { ok: false, reason: 'select not found' };
  const options = Array.from(select.options || []);
  const clean = (value) => String(value || '').trim();
  const norm = (value) => clean(value).normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const dialDigits = clean(arg.dialCode).replace(/\\D/g, '');
  const country = clean(arg.country);
  const codes = [clean(arg.countryCode), country, ...(Array.isArray(arg.codes) ? arg.codes : [])]
    .map((value) => value.toUpperCase())
    .filter((value) => /^[A-Z]{2}$/.test(value));

  let best = null;
  for (const code of codes) {
    best = options.find((option) => clean(option.value).toUpperCase() === code) || null;
    if (best) break;
  }

  if (!best && country) {
    const wanted = norm(country);
    best = options.find((option) => {
      const text = norm(option.textContent || '');
      return text === wanted || text.startsWith(wanted) || text.includes(wanted);
    }) || null;
  }

  if (!best && dialDigits) {
    best = options.find((option) => norm(option.textContent || '').includes(dialDigits)) || null;
  }

  if (!best) return { ok: false, reason: 'country option not found' };
  const set = ${SET_VALUE};
  set(select, best.value);
  return { ok: true, value: best.value, label: clean(best.textContent || best.value) };
}`;

const FILL_PHONE = `(arg) => {
  const set = ${SET_VALUE};
  const input = document.querySelector('#phone');
  // The API's national number may contain brackets, spaces or hyphens; the field wants digits only.
  const digits = String(arg.phone || '').replace(/\\D/g, '');
  return set(input, digits);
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
  if (!btn || btn.disabled) return false;
  // The button is type="submit"; stop the browser's default reload while still
  // letting the app's own click/submit handlers run and advance to the next page.
  const form = btn.form || btn.closest('form');
  if (form) form.addEventListener('submit', (event) => event.preventDefault(), { once: true });
  btn.click();
  return true;
}`;

type CountrySelection = { ok: boolean; value?: string; label?: string; reason?: string };

function isoCodes(number: { countryCode?: string; country?: string; raw?: unknown }): string[] {
  const raw = (number.raw ?? {}) as Record<string, any>;
  const payload = (raw.data ?? raw) as Record<string, any>;
  const nested = (payload.country && typeof payload.country === 'object' ? payload.country : {}) as Record<string, any>;
  const candidates = [
    number.countryCode,
    number.country,
    payload.country_code,
    payload.countryCode,
    payload.iso,
    payload.iso_code,
    payload.alpha2,
    payload.cc,
    nested.code,
    nested.country_code,
    nested.iso,
    nested.alpha2,
  ];
  return candidates
    .filter((value): value is string => typeof value === 'string' && /^[A-Za-z]{2}$/.test(value.trim()))
    .map((value) => value.trim().toUpperCase());
}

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
  startUrl: 'https://mobile.dev1.tee.topgolf.com/',
  usesTempMail: false,

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'phone', stop, timeoutMs ?? 30_000);
  },

  async run(ctx) {
    const { view, number, log, stop } = ctx;

    await view.goto(this.startUrl);
    await waitForStage(view, 'phone', stop);
    await pause(stop);

    const codes = isoCodes(number);
    const selectedCountry: CountrySelection = await view.evaluate<CountrySelection>(SELECT_COUNTRY, {
      country: number.country,
      countryCode: number.countryCode,
      dialCode: number.dialCode,
      codes,
    }).catch((): CountrySelection => ({ ok: false, reason: 'evaluate failed' }));
    await sleepStoppable(600, stop);

    await view.evaluate<boolean>(FILL_PHONE, { phone: number.national }).catch(() => false);
    await sleepStoppable(600, stop);

    const state = await view.evaluate<{ country: string; countryValue: string; phone: string }>(READ_STATE).catch(() => ({ country: '', countryValue: '', phone: '' }));
    const dialDigits = String(number.dialCode || '').replace(/\D/g, '');
    if (selectedCountry.ok && selectedCountry.value && state.countryValue.toUpperCase() !== selectedCountry.value.toUpperCase()) {
      throw new Error(`Topgolf: country was not selected correctly (${state.country || state.countryValue || 'empty'})`);
    }
    if (dialDigits && !state.country.includes(`+${dialDigits}`) && !state.country.includes(dialDigits)) {
      throw new Error(`Topgolf: country was not selected correctly (${state.country || 'empty'})`);
    }
    const enteredDigits = String(state.phone || '').replace(/\D/g, '');
    const wantDigits = String(number.national || '').replace(/\D/g, '');
    if (!enteredDigits || enteredDigits !== wantDigits) {
      throw new Error('Topgolf: national number was not entered');
    }

    await log('country and phone entered', {
      selectedCountry: selectedCountry.ok ? (selectedCountry.label || selectedCountry.value) : (state.country || selectedCountry.reason),
      phone: state.phone,
    });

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

    await waitForStage(view, 'next', stop, 30_000);
    if (stop()) return;
    await log('next page reached; waiting 5s');
    await sleepStoppable(STEP_WAIT_MS, stop);
    if (stop()) return;

    await view.goto(this.startUrl);
    await log('returned to base URL; waiting 5s');
    await sleepStoppable(STEP_WAIT_MS, stop);
  },
};
