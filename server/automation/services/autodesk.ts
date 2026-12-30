import type { NumberInfo } from '../../numbers/client';
import { resolveCountryProfile } from '../countryProfile';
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

const AT_STAGE = `(stage) => {
  const visible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  const findBtn = (pattern) => Array.from(document.querySelectorAll('button')).find(
    (b) => visible(b) && pattern.test((b.textContent || b.innerText || '').trim()),
  );

  if (stage === 'form1') {
    const phone = document.querySelector('#schema-form-phone');
    const cc = document.querySelector('#schema-form-phoneCountryCode');
    const submit = document.querySelector('button[data-testid="trial-intake-submit-button"]') || findBtn(/complete to submit/i);
    return visible(phone) && visible(cc) && visible(submit);
  }

  if (stage === 'form2') {
    const root = document.querySelector('#schema-form-phoneVerification');
    if (!visible(root)) return false;
    const sendBtn = findBtn(/^send security code$/i);
    const phone = document.querySelector('#schema-form-phoneVerification-phone');
    return visible(sendBtn) || visible(phone);
  }

  return false;
}`;

const CHECK_COUNTRY_SELECTED = `(arg) => {
  const box = document.querySelector(arg.comboboxSelector);
  if (!box) return false;
  const cc = String(arg.countryCode || '').trim().toUpperCase();
  const dial = String(arg.dialCode || '').replace(/\\D/g, '');
  if (!cc && !dial) return false;

  const wrapper = box.closest('.MuiSelect-root, .MuiInputBase-root') || box.parentElement;
  const nativeInput = wrapper ? wrapper.querySelector('input.MuiSelect-nativeInput, input') : null;
  const nativeVal = String((nativeInput && nativeInput.value) || '').trim().toUpperCase();
  const boxText = String(box.textContent || box.innerText || '').trim().toUpperCase();

  if (cc && dial) {
    return nativeVal === cc + '_' + dial || (boxText.includes(cc) && boxText.includes('+' + dial));
  }
  if (cc) return nativeVal.startsWith(cc + '_') || boxText.includes(cc);
  return nativeVal.endsWith('_' + dial) || boxText.includes('+' + dial);
}`;

const OPEN_COUNTRY_SELECT = `(comboboxSelector) => {
  const box = document.querySelector(comboboxSelector);
  if (!box) return false;
  box.scrollIntoView({ block: 'center' });
  if (box.getAttribute('aria-expanded') !== 'true') {
    box.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
    box.click();
  }
  return true;
}`;

const PICK_COUNTRY_OPTION = `(arg) => {
  const visible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  const listbox = Array.from(document.querySelectorAll('[role="listbox"], ul.MuiMenu-list')).find(visible);
  if (!listbox) return { ok: false, retry: true };

  const options = Array.from(listbox.querySelectorAll('[role="option"], li')).filter(visible);
  if (!options.length) return { ok: false, retry: true };

  const cc = String(arg.countryCode || '').trim().toUpperCase();
  const dial = String(arg.dialCode || '').replace(/\\D/g, '');
  const cname = String(arg.country || '').trim().toLowerCase();

  const val = (el) => String(el.getAttribute('data-value') || '').trim().toUpperCase();
  const txt = (el) => String(el.textContent || el.innerText || '').trim();

  let match = null;
  if (cc && dial) {
    const exact = cc + '_' + dial;
    match = options.find((el) => val(el) === exact);
  }
  if (!match && cc) {
    match = options.find((el) => val(el).startsWith(cc + '_'));
  }
  if (!match && cc && dial) {
    match = options.find((el) => {
      const t = txt(el).toUpperCase();
      return t.includes(cc) && t.includes('+' + dial);
    });
  }
  if (!match && dial) {
    match = options.find((el) => val(el).endsWith('_' + dial));
  }
  if (!match && dial) {
    match = options.find((el) => txt(el).includes('+' + dial));
  }
  if (!match && cname) {
    match = options.find((el) => txt(el).toLowerCase().includes(cname));
  }

  if (!match) {
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', code: 'Escape', bubbles: true }));
    return { ok: false, retry: false, available: options.slice(0, 5).map((o) => val(o) || txt(o)) };
  }

  match.scrollIntoView({ block: 'nearest' });
  match.click();
  return { ok: true, text: txt(match), value: val(match) };
}`;

