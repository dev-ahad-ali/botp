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
const POST_SUBMIT_WAIT_MS = 5_000;

const SET_VALUE = `(el, value) => {
  if (!el) return false;
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  Object.getOwnPropertyDescriptor(proto, 'value').set.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
  return true;
}`;

const AT_STAGE = `(stage) => {
  const text = (document.body?.innerText || '').toLowerCase();
  const has = (re) => re.test(text);
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const byText = (selector, re) => Array.from(document.querySelectorAll(selector)).find((el) => visible(el) && re.test((el.textContent || '').trim()));
  const signUp = byText('a,button', /sign up/i);
  const byPhone = byText('.mode-label,span,button,div,a', /^by phone$/i);
  const byEmail = byText('.mode-label,span,button,div,a', /^by email$/i);
  const phoneInput = visible(document.querySelector('.phone-input input[placeholder*="phone number" i]'))
    || visible(document.querySelector('input[placeholder="Please enter phone number"]'));
  const password = visible(document.querySelector('input[placeholder*="Set Password" i]'));
  const confirm = visible(document.querySelector('input[placeholder="Confirm Password"]'));
  const nextStep = byText('button', /next step/i);
  const phoneModeActive = !!(byPhone && byPhone.classList.contains('active'));
  if (stage === 'landing') return !!signUp && !byPhone && !password;
  if (stage === 'method') return !!(byPhone && byEmail && nextStep) && !phoneInput;
  if (stage === 'form') return !!(phoneInput && password && confirm && (phoneModeActive || byPhone));
  if (stage === 'submitted') {
    const stillForm = !!(phoneInput && password && confirm && nextStep);
    return !stillForm && (has('verification') || has('verify') || has('code') || has('success') || has('welcome') || location.pathname !== '/quote/AAPL/chart');
  }
  return false;
}`;

const CLICK_SIGNUP = `() => {
  const el = Array.from(document.querySelectorAll('a,button')).find((node) => {
    const text = (node.textContent || '').trim().toLowerCase();
    return text === 'sign up' && node.offsetParent !== null;
  });
  if (el) { el.click(); return true; }
  return false;
}`;

const CLICK_BY_PHONE = `() => {
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const el = Array.from(document.querySelectorAll('.mode-label,span,button,div,a')).find((node) => {
    const text = (node.textContent || '').trim().toLowerCase();
    return text === 'by phone' && visible(node);
  });
  if (!el) return false;
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
  el.click();
  return true;
}`;

const SELECT_COUNTRY = `(arg) => {
  const normalize = (v) => String(v || '').toLowerCase().replace(/[^a-z0-9+]/g, ' ').replace(/\\s+/g, ' ').trim();
  const dial = String(arg.dialCode || '').replace(/[^\\d+]/g, '');
  const dialDigits = dial.replace(/\\D/g, '');
  const code = String(arg.countryCode || '').toLowerCase();
  const name = String(arg.country || '').trim();
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const set = (el, value) => {
    if (!el) return false;
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const desc = Object.getOwnPropertyDescriptor(proto, 'value');
    if (desc && desc.set) desc.set.call(el, value); else el.value = value;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('keyup', { bubbles: true }));
    return true;
  };

  const select = document.querySelector('.tel-code-select');
  if (!select) return false;
  const panel = document.querySelector('.tel-code-panel');
  const panelVisible = !!(panel && visible(panel));
  if (!panelVisible) {
    select.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    select.click();
  }

  const search = (document.querySelector('.tel-code-panel') || document.body)
    .querySelector('input[name="search-country-region"], input[placeholder*="Country/Region" i], .tel-code-input input');
  const query = name || dial || code;
  if (search && query && search.value !== query) {
    search.focus();
    set(search, query);
  }

  const candidates = () => Array.from(document.querySelectorAll('.tel-code-list .cell, .tel-code-panel li, .tel-code-panel .cell'))
    .filter((el) => visible(el));

  const score = (el) => {
    const raw = (el.textContent || '').replace(/\\s+/g, ' ').trim();
    const t = normalize(raw);
    let s = 0;
    if (name && t.includes(normalize(name))) s += 120;
    if (dial && (t.includes(normalize(dial)) || raw.includes(dial))) s += 110;
    if (dialDigits && t.includes(dialDigits)) s += 100;
    if (code && new RegExp('\\\\b' + code + '\\\\b', 'i').test(raw)) s += 60;
    return s;
  };

  let best = null;
  let bestScore = 0;
  for (const el of candidates()) {
    const s = score(el);
    if (s > bestScore) { best = el; bestScore = s; }
  }
  if (best && bestScore > 0) {
    best.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
    best.click();
    return (best.textContent || '').replace(/\\s+/g, ' ').trim();
  }
  return query ? 'typed:' + query : '';
}`;

