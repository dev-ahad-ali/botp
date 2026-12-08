import type { NumberInfo } from '../../numbers/client';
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

const pause = (stop: () => boolean, ms: number) => sleepStoppable(ms, stop);
const STEP_WAIT_MS = 5_000;
const MAX_NUMBER_RETRIES = 5;

const DOM_HELPERS = `
  const visible = (el) => !!(el && el.offsetParent !== null && getComputedStyle(el).visibility !== 'hidden');
  const mainRoot = () => document.querySelector('[role="main"]') || document;
  const findInput = (labelRegex, fallbackIndex, isPassword = false) => {
    const root = mainRoot();
    for (const lbl of root.querySelectorAll('label[for]')) {
      if (labelRegex.test((lbl.textContent || '').trim())) {
        const id = lbl.getAttribute('for');
        const el = id ? document.getElementById(id) : null;
        if (el && el.tagName === 'INPUT' && visible(el)) return el;
      }
    }
    for (const el of root.querySelectorAll('input[aria-label], input[placeholder]')) {
      const label = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim();
      if (labelRegex.test(label) && visible(el)) return el;
    }
    if (isPassword) {
      return Array.from(root.querySelectorAll('input[type="password"]')).find(visible) || null;
    }
    const texts = Array.from(root.querySelectorAll('input')).filter((el) => {
      const t = (el.getAttribute('type') || 'text').toLowerCase();
      return (t === 'text' || t === 'tel' || t === 'email') && visible(el);
    });
    return texts[fallbackIndex] || null;
  };
  const findComboboxes = () => {
    const root = mainRoot();
    const all = Array.from(root.querySelectorAll('[role="combobox"]')).filter(visible);
    const group = root.querySelector('[role="group"]');
    const groupBoxes = group ? Array.from(group.querySelectorAll('[role="combobox"]')).filter(visible) : [];
    const byLabel = (re, idx) => all.find((el) => re.test(el.getAttribute('aria-label') || '')) || groupBoxes[idx] || all[idx] || null;
    const month = byLabel(/select\\s*month|^month$/i, 0);
    const day = byLabel(/select\\s*day|^day$/i, 1);
    const year = byLabel(/select\\s*year|^year$/i, 2);
    return { day, month, year };
  };
  const findSubmit = () => {
    const root = mainRoot();
    const candidates = Array.from(root.querySelectorAll('[role="button"], button')).filter(visible);
    return candidates.find((el) => /^submit$/i.test((el.textContent || '').trim()))
      || candidates.find((el) => /^next$/i.test((el.textContent || '').trim()))
      || null;
  };
`;

const AT_STAGE = `(stage) => {
  ${DOM_HELPERS}
  const mobile = findInput(/mobile\\s*number\\s*or\\s*email|mobile\\s*number|email/i, 0);
  const password = findInput(/password/i, 0, true);
  const fullName = findInput(/full\\s*name/i, 1);
  const username = findInput(/^username$/i, 2);
  const boxes = findComboboxes();
  const submit = findSubmit();
  const onForm = !!(mobile && password && fullName && username && boxes.day && boxes.month && boxes.year && submit);
  if (stage === 'form') return onForm;
  if (stage === 'clean-form') {
    const hasError = !!mainRoot().querySelector('[aria-invalid="true"]');
    return onForm && !mobile.value && !password.value && !fullName.value && !username.value && !hasError;
  }
  if (stage === 'next') {
    const bodyText = (document.body && document.body.innerText || '').trim();
    return !onForm && bodyText.length > 0;
  }
  return false;
}`;

const SET_VALUE = `(el, value) => {
  if (!el) return false;
  el.focus();
  const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc && desc.set) desc.set.call(el, value); else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('blur', { bubbles: true }));
  return true;
}`;

const FILL_TEXT_FIELDS = `(arg) => {
  ${DOM_HELPERS}
  const set = ${SET_VALUE};
  return {
    mobile: set(findInput(/mobile\\s*number\\s*or\\s*email|mobile\\s*number|email/i, 0), arg.mobile),
    password: set(findInput(/password/i, 0, true), arg.password),
    fullName: set(findInput(/full\\s*name/i, 1), arg.fullName),
    username: set(findInput(/^username$/i, 2), arg.username),
  };
}`;

const OPEN_COMBOBOX = `(kind) => {
  ${DOM_HELPERS}
  const boxes = findComboboxes();
  const el = boxes[kind];
  if (!el) return { ok: false, controls: '' };
  el.scrollIntoView({ block: 'center' });
  el.click();
  return { ok: true, controls: el.getAttribute('aria-controls') || '' };
}`;