const FILL_PHONE = `(arg) => {
  const el = document.querySelector(arg.selector);
  if (!el) return { ok: false, value: '' };
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
  el.scrollIntoView({ block: 'center' });
  el.focus();
  if (setter) {
    setter.call(el, '');
    el.dispatchEvent(new Event('input', { bubbles: true }));
    setter.call(el, arg.value);
  } else {
    el.value = arg.value;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  el.dispatchEvent(new Event('keyup', { bubbles: true }));
  el.blur();
  return { ok: true, value: el.value };
}`;

const CLICK_FORM1_SUBMIT = `() => {
  const visible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  const btn = document.querySelector('button[data-testid="trial-intake-submit-button"]')
    || Array.from(document.querySelectorAll('button')).find((b) => visible(b) && /complete to submit/i.test((b.textContent || b.innerText || '').trim()));
  if (!btn || !visible(btn) || btn.disabled) return false;
  btn.scrollIntoView({ block: 'center' });
  btn.click();
  return true;
}`;

const CLICK_SEND_CODE = `() => {
  const visible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  const root = document.querySelector('#schema-form-phoneVerification') || document;
  const btn = Array.from(root.querySelectorAll('button')).find(
    (b) => visible(b) && /^send security code$/i.test((b.textContent || b.innerText || '').trim()),
  );
  if (!btn || btn.disabled || btn.getAttribute('aria-busy') === 'true') return false;
  btn.scrollIntoView({ block: 'center' });
  btn.click();
  return true;
}`;

const DETECT_FORM2_OUTCOME = `() => {
  const visible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  const root = document.querySelector('#schema-form-phoneVerification') || document;
  const buttons = Array.from(root.querySelectorAll('button')).filter(visible);

  // Check success FIRST: after a prior failure, Autodesk keeps the old error alert in the DOM
  // even when a subsequent attempt succeeds and reveals the OTP + Resend code UI.
  const resendBtn = buttons.find((b) => /^resend code$/i.test((b.textContent || b.innerText || '').trim()));
  const verifyBtn = buttons.find((b) => /^verify$/i.test((b.textContent || b.innerText || '').trim()));
  const otpLabel = Array.from(root.querySelectorAll('label')).find((l) => /enter the security code/i.test((l.textContent || '').trim()));
  if (resendBtn || verifyBtn || (otpLabel && visible(otpLabel))) {
    return 'success';
  }

  const sendBtn = buttons.find((b) => /^send security code$/i.test((b.textContent || b.innerText || '').trim()));
  const sendBusy = Boolean(sendBtn && (sendBtn.disabled || sendBtn.getAttribute('aria-busy') === 'true'));
  const alertText = Array.from(root.querySelectorAll('[role="alert"], .MuiAlert-message, .MuiFormHelperText-root, .Mui-error'))
    .filter(visible)
    .map((el) => (el.textContent || el.innerText || '').trim())
    .join(' ');
  const bodyText = (root.textContent || '').trim();
  const failurePattern = /unable to send a code to this number|please enter a valid phone number/i;
  const hasFailureMsg = failurePattern.test(alertText) || failurePattern.test(bodyText);

  if (hasFailureMsg && sendBtn && !sendBusy) {
    return 'failed';
  }

  return 'pending';
}`;

const CLICK_RESEND_CODE = `() => {
  const visible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  const root = document.querySelector('#schema-form-phoneVerification') || document;
  const btn = Array.from(root.querySelectorAll('button')).find(
    (b) => visible(b) && /^resend code$/i.test((b.textContent || b.innerText || '').trim()),
  );
  if (!btn || btn.disabled || btn.getAttribute('aria-busy') === 'true') return false;
  btn.scrollIntoView({ block: 'center' });
  btn.click();
  return true;
}`;

const CLICK_BACK = `() => {
  const visible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  const btn = document.querySelector('button[data-click-loc="phone_verification_back"]')
    || (document.querySelector('#schema-form-phoneVerification')
      ? document.querySelector('button[data-testid="trial-intake-back-button"]')
      : null);
  if (!btn || !visible(btn) || btn.disabled) return false;
  btn.scrollIntoView({ block: 'center' });
  btn.click();
  return true;
}`;

const IS_ON_FORM2 = `() => {
  const visible = (el) => Boolean(el && (el.offsetWidth > 0 || el.offsetHeight > 0 || el.getClientRects().length > 0));
  return visible(document.querySelector('#schema-form-phoneVerification'))
    || visible(document.querySelector('button[data-click-loc="phone_verification_back"]'));
}`;