const FILL_FORM = `(arg) => {
  const set = ${SET_VALUE};
  const phone = document.querySelector('.phone-input input[placeholder*="phone number" i]')
    || document.querySelector('input[placeholder="Please enter phone number"]');
  const password = document.querySelector('input[placeholder*="Set Password" i]');
  const confirm = document.querySelector('input[placeholder="Confirm Password"]');
  const okPhone = set(phone, arg.phone);
  const okPass = set(password, arg.password);
  const okConfirm = set(confirm, arg.password);
  return !!(okPhone && okPass && okConfirm);
}`;

const READ_FORM = `() => {
  const value = (sel) => {
    const el = document.querySelector(sel);
    return ((el && el.value) || '').trim();
  };
  return {
    phone: value('.phone-input input[placeholder*="phone number" i], input[placeholder="Please enter phone number"]'),
    password: value('input[placeholder*="Set Password" i]'),
    confirm: value('input[placeholder="Confirm Password"]'),
  };
}`;

const SUBMIT = `() => {
  const btn = Array.from(document.querySelectorAll('button')).find((b) => {
    const text = (b.textContent || '').trim().toLowerCase();
    return text === 'next step' && b.offsetParent !== null;
  });
  if (btn && !btn.disabled) { btn.click(); return true; }
  return false;
}`;

async function waitForStage(view: ServiceView, stage: 'landing' | 'method' | 'form' | 'submitted', stop: () => boolean, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    if (await view.evaluate<boolean>(AT_STAGE, stage).catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`TradeUp: ${stage} stage not reached`);
}

export const tradeupService: AutomationService = {
  key: 'tradeup',
  name: 'TradeUp',
  startUrl: 'https://web.tradeup.com/quote/AAPL/chart',
  usesTempMail: false,
  resetAfterEachRun: true,

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'landing', stop, timeoutMs ?? 30_000);
  },

  async run(ctx) {
    const { view, number, password, log, stop } = ctx;

    await view.goto(this.startUrl);
    await waitForStage(view, 'landing', stop);
    await pause(stop);
    if (!await view.evaluate<boolean>(CLICK_SIGNUP)) throw new Error('TradeUp: Sign up button not found');
    await log('sign up clicked');

    await waitForStage(view, 'method', stop);
    await pause(stop);
    if (!await view.evaluate<boolean>(CLICK_BY_PHONE)) throw new Error('TradeUp: By Phone option not found');
    await log('by phone selected');

    // Vue may need a moment to switch the form mode and render phone inputs.
    await sleepStoppable(800, stop);
    if (!await view.evaluate<boolean>(AT_STAGE, 'form').catch(() => false)) {
      await view.evaluate<boolean>(CLICK_BY_PHONE).catch(() => false);
      await sleepStoppable(800, stop);
    }

    await waitForStage(view, 'form', stop);
    await pause(stop);

    const selectedCountry = await view.evaluate<string | false>(SELECT_COUNTRY, {
      country: number.country,
      countryCode: number.countryCode,
      dialCode: number.dialCode,
    }).catch(() => false);

    // The country list can render asynchronously after search input.
    let resolvedCountry = selectedCountry;
    if (typeof resolvedCountry === 'string' && resolvedCountry.startsWith('typed:')) {
      await sleepStoppable(900, stop);
      resolvedCountry = await view.evaluate<string | false>(SELECT_COUNTRY, {
        country: number.country,
        countryCode: number.countryCode,
        dialCode: number.dialCode,
      }).catch(() => false);
    }
    await log('country selected', { selectedCountry: resolvedCountry || number.dialCode || number.country });
    await sleepStoppable(500, stop);

    await view.evaluate<boolean>(FILL_FORM, { phone: number.national, password });
    await pause(stop);
    const values = await view.evaluate<{ phone: string; password: string; confirm: string }>(READ_FORM);
    if (values.phone.replace(/\D/g, '') !== String(number.national || '').replace(/\D/g, '')) {
      throw new Error('TradeUp: national number was not entered');
    }
    if (values.password !== password || values.confirm !== password) {
      throw new Error('TradeUp: password fields were not entered');
    }
    await log(`form filled: ${number.national}`);

    const submitDeadline = Date.now() + 15_000;
    let submitted = false;
    while (Date.now() < submitDeadline) {
      if (stop()) return;
      submitted = await view.evaluate<boolean>(SUBMIT).catch(() => false);
      if (submitted) break;
      await sleep(250);
    }
    if (!submitted) throw new Error('TradeUp: Next Step button not found or disabled');
    await log('form submitted');

    await waitForStage(view, 'submitted', stop, 30_000).catch(async () => {
      await sleepStoppable(POST_SUBMIT_WAIT_MS, stop);
    });
    if (stop()) return;
    await log('post-submit page reached; waiting 5s before browser reset');
    await sleepStoppable(POST_SUBMIT_WAIT_MS, stop);
  },
};