const PICK_COMBOBOX_OPTION = `(arg) => {
  const listbox = (arg.controls && document.getElementById(arg.controls))
    || Array.from(document.querySelectorAll('[role="listbox"]')).find((el) => el.getAttribute('aria-hidden') !== 'true');
  if (!listbox) return '';
  const options = Array.from(listbox.querySelectorAll('[role="option"]'));
  if (!options.length) return '';
  const monthNames = ['January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December'];
  let chosen = null;
  if (arg.kind === 'day') {
    chosen = options.find((o) => (o.textContent || '').trim() === String(arg.day)) || options[Number(arg.day) - 1] || null;
  } else if (arg.kind === 'month') {
    chosen = options.find((o) => (o.textContent || '').trim() === monthNames[Number(arg.monthIndex)])
      || options[Number(arg.monthIndex)] || null;
  } else if (arg.kind === 'year') {
    chosen = options.find((o) => (o.textContent || '').trim() === String(arg.year)) || null;
  }
  if (!chosen) return '';
  chosen.scrollIntoView({ block: 'nearest' });
  chosen.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
  chosen.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true }));
  chosen.click();
  return (chosen.textContent || '').trim();
}`;

const READ_FORM_STATE = `() => {
  ${DOM_HELPERS}
  const boxes = findComboboxes();
  const boxValue = (el, placeholderRe) => {
    if (!el) return '';
    const controls = el.getAttribute('aria-controls');
    const lb = controls ? document.getElementById(controls) : null;
    const selectedOpt = lb ? lb.querySelector('[role="option"][aria-selected="true"]') : null;
    if (selectedOpt) return (selectedOpt.textContent || '').trim();
    const nonPlaceholder = Array.from(el.querySelectorAll('span'))
      .map((s) => (s.textContent || '').trim())
      .find((t) => t && !placeholderRe.test(t));
    if (nonPlaceholder) return nonPlaceholder;
    const full = (el.textContent || '').trim();
    return full.replace(placeholderRe, '').trim();
  };
  return {
    mobile: (findInput(/mobile\\s*number\\s*or\\s*email|mobile\\s*number|email/i, 0)?.value || '').trim(),
    password: (findInput(/password/i, 0, true)?.value || ''),
    fullName: (findInput(/full\\s*name/i, 1)?.value || '').trim(),
    username: (findInput(/^username$/i, 2)?.value || '').trim(),
    day: boxValue(boxes.day, /^(select\\s*)?day$/i),
    month: boxValue(boxes.month, /^(select\\s*)?month$/i),
    year: boxValue(boxes.year, /^(select\\s*)?year$/i),
  };
}`;

const FOCUS_FIELD = `(which) => {
  ${DOM_HELPERS}
  const el = which === 'password'
    ? findInput(/password/i, 0, true)
    : findInput(/mobile\\s*number\\s*or\\s*email|mobile\\s*number|email/i, 0);
  if (!el) return false;
  el.focus();
  el.click();
  return true;
}`;

const SUBMIT_FORM = `() => {
  ${DOM_HELPERS}
  const btn = findSubmit();
  if (!btn) return false;
  if (btn.getAttribute('aria-disabled') === 'true' || btn.disabled) return false;
  btn.scrollIntoView({ block: 'center' });
  btn.focus();
  for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup']) {
    const Ev = type.startsWith('pointer') && typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
    btn.dispatchEvent(new Ev(type, { bubbles: true, cancelable: true }));
  }
  btn.click();
  return true;
}`;