async function waitForStage(
  view: ServiceView,
  stage: 'form1' | 'form2',
  stop: () => boolean,
  timeoutMs = 90_000,
) {
  await waitForPage(view, stop, {
    label: `Autodesk ${stage} stage`,
    readyFn: AT_STAGE,
    arg: stage,
    timeoutMs,
  });
}

async function selectCountryCode(
  view: ServiceView,
  comboboxSelector: string,
  number: NumberInfo,
  stop: () => boolean,
  log: (msg: string, data?: unknown) => Promise<void>,
) {
  const fullDigits = (number.full || number.phone || '').replace(/\D/g, '');
  const natDigits = (number.national || '').replace(/\D/g, '');
  const prefixDial = fullDigits && natDigits && fullDigits.endsWith(natDigits) && fullDigits.length > natDigits.length
    ? fullDigits.slice(0, fullDigits.length - natDigits.length)
    : '';
  const profile = resolveCountryProfile({
    country: number.country,
    countryCode: number.countryCode,
    dialCode: number.dialCode || prefixDial,
    phone: number.full || number.phone,
  });
  const countryCode = (number.countryCode || profile?.iso2 || '').trim().toUpperCase();
  const dialCode = (number.dialCode || prefixDial || '').replace(/\D/g, '');
  const country = (number.country || profile?.name || '').trim();

  if (!countryCode && !dialCode && !country) {
    throw new Error(`Autodesk: could not determine country/dial code from number "${number.phone}"`);
  }

  const alreadySelected = await view.evaluate<boolean>(CHECK_COUNTRY_SELECTED, {
    comboboxSelector,
    countryCode,
    dialCode,
  });
  if (alreadySelected) {
    await log(`country code already selected: ${countryCode} +${dialCode}`);
    return;
  }

  const opened = await view.evaluate<boolean>(OPEN_COUNTRY_SELECT, comboboxSelector);
  if (!opened) throw new Error(`Autodesk: country code selector not found (${comboboxSelector})`);

  const deadline = Date.now() + 8_000;
  let lastResult: { ok: boolean; retry?: boolean; text?: string; value?: string; available?: string[] } = { ok: false, retry: true };
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    await sleep(200);
    lastResult = await view.evaluate(PICK_COUNTRY_OPTION, {
      countryCode,
      dialCode,
      country,
    });
    if (lastResult.ok || !lastResult.retry) break;
  }

  if (!lastResult.ok) {
    const sample = lastResult.available?.length ? ` (seen: ${lastResult.available.join(', ')})` : '';
    throw new Error(
      `Autodesk: country code option not found for ${countryCode} (+${dialCode})${sample}`,
    );
  }
  await log(`country code selected: ${lastResult.text || lastResult.value}`);
}

async function fillPhoneNumber(
  view: ServiceView,
  selector: string,
  nationalNumber: string,
  log: (msg: string, data?: unknown) => Promise<void>,
) {
  const res = await view.evaluate<{ ok: boolean; value: string }>(FILL_PHONE, {
    selector,
    value: nationalNumber,
  });
  if (!res.ok) throw new Error(`Autodesk: phone input not found (${selector})`);
  await log(`national number entered: ${res.value || nationalNumber}`);
}

async function clickWhenReady(
  view: ServiceView,
  clickFn: string,
  label: string,
  stop: () => boolean,
  timeoutMs = 15_000,
) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    const clicked = await view.evaluate<boolean>(clickFn);
    if (clicked) return;
    await sleep(200);
  }
  throw new Error(`Autodesk: ${label} button not found or disabled`);
}