const READ_SUBMIT_OUTCOME = `() => {
  ${DOM_HELPERS}
  const mobile = findInput(/mobile\\s*number\\s*or\\s*email|mobile\\s*number|email/i, 0);
  const password = findInput(/password/i, 0, true);
  const fullName = findInput(/full\\s*name/i, 1);
  const username = findInput(/^username$/i, 2);
  const boxes = findComboboxes();
  const submit = findSubmit();
  const onForm = !!(mobile && password && fullName && username && boxes.day && boxes.month && boxes.year && submit);
  const bodyText = (document.body && document.body.innerText || '').trim();
  const challenge = /just a moment|checking your browser|verify you are human|verifying you are human|attention required|enable javascript and cookies to continue|complete the security check|security verification|please wait while we check/i.test(bodyText)
    || !!document.querySelector('#cf-challenge-running, .cf-browser-verification, #challenge-running, #challenge-stage, #challenge-form');
  if (!onForm && !challenge && bodyText.length > 0) {
    return { nextPage: true, challenge: false, busy: false, mobileInvalid: false, mobileError: '', registrationError: '', otherError: '' };
  }

  const root = mainRoot();
  const busy = !!(
    (submit && submit.getAttribute('aria-disabled') === 'true')
    || root.querySelector('[aria-busy="true"], [role="progressbar"]')
  );

  const describedText = (el) => {
    if (!el) return '';
    const ids = (el.getAttribute('aria-describedby') || '').split(/\\s+/).filter(Boolean);
    for (const id of ids) {
      const target = document.getElementById(id);
      const text = (target?.textContent || '').trim();
      if (text) return text;
    }
    return '';
  };

  const mobileAriaInvalid = mobile?.getAttribute('aria-invalid') === 'true';
  const mobileDescribed = describedText(mobile);
  const bodyMobileError = (bodyText.match(/please enter a valid (?:mobile number or email address|email address)\.?/i) || [])[0] || '';
  const mobileTextMatch = /valid (?:mobile|phone)|invalid (?:mobile|phone)|(?:mobile|phone) number.*(?:invalid|not valid)/i.test(mobileDescribed)
    || /please enter a valid (?:mobile|phone|email)/i.test(bodyText);
  const mobileInvalid = !!(mobileAriaInvalid || mobileTextMatch);
  const mobileError = mobileDescribed || bodyMobileError || (mobileTextMatch ? 'Please enter a valid mobile number or email address.' : '');

  let registrationError = '';
  if (/an error occurred during your registration/i.test(bodyText)) {
    registrationError = 'An error occurred during your registration. Please try again.';
  } else if (/we couldn't create your account/i.test(bodyText)) {
    registrationError = "We couldn't create your account";
  }

  let otherError = '';
  for (const el of [password, fullName, username]) {
    if (el && el.getAttribute('aria-invalid') === 'true') {
      const msg = describedText(el);
      if (msg) { otherError = msg; break; }
    }
  }
  if (!otherError && /username.*(?:taken|unavailable|not available)/i.test(bodyText)) {
    otherError = 'Username is already taken';
  }

  return { nextPage: false, challenge, busy, mobileInvalid, mobileError, registrationError, otherError };
}`;