export const autodeskService: AutomationService = {
  key: 'autodesk',
  name: 'Autodesk',
  startUrl: 'https://www.autodesk.com/products/autocad/trial-intake',
  usesTempMail: false,
  resetBrowserPerRound: false,
  preserveSession: true,
  rotateRangeEveryNumbers: 5,

  async waitForStart(view, stop, timeoutMs) {
    await waitForStage(view, 'form1', stop, timeoutMs ?? 120_000);
  },

  async run(ctx) {
    const { view, stepPause, waitMs, number, rangeDisplay, getNextNumber, getCurrentRange, log, stop } = ctx;
    const actionPauseMs = waitMs('action_pause');
    const afterForm1SubmitMs = waitMs('after_form1_submit');
    const afterSendCodeClickMs = waitMs('after_send_code_click');
    const resendDelayMs = waitMs('resend_delay');
    const afterResendMs = waitMs('after_resend');
    const afterBackMs = waitMs('after_back');
    let currentRange = rangeDisplay;

    const ensureOnForm1 = async () => {
      const onForm2 = await view.evaluate<boolean>(IS_ON_FORM2).catch(() => false);
      if (onForm2) {
        await log('Currently on Form 2; clicking Back to return to Form 1');
        await clickWhenReady(view, CLICK_BACK, 'Back', stop, 15_000);
        await stepPause(afterBackMs);
      }
      await waitForStage(view, 'form1', stop, 120_000);
    };

    const submitForm1AndOpenForm2 = async (activeNumber: NumberInfo) => {
      await ensureOnForm1();

      await selectCountryCode(view, '#schema-form-phoneCountryCode', activeNumber, stop, log);
      await stepPause(actionPauseMs);
      await fillPhoneNumber(view, '#schema-form-phone', activeNumber.national, log);
      await stepPause(actionPauseMs);

      await clickWhenReady(view, CLICK_FORM1_SUBMIT, 'Complete to submit', stop, 15_000);
      await log('Complete to submit clicked');
      await stepPause(afterForm1SubmitMs);

      await waitForStage(view, 'form2', stop, 90_000);
      await clickWhenReady(view, CLICK_SEND_CODE, 'Send security code', stop, 15_000);
      await log(`Send security code clicked for ${activeNumber.phone}`);
    };

    try {
      // Stage 1: ensure we are on autodesk-form-1 without reloading the page.
      await submitForm1AndOpenForm2(number);

      // Retry loop on Form 2 until we reach the success stage.
      while (!stop()) {
        await sleepStoppable(afterSendCodeClickMs, stop);

        const outcomeDeadline = Date.now() + 30_000;
        let outcome: 'success' | 'failed' | 'pending' = 'pending';
        while (Date.now() < outcomeDeadline) {
          if (stop()) throw new Error('Stopped');
          outcome = await view.evaluate<'success' | 'failed' | 'pending'>(DETECT_FORM2_OUTCOME);
          if (outcome === 'success' || outcome === 'failed') break;
          await sleep(300);
        }

        if (outcome === 'success') {
          await log('Send security code succeeded');
          break;
        }

        if (outcome === 'pending') {
          throw new Error('Autodesk: timed out waiting for Send security code result');
        }

        await log('Send security code failed; trying another number');
        const retryNumber = await getNextNumber();
        if (stop()) throw new Error('Stopped');

        const nextRange = getCurrentRange?.() ?? currentRange;
        const rangeRotated = nextRange !== currentRange;
        currentRange = nextRange;

        if (rangeRotated) {
          await log(`Range rotated to ${currentRange} on Form 2; clicking Back to return to Form 1`);
          await clickWhenReady(view, CLICK_BACK, 'Back', stop, 15_000);
          await stepPause(afterBackMs);
          await submitForm1AndOpenForm2(retryNumber);
        } else {
          await selectCountryCode(view, '#schema-form-phoneVerification-country', retryNumber, stop, log);
          await stepPause(actionPauseMs);
          await fillPhoneNumber(view, '#schema-form-phoneVerification-phone', retryNumber.national, log);
          await stepPause(actionPauseMs);

          await clickWhenReady(view, CLICK_SEND_CODE, 'Send security code', stop, 15_000);
          await log(`Send security code clicked for ${retryNumber.phone}`);
        }
      }

      if (stop()) throw new Error('Stopped');

      // Stage 3 (Success): click Resend code two times with 1s delay between clicks.
      await clickWhenReady(view, CLICK_RESEND_CODE, 'Resend code (1st)', stop, 10_000);
      await log('Resend code clicked (1/2)');
      await stepPause(resendDelayMs);

      await clickWhenReady(view, CLICK_RESEND_CODE, 'Resend code (2nd)', stop, 10_000);
      await log('Resend code clicked (2/2)');
      await stepPause(afterResendMs);

      // Return to Form 1 via Back button for the next round.
      await clickWhenReady(view, CLICK_BACK, 'Back', stop, 15_000);
      await log('Back button clicked; returning to form 1');
      await stepPause(afterBackMs);

      await waitForStage(view, 'form1', stop, 90_000);
    } catch (err) {
      if (!stop()) {
        const onForm2 = await view.evaluate<boolean>(IS_ON_FORM2).catch(() => false);
        if (onForm2) {
          await log('Automation failed on Form 2; clicking Back to return to Form 1').catch(() => undefined);
          await view.evaluate<boolean>(CLICK_BACK).catch(() => false);
          await sleepStoppable(afterBackMs, stop).catch(() => undefined);
        }
      }
      throw err;
    }
  },
};