const DISMISS_ERROR_DIALOG = `() => {
  const dialogs = Array.from(document.querySelectorAll('[role="dialog"]'));
  for (const dlg of dialogs) {
    const text = dlg.innerText || '';
    if (!/an error occurred during your registration|create your account/i.test(text)) continue;
    const closeBtn = Array.from(dlg.querySelectorAll('[role="button"], button')).find((b) =>
      /^(ok|close|dismiss|try again)$/i.test((b.textContent || '').trim()));
    if (closeBtn) { closeBtn.click(); return true; }
  }
  return false;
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

/** Generates a randomized Instagram username using only characters Instagram allows. */
function makeUsername(firstName: string, lastName: string): string {
  const base = `${firstName}${lastName}`.toLowerCase().replace(/[^a-z0-9._]/g, '').slice(0, 20) || 'instauser';
  const suffix = Math.random().toString(36).slice(2, 8);
  return `${base}_${suffix}`.slice(0, 30);
}

/** Generates a randomized adult birth date guaranteed to be at least 19 years old. */
function pickAdultDob() {
  const year = new Date().getUTCFullYear() - (19 + Math.floor(Math.random() * 22));
  const monthIndex = Math.floor(Math.random() * 12);
  const day = 1 + Math.floor(Math.random() * 28);
  return { day, monthIndex, year };
}

async function selectCombobox(
  view: ServiceView,
  kind: 'day' | 'month' | 'year',
  arg: Record<string, unknown>,
  stop: () => boolean,
): Promise<string> {
  const opened = await view.evaluate<{ ok: boolean; controls: string }>(OPEN_COMBOBOX, kind).catch(() => ({ ok: false, controls: '' }));
  if (!opened.ok) throw new Error(`Instagram: ${kind} combobox not found`);
  await sleepStoppable(180, stop);
  const picked = await view.evaluate<string>(PICK_COMBOBOX_OPTION, { kind, controls: opened.controls, ...arg }).catch(() => '');
  if (!picked) throw new Error(`Instagram: could not select ${kind} option`);
  await sleepStoppable(150, stop);
  return picked;
}

async function waitForStage(view: ServiceView, stage: 'form' | 'next', stop: () => boolean, timeoutMs = 90_000) {
  await waitForPage(view, stop, {
    label: `Instagram ${stage} page`,
    readyFn: AT_STAGE,
    arg: stage,
    timeoutMs,
  });
}

type FormValues = { mobile: string; password: string; fullName: string; username: string };

async function fillRegistrationForm(view: ServiceView, values: FormValues, stop: () => boolean, actionPauseMs: number) {
  await view.evaluate(FILL_TEXT_FIELDS, values);
  await pause(stop, actionPauseMs);

  const dob = pickAdultDob();
  const pickedDay = await selectCombobox(view, 'day', { day: dob.day }, stop);
  const pickedMonth = await selectCombobox(view, 'month', { monthIndex: dob.monthIndex }, stop);
  const pickedYear = await selectCombobox(view, 'year', { year: dob.year }, stop);

  const state = await view.evaluate<{
    mobile: string;
    password: string;
    fullName: string;
    username: string;
    day: string;
    month: string;
    year: string;
  }>(READ_FORM_STATE);

  if (!state.mobile || !state.password || !state.fullName || !state.username) {
    throw new Error('Instagram: registration text fields were not filled');
  }
  if (!state.day || !state.month || !state.year) {
    throw new Error('Instagram: date of birth was not selected');
  }
  return { state, dobText: `${pickedDay} ${pickedMonth} ${pickedYear}` };
}

type SubmitOutcome =
  | { kind: 'next' }
  | { kind: 'invalid-number'; message: string; waitMs: number }
  | { kind: 'error'; message: string };

async function readSubmitOutcome(view: ServiceView) {
  return view.evaluate<{
    nextPage: boolean;
    challenge: boolean;
    busy: boolean;
    mobileInvalid: boolean;
    mobileError: string;
    registrationError: string;
    otherError: string;
  }>(READ_SUBMIT_OUTCOME).catch(() => null);
}

function outcomeFromState(
  state: Awaited<ReturnType<typeof readSubmitOutcome>>,
  allowFormErrors: boolean,
  stepWaitMs: number,
): SubmitOutcome | null {
  if (!state) return null;
  if (state.nextPage) return { kind: 'next' };
  if (allowFormErrors && !state.busy) {
    if (state.mobileInvalid) {
      return { kind: 'invalid-number', message: state.mobileError || 'Invalid mobile number', waitMs: 0 };
    }
    if (state.registrationError) {
      return { kind: 'invalid-number', message: state.registrationError, waitMs: stepWaitMs };
    }
    if (state.otherError) {
      return { kind: 'error', message: state.otherError };
    }
  }
  return null;
}

/** Instagram defers phone validation until focus leaves the mobile input. */
async function probeFocusValidation(view: ServiceView, stop: () => boolean, stepWaitMs: number): Promise<SubmitOutcome | null> {
  const sequence: Array<'mobile' | 'password'> = ['mobile', 'password', 'mobile', 'password'];
  for (const field of sequence) {
    if (stop()) throw new Error('Stopped');
    await view.evaluate<boolean>(FOCUS_FIELD, field).catch(() => false);
    await sleepStoppable(field === 'password' ? 300 : 200, stop);
    const hit = outcomeFromState(await readSubmitOutcome(view), true, stepWaitMs);
    if (hit) return hit;
  }
  return null;
}

async function waitAfterSubmit(view: ServiceView, stop: () => boolean, stepWaitMs: number, timeoutMs = 90_000): Promise<SubmitOutcome> {
  const startedAt = Date.now();
  const deadline = startedAt + timeoutMs;
  const initialState = await readSubmitOutcome(view);
  const hadRegErrorAtSubmit = !!initialState?.registrationError;
  let sawBusy = !!initialState?.busy;
  let sawRegErrorCleared = !hadRegErrorAtSubmit;
  let probedFocus = false;

  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    const elapsed = Date.now() - startedAt;
    const settled = elapsed >= 1_000;
    const state = await readSubmitOutcome(view);
    // A Cloudflare/browser-verification interstitial is not a successful next page.
    if (state?.challenge) {
      await sleep(250);
      continue;
    }
    if (state?.busy) sawBusy = true;
    if (state && !state.registrationError) sawRegErrorCleared = true;

    const regErrorFresh = sawBusy || sawRegErrorCleared || elapsed >= 3_000;
    const effectiveState = state && !regErrorFresh ? { ...state, registrationError: '' } : state;
    const hit = outcomeFromState(effectiveState, settled, stepWaitMs);
    if (hit) return hit;

    if (settled && state && !state.busy && !probedFocus) {
      probedFocus = true;
      const afterProbe = await probeFocusValidation(view, stop, stepWaitMs);
      if (afterProbe && (afterProbe.kind !== 'invalid-number' || afterProbe.waitMs === 0 || regErrorFresh)) {
        return afterProbe;
      }
      continue;
    }

    await sleep(250);
  }
  throw new Error('Instagram: timed out waiting for registration submission');
}

export const instagramService: AutomationService = {
  key: 'instagram',
  name: 'Instagram',
  startUrl: 'https://www.instagram.com/accounts/emailsignup/',
  usesTempMail: false,
  resetBrowserPerRound: true,

  async waitForStart(view, stop, timeoutMs, _proxyEnabled, waitMs) {
    await waitForStage(view, 'form', stop, timeoutMs ?? 90_000);
    await sleepStoppable(waitMs ? waitMs('step_wait') : 5_000, stop);
  },

  async run(ctx) {
    const { view, proxyEnabled, stepPause, waitMs, firstName, lastName, password, number, getNumber, log, stop } = ctx;
    const pageSettleMs = waitMs('page_settle');
    const actionPauseMs = waitMs('action_pause');
    const stepWaitMs = waitMs('step_wait');
    const retryWaitMsCfg = waitMs('retry_wait');

    // The environment can be applied after the previous reset, so confirm the form
    // and any verification challenge are settled before inspecting or filling it.
    await waitForPage(view, stop, {
      label: 'Instagram form before round',
      readyFn: AT_STAGE,
      arg: 'form',
      timeoutMs: 90_000,
    });

    const alreadyClean = await view.evaluate<boolean>(AT_STAGE, 'clean-form').catch(() => false);
    if (!alreadyClean) {
      await view.goto(this.startUrl);
      await waitForStage(view, 'form', stop);
    }
    await stepPause(pageSettleMs);
    await pause(stop, actionPauseMs);

    let currentNumber: NumberInfo = number;
    let mobile = fullNumber(currentNumber);
    if (!mobile) throw new Error('Instagram: full phone number missing from number API response');

    const username = makeUsername(firstName, lastName);
    const fullName = `${firstName} ${lastName}`;
    const form = await fillRegistrationForm(view, { mobile, password, fullName, username }, stop, actionPauseMs);

    await log('registration form filled', {
      fullName: form.state.fullName,
      username: form.state.username,
      dob: form.dobText,
      mobile: form.state.mobile,
    });

    for (let retry = 0; retry <= MAX_NUMBER_RETRIES; retry++) {
      if (stop()) return;
      if (!await view.evaluate<boolean>(SUBMIT_FORM).catch(() => false)) {
        throw new Error('Instagram: Submit button not found or disabled');
      }
      await log(retry === 0 ? `form submitted (${mobile})` : `retry ${retry}/${MAX_NUMBER_RETRIES} submitted (${mobile})`);

      const outcome = await waitAfterSubmit(view, stop, stepWaitMs, 90_000);
      if (outcome.kind === 'next') {
        if (stop()) return;
        await log('next page reached; waiting for it to settle');
        await waitForPage(view, stop, {
          label: 'Instagram next page',
          timeoutMs: 90_000,
          settleMs: stepWaitMs,
        });
        await stepPause(pageSettleMs);
        return;
      }

      if (outcome.kind === 'error') {
        throw new Error(`Instagram: ${outcome.message}`);
      }

      if (retry >= MAX_NUMBER_RETRIES) {
        await log(`number retries exhausted after ${MAX_NUMBER_RETRIES} attempts; moving to next round (${outcome.message})`);
        return;
      }

      await log(`registration retry ${retry + 1}/${MAX_NUMBER_RETRIES} (${outcome.message})`);
      await view.evaluate<boolean>(DISMISS_ERROR_DIALOG).catch(() => false);
      currentNumber = await getNumber();
      if (stop()) return;
      mobile = fullNumber(currentNumber);
      if (!mobile) throw new Error('Instagram: retry full phone number missing');

      const formReady = await view.evaluate<boolean>(AT_STAGE, 'form').catch(() => false);
      if (!formReady) {
        await view.goto(this.startUrl);
        await waitForStage(view, 'form', stop);
      }
      await fillRegistrationForm(view, { mobile, password, fullName, username }, stop, actionPauseMs);
      await stepPause(pageSettleMs);
      const retryWaitMs = Math.max(outcome.waitMs, stepWaitMs, retryWaitMsCfg);
      if (retryWaitMs > 0) {
        await log(`waiting ${retryWaitMs / 1000}s before retrying with new number`);
        await sleepStoppable(retryWaitMs, stop);
      }
    }
  },
};
