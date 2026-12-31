import type { AutomationService, ServiceView } from '../types';
import type { NumberInfo } from '../../numbers/client';
import { resolveCountryProfile } from '../countryProfile';
import { waitForPage } from '../wait';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(400);
const digits = (value?: string) => (value || '').replace(/\D/g, '');

const BASE_URL = 'https://dashboard.stripe.com/register';
const DEFAULT_SETTINGS_URL = 'https://dashboard.stripe.com/settings';

type PhoneTarget = {
  iso: string;
  country: string;
  dial: string;
  national: string;
  full: string;
};

/** Stripe's phone modal has a separate country picker + a tel-national input. */
function resolvePhoneTarget(number: NumberInfo): PhoneTarget {
  const profile = resolveCountryProfile(number);
  const full = (digits(number.full || number.phone) || '').replace(/^00/, '');
  const nationalCandidate = digits(number.nationalFormat || number.national);
  const dialFromApi = digits(number.dialCode);
  const dial = dialFromApi
    || (nationalCandidate && full.endsWith(nationalCandidate) && full.length > nationalCandidate.length
      ? full.slice(0, full.length - nationalCandidate.length)
      : '');

  let national = nationalCandidate || (dial && full.startsWith(dial) ? full.slice(dial.length) : full);
  if (dial && national.startsWith(dial) && full === national) {
    national = national.slice(dial.length);
  }

  return {
    iso: (number.countryCode || profile?.iso2 || '').trim().toUpperCase(),
    country: (number.country || profile?.name || '').trim(),
    dial,
    national,
    full: full ? `+${full}` : '',
  };
}

type Stage =
  | 'register'
  | 'business'
  | 'email_verified'
  | 'settings'
  | 'personal'
  | 'phone_code'
  | 'phone_form'
  | 'phone_done'
  | 'unknown';

const DOC_HELPERS = `
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.05));
  };
  const q = (sel) => Array.from(document.querySelectorAll(sel)).filter(visible);
  const textOf = (el) => ((el?.innerText || el?.textContent || el?.value || '') + '').replace(/\\s+/g, ' ').trim();
  const low = (el) => textOf(el).toLowerCase();
  const labelText = (el) => {
    if (!el) return '';
    const aria = (el.getAttribute('aria-label') || '').trim();
    if (aria) return aria;
    const id = el.id && document.querySelector('label[for="' + CSS.escape(el.id) + '"]');
    if (id) return textOf(id);
    const wrap = el.closest('label');
    if (wrap) return textOf(wrap);
    const field = el.closest('fieldset');
    const legend = field?.querySelector('legend');
    return textOf(legend);
  };
  const setNativeValue = (el, value) => {
    const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    if (setter) setter.call(el, value); else el.value = value;
  };
  const inputEvent = (el, value, inputType) => {
    if (typeof InputEvent !== 'undefined') {
      el.dispatchEvent(new InputEvent('input', { bubbles: true, data: value, inputType }));
    } else {
      el.dispatchEvent(new Event('input', { bubbles: true }));
    }
  };
  const setVal = (el, value) => {
    if (!el) return false;
    el.focus?.();
    el.click?.();
    setNativeValue(el, '');
    inputEvent(el, '', 'deleteContentBackward');
    setNativeValue(el, String(value));
    inputEvent(el, String(value), 'insertText');
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'a' }));
    el.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'a' }));
    el.blur?.();
    return true;
  };
  const clickEl = (el) => {
    if (!el) return false;
    el.scrollIntoView?.({ block: 'center' });
    for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) {
      const Ctor = type.startsWith('pointer') && typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
      try { el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window })); } catch {}
    }
    try { el.click?.(); } catch {}
    return true;
  };
  // Single activation for toggles (country picker, checkboxes, modal actions):
  // clickEl above fires a synthetic click AND el.click(), which double-toggles them.
  const clickOnce = (el) => {
    if (!el) return false;
    el.scrollIntoView?.({ block: 'center' });
    for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) {
      const Ctor = type.startsWith('pointer') && typeof PointerEvent !== 'undefined' ? PointerEvent : MouseEvent;
      try { el.dispatchEvent(new Ctor(type, { bubbles: true, cancelable: true, view: window })); } catch {}
    }
    return true;
  };
  const enabled = (el) => !!el && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  const buttons = () => q('button, [role="button"], a[role="button"], input[type="submit"]');
  const byText = (re) => buttons().find((el) => re.test(textOf(el)) || re.test(el.getAttribute('aria-label')||'') || re.test(el.getAttribute('data-testid')||''));
  const byTestId = (id) => q('[data-testid="' + CSS.escape(id) + '"]')[0] || null;
`;

const DETECT_STAGE = `() => {
  ${DOC_HELPERS}
  const url = location.href.toLowerCase();
  const body = (document.body?.innerText || '').toLowerCase();
  const hasCodeInput = !!document.querySelector('[data-testid="code-puncher-input"]') && visible(document.querySelector('[data-testid="code-puncher-input"]'));
  const hasPhoneField = !!q('input[type="tel"][aria-label*="phone" i], input[autocomplete="tel-national"], input[placeholder*="123"]').find((el) => {
    const t = (labelText(el) + ' ' + (el.getAttribute('aria-label')||'')).toLowerCase();
    return /phone|mobile/.test(t) || el.getAttribute('autocomplete') === 'tel-national';
  });
  const hasSubmitPhone = !!buttons().find((el) => /submit|send code|continue|save/.test(low(el)) && /submit|send code|continue|save/.test(low(el)) && (el.closest('[role="dialog"], form, [class*="Dialog"]') || hasPhoneField));
  const phoneModal = !!q('[role="dialog"], [class*="Dialog"]').find((el) => /contact phone|mobile number|phone number/.test(low(el)));
  if (hasCodeInput || /enter the 6-digit verification code/.test(body)) return 'phone_code';
  if (phoneModal && hasPhoneField) return 'phone_form';
  if (url.includes('/settings/user') || /personal details/.test(body) && /contact phone|authentication methods/.test(body)) return 'personal';
  if (url.includes('/settings') && /personal details|communication preferences/.test(body)) return 'settings';
  if (/email verified/.test(body) || byTestId('email-verified-dialog-close-button') || /activate products/.test(body) && /go to dashboard/.test(body)) return 'email_verified';
  const business = byTestId('business_name_input') || q('input').find((el) => /business name|company name/.test((labelText(el) + ' ' + (el.getAttribute('placeholder')||'')).toLowerCase()));
  if (business && (url.includes('onboarding') || /business/.test(body))) return 'business';
  const email = byTestId('register-email-input') || q('input').find((el) => /email/.test((labelText(el)+' '+(el.name||'')+' '+(el.type||'')).toLowerCase()));
  const pwd = byTestId('register-password-input') || q('input[type="password"]')[0];
  const name = byTestId('register-name-input') || q('input').find((el) => /full name|name/.test((labelText(el)+' '+(el.name||'')).toLowerCase()) && !/business|company/.test((labelText(el)).toLowerCase()));
  if (email && pwd && name && /create account|sign up/.test(body)) return 'register';
  if (url.includes('/register')) return 'register';
  return 'unknown';
}`;

async function readStage(view: ServiceView): Promise<Stage> {
  try {
    const s = await view.evaluate<string>(DETECT_STAGE);
    if (['register','business','email_verified','settings','personal','phone_code','phone_form','phone_done'].includes(s)) return s as Stage;
  } catch {}
  return 'unknown';
}

async function waitForStripeReady(
  view: ServiceView,
  stage: Stage | 'any',
  stop: () => boolean,
  timeoutMs = 90_000,
  proxyEnabled = false,
) {
  await waitForPage(view, stop, {
    label: stage === 'any' ? 'Stripe page' : `Stripe ${stage} page`,
    timeoutMs,
    settleMs: proxyEnabled ? 1500 : 500,
    readyFn: `(wanted) => {
      const visible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect?.();
        const style = window.getComputedStyle?.(el);
        return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.05));
      };
      const q = (sel) => Array.from(document.querySelectorAll(sel)).filter(visible);
      const body = ((document.body && document.body.innerText) || '').toLowerCase();
      const url = (location.href || '').toLowerCase();
      const has = (sel) => {
        const el = document.querySelector(sel);
        return !!(el && visible(el));
      };
      const email = document.querySelector('[data-testid="register-email-input"]') || document.querySelector('input[type="email"]') || document.querySelector('input[name="email"]');
      const pass = document.querySelector('[data-testid="register-password-input"]') || document.querySelector('input[type="password"]');
      const name = document.querySelector('[data-testid="register-name-input"]') || document.querySelector('input[name="name"]');
      const business = document.querySelector('[data-testid="business_name_input"]');
      const codeInput = document.querySelector('[data-testid="code-puncher-input"]');
      const phoneInput = q('input[type="tel"], input[autocomplete="tel-national"]').find((el) => {
        const m = ((el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('name')||'') + ' ' + (el.getAttribute('autocomplete')||'')).toLowerCase();
        return /phone|mobile|tel/.test(m);
      });
      const phoneModal = q('[role="dialog"], [class*="Dialog"]').some((el) => /contact phone|mobile number|phone number/i.test((el.textContent||'')));
      const personal = url.includes('/settings/user') || (/personal details/.test(body) && /contact phone|authentication methods|password/.test(body));
      const settings = url.includes('/settings') && /personal details|communication preferences|team and security/.test(body);
      const verified = /email verified/.test(body) || !!document.querySelector('[data-testid="email-verified-dialog-close-button"]');

      const current = (() => {
        if (codeInput && visible(codeInput)) return 'phone_code';
        if (phoneModal && phoneInput) return 'phone_form';
        if (personal) return 'personal';
        if (settings && !url.includes('/settings/user')) return 'settings';
        if (verified) return 'email_verified';
        if (business && visible(business)) return 'business';
        if ((email && visible(email)) || (pass && visible(pass)) || (name && visible(name)) || location.pathname.includes('/register')) return 'register';
        return 'unknown';
      })();

      if (wanted === 'any') {
        if (current !== 'unknown') return true;
        return q('input,button,[role="button"],a').length > 0 && !/just a moment|checking your browser/i.test(body);
      }
      if (current === wanted) return true;
      if (wanted === 'register') return !!((email && visible(email)) && (pass && visible(pass)) && location.pathname.includes('/register'));
      if (wanted === 'business') return !!(business && visible(business));
      if (wanted === 'email_verified') return verified;
      if (wanted === 'settings') return settings && !url.includes('/settings/user');
      if (wanted === 'personal') return personal;
      return false;
    }`,
    arg: stage,
  });
}

const FILL_REGISTER = `(arg) => {
  ${DOC_HELPERS}
  const email = byTestId('register-email-input') || q('input').find((el) => /email/.test((labelText(el)+' '+(el.getAttribute('name')||'')+' '+el.type).toLowerCase()));
  const name = byTestId('register-name-input') || q('input').find((el) => /full name/.test((labelText(el)+' '+(el.getAttribute('name')||'')).toLowerCase()) && !/business|company/.test(labelText(el).toLowerCase()));
  const pass = byTestId('register-password-input') || q('input[type="password"]')[0];
  const okEmail = setVal(email, arg.email);
  const okName = setVal(name, arg.fullName);
  const okPass = setVal(pass, arg.password);

  // Stripe register requires marketing/terms consent checkbox before submit can enable.
  let consentChecked = false;
  const consent = document.querySelector('#RegisterConsentCheckbox')
    || q('input[type="checkbox"]').find((el) => /consent|terms|agree|privacy/i.test((el.id||'') + ' ' + (el.name||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.closest('label')?.textContent||'') + ' ' + (el.closest('[class*="Checkbox"]')?.parentElement?.textContent||'')))
    || q('input[type="checkbox"]')[0];
  if (consent) {
    if (!consent.checked) {
      clickOnce(consent);
      // Some styled checkboxes only toggle via label/container.
      if (!consent.checked) {
        const label = consent.closest('label') || (consent.id ? document.querySelector('label[for="' + CSS.escape(consent.id) + '"]') : null);
        if (label) clickOnce(label);
      }
      if (!consent.checked) {
        consent.checked = true;
        consent.dispatchEvent(new Event('input', { bubbles: true }));
        consent.dispatchEvent(new Event('change', { bubbles: true }));
      }
    }
    consentChecked = !!consent.checked;
  }

  return { ok: okEmail && okName && okPass, okEmail, okName, okPass, consentChecked };
}`;

const SUBMIT_REGISTER = `() => {
  ${DOC_HELPERS}
  const btn = byTestId('register-submit-button') || buttons().find((el) => /create account|sign up|continue/i.test(textOf(el)) && /submit|create/i.test((el.type||'') + ' ' + (el.getAttribute('data-testid')||'') + ' ' + textOf(el)));
  if (!btn) return { ok: false, reason: 'submit-not-found' };
  if (!enabled(btn)) return { ok: false, reason: 'submit-disabled' };
  clickOnce(btn);
  return { ok: true, text: textOf(btn).slice(0, 60) };
}`;

const FILL_BUSINESS = `(arg) => {
  ${DOC_HELPERS}
  const input = byTestId('business_name_input') || q('input').find((el) => /business name|company name/.test((labelText(el)+' '+(el.getAttribute('placeholder')||'')+' '+(el.getAttribute('name')||'')).toLowerCase()));
  const ok = setVal(input, arg.businessName);
  return { ok };
}`;

const SUBMIT_BUSINESS = `() => {
  ${DOC_HELPERS}
  const btn = buttons().find((el) => /^continue$/i.test(textOf(el)) || /continue/i.test(el.getAttribute('data-db-analytics-name')||''));
  if (!btn) return { ok: false, reason: 'continue-not-found' };
  if (!enabled(btn)) return { ok: false, reason: 'continue-disabled' };
  clickOnce(btn);
  return { ok: true, text: textOf(btn).slice(0, 60) };
}`;

const CLICK_EMAIL_VERIFIED_DONE = `() => {
  ${DOC_HELPERS}
  const norm = (t) => (t || '').replace(/\\s+/g, ' ').trim();
  const isDoneText = (t) => /^done$/i.test(norm(t));

  const docs = [document];
  for (const frame of Array.from(document.querySelectorAll('iframe'))) {
    try {
      const d = frame.contentDocument || frame.contentWindow?.document;
      if (d) docs.push(d);
    } catch {}
  }

  const allDeep = (selector) => {
    const out = [];
    const walk = (root) => {
      if (!root || !root.querySelectorAll) return;
      for (const el of Array.from(root.querySelectorAll(selector))) out.push(el);
      for (const el of Array.from(root.querySelectorAll('*'))) {
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    };
    for (const doc of docs) walk(doc);
    return out;
  };

  const rectVisible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };

  const all = allDeep('button, [role="button"], a[role="button"], input[type="submit"], input[type="button"], a, [data-testid], [class*="Button"], [class*="button"]')
    .filter((el) => visible(el) || rectVisible(el))
    .filter((el, i, arr) => arr.indexOf(el) === i);

  const textIsDone = (el) => isDoneText(textOf(el)) || isDoneText(el.getAttribute?.('aria-label') || '') || isDoneText(el.getAttribute?.('title') || '') || isDoneText(el.value || '');

  const btn = allDeep('[data-testid="email-verified-dialog-close-button"]').find((el) => visible(el) || rectVisible(el))
    || all.find((el) => textIsDone(el))
    || all.find((el) => /go to dashboard/i.test(textOf(el)))
    || all.find((el) => /^continue$/i.test(textOf(el)) && !!el.closest('[role="dialog"], [class*="Dialog"], [class*="Modal"]'))
    || all.find((el) => /^close$/i.test(textOf(el)) && !!el.closest('[role="dialog"], [class*="Dialog"], [class*="Modal"]'))
    || all.find((el) => /email[-_ ]?verified.*(done|close|continue)|go[-_ ]?to[-_ ]?dashboard|(^|[^a-z])done([^a-z]|$)/i.test((el.getAttribute('data-testid')||'') + ' ' + (el.getAttribute('data-db-analytics-name')||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.className||'')));

  if (btn) { clickEl(btn); return { ok: true, text: (textOf(btn) || btn.getAttribute?.('aria-label') || btn.value || '').slice(0, 60) }; }

  // Fallback: any visible element whose text/aria/value is exactly "Done" (prefer smallest/clickable).
  const doneCandidates = allDeep('button, [role="button"], a, span, div, p, label, input[type="submit"], input[type="button"]')
    .filter((el) => visible(el) || rectVisible(el))
    .filter((el) => {
      const t = textOf(el);
      const aria = norm(el.getAttribute?.('aria-label') || el.getAttribute?.('title') || '');
      const val = norm(el.value || '');
      return isDoneText(t) || isDoneText(aria) || isDoneText(val);
    })
    .map((el) => {
      const r = el.getBoundingClientRect();
      return { el, area: r.width * r.height, w: r.width, h: r.height };
    })
    .filter((x) => x.w < 700 && x.h < 240)
    .sort((a, b) => a.area - b.area);

  if (doneCandidates.length) {
    const picked = doneCandidates[0].el;
    const clickable = picked.closest('button, [role="button"], a, input[type="submit"], input[type="button"]') || picked;
    clickEl(clickable);
    return { ok: true, text: (textOf(clickable) || clickable.getAttribute?.('aria-label') || clickable.value || '').slice(0, 60), via: 'fallback' };
  }

  // Last resort: if "Email verified" dialog is present, click its primary-looking action.
  const body = ((document.body?.innerText || '') + '').toLowerCase();
  if (/email verified/.test(body)) {
    const dialogs = allDeep('[role="dialog"], [class*="Dialog"], [class*="Modal"], [aria-modal="true"]').filter((el) => visible(el) || rectVisible(el));
    const scopes = dialogs.length ? dialogs : docs;
    for (const scope of scopes) {
      const root = scope.querySelectorAll ? scope : scope;
      const scopeButtons = Array.from(root.querySelectorAll?.('button, [role="button"], a[role="button"], input[type="submit"], input[type="button"], a') || [])
        .filter((el) => visible(el) || rectVisible(el));
      const primary = scopeButtons.find((el) => /(^|\\b)(done|go to dashboard|continue|close)(\\b|$)/i.test(norm(textOf(el) + ' ' + (el.getAttribute?.('aria-label')||''))))
        || scopeButtons.find((el) => /primary|confirm|submit/i.test((el.className||'') + ' ' + (el.getAttribute?.('data-db-analytics-name')||'')))
        || (scopeButtons.length === 1 ? scopeButtons[0] : null);
      if (primary) { clickEl(primary); return { ok: true, text: (textOf(primary) || primary.getAttribute?.('aria-label') || '').slice(0, 60), via: 'dialog-primary' }; }
    }
  }

  return {
    ok: false,
    reason: 'done-not-found',
    seen: all.slice(0, 20).map((el) => textOf(el) || (el.getAttribute?.('aria-label')||'') || (el.getAttribute?.('data-testid')||'') || (el.value||'')).map((t) => norm(t).slice(0, 40)).filter(Boolean),
    hasVerifiedText: /email verified/.test(body),
  };
}`;

const GET_SETTINGS_URL = `() => {
  const norm = (href) => {
    if (!href) return '';
    if (href.startsWith('http')) return href;
    if (href.startsWith('/')) return location.origin + href;
    return '';
  };
  const candidates = [
    document.querySelector('a[data-testid="chrome-settings-menu-trigger"][href]'),
    ...Array.from(document.querySelectorAll('a[href]')),
  ].filter(Boolean);

  for (const a of candidates) {
    const href = (a.getAttribute('href') || '').trim();
    if (!href) continue;
    const abs = norm(href);
    if (!abs) continue;
    if (/\\/settings\\/user(?:[/?#]|$)/i.test(abs)) return abs.replace(/\\/settings\\/user(?=[/?#]|$).*/i, '/settings');
    if (/\\/settings(?:[/?#]|$)/i.test(abs) && !/\/settings\/(team|billing|tax|integration)/i.test(abs)) return abs;
  }

  const m = (location.pathname || '').match(/^(\\/acct_[^/]+)/i) || (location.href || '').match(/(\\/acct_[^/]+)/i);
  if (m) return location.origin + m[1] + '/settings';
  return location.origin + '/settings';
}`;

const CLICK_PERSONAL_DETAILS = `() => {
  ${DOC_HELPERS}
  const all = Array.from(document.querySelectorAll('a[href], button, [role="button"]')).filter(visible);
  const link =
    all.find((el) => /\\/settings\\/user(?:[/?#]|$)/i.test(el.getAttribute('href') || ''))
    || all.find((el) => /personal details/i.test(textOf(el)))
    || all.find((el) => /personal details/i.test((el.getAttribute('aria-label')||'')));
  if (!link) return { ok: false, reason: 'personal-details-not-found' };
  clickEl(link);
  return { ok: true, text: textOf(link).slice(0, 80), href: (link.getAttribute('href') || '').slice(0, 200) };
}`;

const CLICK_ADD_CONTACT_PHONE = `() => {
  ${DOC_HELPERS}
  const btn = buttons().find((el) => /add contact phone number/i.test(textOf(el)) || /add contact/i.test(textOf(el)) && /phone/i.test(textOf(el)));
  if (!btn) return { ok: false, reason: 'add-contact-phone-not-found' };
  clickEl(btn);
  return { ok: true, text: textOf(btn).slice(0, 60) };
}`;

const FILL_PHONE_CODE = `(code) => {
  ${DOC_HELPERS}
  // Stripe's segmented code widgets keep their real input nearly transparent
  // (and some versions use aria-label="Verification code" without a test id).
  // Do not use q() here: it filters by opacity and hides this usable input.
  const candidates = Array.from(document.querySelectorAll('[data-testid="code-puncher-input"], input[autocomplete="one-time-code"], input[aria-label*="code" i]'));
  const input = candidates.find((el) => {
    const style = window.getComputedStyle?.(el);
    const rect = el.getBoundingClientRect?.();
    return !!rect && rect.width > 0 && rect.height > 0
      && (!style || (style.display !== 'none' && style.visibility !== 'hidden'))
      && !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  });
  if (!input) return { ok: false, reason: 'code-input-not-found' };
  const digits = String(code).replace(/\D/g, '').slice(0, 6);
  if (digits.length < 6) return { ok: false, reason: 'invalid-code' };
  input.focus?.();
  input.click?.();
  setNativeValue(input, digits);
  input.dispatchEvent(new InputEvent('input', { bubbles: true, data: digits, inputType: 'insertText' }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  return { ok: true, digits };
}`;

const OPEN_PHONE_COUNTRY = `() => {
  ${DOC_HELPERS}
  const dialog = q('[role="dialog"]')[0] || q('[class*="Dialog"]')[0] || document;
  const flag = dialog.querySelector('[data-testid="flag-icon"][data-value]')
    || document.querySelector('[data-testid="flag-icon"][data-value]');
  const trigger = (flag && flag.closest('[role="button"], button, a'))
    || dialog.querySelector('a[role="button"][aria-haspopup], button[aria-haspopup], [role="button"][aria-haspopup]')
    || dialog.querySelector('[aria-label*="country" i][role="button"]');
  if (!trigger) return { ok: false, reason: 'country-trigger-not-found' };
  trigger.setAttribute('data-otp-country-trigger', '1');
  const expanded = /true/.test(trigger.getAttribute('aria-expanded') || '');
  const manyFlags = q('[data-testid="flag-icon"][data-value]').length > 1;
  const alreadyOpen = expanded || manyFlags;
  if (!alreadyOpen) clickOnce(trigger);
  return {
    ok: true,
    alreadyOpen,
    currentFlag: (flag?.getAttribute('data-value') || '').toUpperCase(),
    currentDial: textOf(dialog.querySelector('[aria-label="Country calling code"]')),
  };
}`;

const SELECT_PHONE_COUNTRY = `(arg) => {
  ${DOC_HELPERS}
  const norm = (s) => (s || '').toLowerCase().normalize('NFD').replace(/[\\u0300-\\u036f]/g, '').replace(/[^a-z0-9+]+/g, ' ').trim();
  const iso = String(arg.iso || '').trim().toUpperCase();
  const countryName = String(arg.country || '').trim();
  const dial = String(arg.dialCode || '').replace(/\\D/g, '');
  const dialog = q('[role="dialog"]')[0] || q('[class*="Dialog"]')[0] || document;
  const calling = textOf(dialog.querySelector('[aria-label="Country calling code"]'));
  const triggerFlag = dialog.querySelector('[data-testid="flag-icon"][data-value]')
    || document.querySelector('[data-testid="flag-icon"][data-value]');
  const currentFlag = (triggerFlag?.getAttribute('data-value') || '').toUpperCase();
  if (iso && currentFlag === iso && (!dial || calling.replace(/\\D/g, '') === dial)) {
    return { ok: true, already: true, currentFlag, calling };
  }
  if (!iso && dial && calling.replace(/\\D/g, '') === dial) {
    return { ok: true, already: true, currentFlag, calling };
  }

  const trigger = dialog.querySelector('[data-otp-country-trigger]') || document.querySelector('[data-otp-country-trigger]');
  const optionFlags = () => q('[data-testid="flag-icon"][data-value]')
    .filter((el) => el !== triggerFlag && !trigger?.contains(el));
  const controls = trigger?.getAttribute('aria-controls');
  const controlled = controls ? document.getElementById(controls) : null;

  // Locate the smallest container holding the country list (Stripe renders its
  // picker in a popover portal with generated class names).
  let listScope = null;
  const initialFlags = optionFlags();
  if (initialFlags.length) {
    let node = initialFlags[0].parentElement;
    while (node && node !== document.body && !initialFlags.every((f) => node.contains(f))) {
      node = node.parentElement;
    }
    if (node && node !== document.body) listScope = node;
  }
  const scope = controlled || listScope
    || q('[role="listbox"], [role="menu"], [class*="Popover"], [class*="popover"]').filter((el) => !el.contains(trigger)).pop()
    || document;

  // Type the country name (or ISO/dial) into the picker's search field if present.
  const search = Array.from(scope.querySelectorAll('input')).filter(visible)
    .find((el) => el.type !== 'hidden' && el.type !== 'tel' && !el.disabled)
    || q('input').find((el) => /search|country|find/i.test((el.getAttribute('placeholder')||'') + ' ' + (el.getAttribute('aria-label')||'')) && el !== dialog.querySelector('input[type="tel"]'));
  const query = countryName || iso || (dial ? '+' + dial : '');
  if (search && query) {
    search.focus?.();
    setNativeValue(search, '');
    inputEvent(search, '', 'deleteContentBackward');
    setNativeValue(search, query);
    inputEvent(search, query, 'insertText');
    search.dispatchEvent(new Event('change', { bubbles: true }));
  }

  // Re-read after typing so React has rendered the filtered country rows.
  const fromFlags = optionFlags().map((flag) => {
    const row = flag.closest('[role="option"], [role="menuitem"], li, [data-testid*="option" i], [class*="Option"], [class*="option"], [class*="Item"], [class*="item"], [role="button"], button, a')
      || flag.parentElement?.parentElement || flag.parentElement;
    return { el: row, text: textOf(row), value: (flag.getAttribute('data-value') || '').toUpperCase() };
  });
  const fallback = Array.from(scope.querySelectorAll('[role="option"], [role="menuitem"], li, [data-testid*="option" i]'))
    .filter(visible)
    .filter((el) => !el.contains(trigger) && el !== trigger)
    .map((el) => ({ el, text: textOf(el), value: (el.getAttribute('data-value') || '').toUpperCase() }));
  const options = (fromFlags.length ? fromFlags : fallback)
    .filter((o, i, arr) => o.text.length > 0 && o.text.length < 140 && arr.findIndex((x) => x.el === o.el) === i);

  const byIso = iso && options.find((o) => o.value === iso
    || (o.value === '' && new RegExp('(^|[^a-z])' + iso.toLowerCase() + '([^a-z]|$)').test(norm(o.text))));
  const byName = countryName && options.find((o) => norm(o.text).includes(norm(countryName)));
  const byDial = dial && options.find((o) => norm(o.text).includes('+' + dial) || norm(o.text).includes('(' + dial + ')') || o.value === dial);
  const match = byIso || byName || byDial;
  if (!match) {
    return { ok: false, reason: 'country-option-not-found', flagCount: initialFlags.length, scope: scope.tagName + '.' + String(scope.className || '').slice(0, 60), sample: options.slice(0, 12).map((o) => o.text + ' [' + o.value + ']') };
  }
  clickOnce(match.el);
  return { ok: true, text: match.text.slice(0, 80), value: match.value };
}`;

const READ_PHONE_COUNTRY = `() => {
  const dialog = document.querySelector('[role="dialog"]') || document;
  const calling = dialog.querySelector('[aria-label="Country calling code"]');
  const flag = dialog.querySelector('[data-testid="flag-icon"][data-value]');
  return {
    calling: ((calling && calling.textContent) || '').trim(),
    flag: ((flag && flag.getAttribute('data-value')) || '').trim().toUpperCase(),
  };
}`;

const FILL_PHONE_NUMBER = `(arg) => {
  ${DOC_HELPERS}
  const dialog = q('[role="dialog"]')[0] || q('[class*="Dialog"]')[0] || document;
  const candidates = Array.from(dialog.querySelectorAll('input[type="tel"], input[autocomplete="tel-national"], input[aria-label*="phone" i]'));
  const phone = candidates.find((el) => {
    const meta = (labelText(el) + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('placeholder')||'') + ' ' + (el.getAttribute('autocomplete')||'') + ' ' + (el.getAttribute('name')||'')).toLowerCase();
    return /phone|mobile|number/.test(meta) && !/code|otp|verification/.test(meta);
  })
    || candidates.find((el) => (el.getAttribute('autocomplete')||'').includes('tel'))
    || q('input[aria-label="Phone number"], input[autocomplete="tel-national"]')[0];
  if (!phone) return { ok: false, reason: 'phone-input-not-found' };
  const ok = setVal(phone, arg.nationalNumber);
  return { ok, value: phone.value || '' };
}`;

const SUBMIT_PHONE_FORM = `() => {
  ${DOC_HELPERS}
  const dialog = q('[role="dialog"], [class*="Dialog"]')[0] || document;
  const btns = Array.from(dialog.querySelectorAll('button, [role="button"], input[type="submit"]')).filter(visible);
  const btn = btns.find((el) => /submit|send code|continue|save|verify/i.test(textOf(el))) || btns.find((el) => /submit/i.test(el.getAttribute('data-db-analytics-name')||''));
  if (!btn) return { ok: false, reason: 'submit-not-found' };
  if (!enabled(btn)) return { ok: false, reason: 'submit-disabled', text: textOf(btn).slice(0, 40) };
  clickOnce(btn);
  return { ok: true, text: textOf(btn).slice(0, 60) };
}`;

const CLICK_BACK_FROM_CODE = `() => {
  ${DOC_HELPERS}
  const exact = document.querySelector('[data-db-analytics-name="enter_phone_code_back_button"]');
  const spanButton = Array.from(document.querySelectorAll('span')).find((el) => /^back$/i.test(textOf(el)))?.closest('button, [role="button"], a');
  const btn = exact || spanButton
    || buttons().find((el) => /^back$/i.test(textOf(el)) || /back/i.test(el.getAttribute('data-db-analytics-name')||''));
  if (!btn) return { ok: false, reason: 'back-not-found' };
  btn.scrollIntoView?.({ block: 'center' });
  try { btn.focus?.(); } catch {}
  try { btn.click?.(); } catch {}
  return { ok: true, text: textOf(btn).slice(0, 40), exact: btn === exact };
}`;

const CLOSE_PHONE_MODAL = `() => {
  ${DOC_HELPERS}
  const dialog = q('[role="dialog"]')[0] || q('[class*="Dialog"], [class*="Modal"], [aria-modal="true"]')[0];
  if (!dialog) return { ok: false, reason: 'phone-modal-not-found' };
  const btns = Array.from(dialog.querySelectorAll('button, [role="button"], a')).filter(visible);
  const close = btns.find((el) => /^(close|cancel)$/i.test(textOf(el))
    || /close|dismiss/i.test((el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('data-testid') || ''))
    || el.getAttribute('data-db-analytics-name') === 'close_button');
  if (!close) return { ok: false, reason: 'phone-modal-close-not-found' };
  clickOnce(close);
  return { ok: true };
}`;

const HAS_CONTACT_PHONE_VALUE = `() => {
  ${DOC_HELPERS}
  const body = (document.body?.innerText || '');
  const hasAdd = /add contact phone number/i.test(body);
  const hasPhone = /\+\d[\d\s().-]{6,}/.test(body);
  return { hasAdd, hasPhone };
}`;

const HAS_TOO_MANY_ATTEMPTS = `() => {
  ${DOC_HELPERS}
  const matches = (el) => /too many attempts/i.test(low(el));
  if (q('[role="alert"], [aria-live="polite"], [aria-live="assertive"], [data-testid*="error" i], [class*="error" i]').some(matches)) return true;
  const dialog = q('[role="dialog"]')[0] || document.body;
  return matches(dialog);
}`;

const hasTooManyAttempts = (view: ServiceView) =>
  view.evaluate<boolean>(HAS_TOO_MANY_ATTEMPTS).catch(() => false);

async function fillStripePhoneModal(
  view: ServiceView,
  number: NumberInfo,
  log: (message: string, data?: unknown) => Promise<void>,
  maybePause: (stepKey: string) => Promise<void>,
): Promise<PhoneTarget> {
  const target = resolvePhoneTarget(number);
  if (!target.national) throw new Error(`Stripe: no national number for ${number.phone}`);
  await maybePause('before_phone_fill');
  await log('stripe: preparing phone modal', { iso: target.iso, country: target.country, dial: target.dial, national: target.national });

  // Stripe's phone dialog uses a separate country picker; set it before filling
  // the tel-national input so Submit receives the right calling code.
  for (let attempt = 0; attempt < 5; attempt++) {
    const open = await view.evaluate<{ ok: boolean; alreadyOpen?: boolean; reason?: string }>(OPEN_PHONE_COUNTRY);
    if (!open.ok) throw new Error(`Stripe: phone country picker not found (${open.reason || 'unknown'})`);
    if (!open.alreadyOpen) await sleep(350);
    const selected = await view.evaluate<{ ok: boolean; already?: boolean; reason?: string; text?: string; sample?: string[]; scope?: string; flagCount?: number }>(SELECT_PHONE_COUNTRY, {
      iso: target.iso,
      country: target.country,
      dialCode: target.dial,
    });
    await sleep(250);
    const actual = await view.evaluate<{ calling: string; flag: string }>(READ_PHONE_COUNTRY).catch(() => ({ calling: '', flag: '' }));
    const dialOk = !target.dial || digits(actual.calling) === target.dial;
    const isoOk = !target.iso || actual.flag === target.iso;
    if (selected.ok && ((dialOk && isoOk) || (target.dial && dialOk) || (target.iso && isoOk))) {
      if (!selected.already) {
        await log('stripe: phone country selected', { iso: target.iso, flag: actual.flag, calling: actual.calling, option: selected.text });
      }
      break;
    }
    await log('stripe: phone country selection retry', {
      attempt: attempt + 1,
      reason: selected.reason,
      sample: selected.sample,
      scope: selected.scope,
      flagCount: selected.flagCount,
      expected: { iso: target.iso, dial: target.dial },
      actual,
    });
    if (attempt === 4) throw new Error(`Stripe: could not select phone country ${target.iso || target.country} (+${target.dial})`);
    await sleep(400);
  }

  const filled = await view.evaluate<{ ok: boolean; reason?: string; value?: string }>(FILL_PHONE_NUMBER, { nationalNumber: target.national });
  if (!filled.ok) throw new Error(`Stripe: phone input not found (${filled.reason || 'unknown'})`);
  await maybePause('before_phone_submit');
  for (let attempt = 0; attempt < 12; attempt++) {
    const submitted = await view.evaluate<{ ok: boolean; reason?: string; text?: string }>(SUBMIT_PHONE_FORM);
    if (submitted.ok) return target;
    if (submitted.reason !== 'submit-disabled') throw new Error(`Stripe: phone submit failed (${submitted.reason || 'unknown'})`);
    await sleep(250);
  }
  throw new Error('Stripe: phone submit stayed disabled');
}

async function closeAndReopenPhoneModal(
  view: ServiceView,
  stop: () => boolean,
  maybePause: (stepKey: string) => Promise<void>,
  log: (message: string, data?: unknown) => Promise<void>,
) {
  const close = await view.evaluate<{ ok: boolean; reason?: string }>(CLOSE_PHONE_MODAL);
  if (!close.ok) throw new Error(`Stripe: could not close phone modal (${close.reason || 'unknown'})`);
  await waitForAnyStage(view, ['personal'], stop, 30_000);
  const reopen = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_ADD_CONTACT_PHONE);
  if (!reopen.ok) throw new Error(`Stripe: could not reopen phone modal (${reopen.reason || 'unknown'})`);
  await waitForAnyStage(view, ['phone_form'], stop, 30_000);
  await log('stripe: phone modal closed and reopened for another number');
  await maybePause('after_phone_submit_wait');
}

async function waitForAnyStage(view: ServiceView, stages: Stage[], stop: () => boolean, timeoutMs = 60_000): Promise<Stage> {
  const wanted = new Set(stages);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (stop()) throw new Error('Stopped');
    const stage = await readStage(view);
    if (wanted.has(stage)) return stage;
    await sleep(500);
  }
  return readStage(view);
}

async function waitForStageChange(view: ServiceView, from: Stage | Stage[], stop: () => boolean, timeoutMs = 30_000) {
  const fromSet = new Set(Array.isArray(from) ? from : [from]);
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (stop()) throw new Error('Stopped');
    const stage = await readStage(view);
    if (!fromSet.has(stage) && stage !== 'unknown') return stage;
    await sleep(500);
  }
  return readStage(view);
}

export const stripeService: AutomationService = {
  key: 'stripe',
  name: 'Stripe',
  startUrl: BASE_URL,
  usesTempMail: true,
  resetBrowserPerRound: true,

  async waitForStart(view, stop, timeoutMs = 120_000, proxyEnabled = false) {
    await waitForStripeReady(view, 'register', stop, timeoutMs, proxyEnabled);
  },

  async run(ctx) {
    const { view, stop, log, tempMail, waitMs, stepPause } = ctx;
    const proxyEnabled = ctx.proxyEnabled;
    const registration = ctx.registration ?? { firstName: ctx.firstName, lastName: ctx.lastName, password: ctx.password };

    const maybePause = async (stepKey: string) => {
      if (!stop()) await stepPause(waitMs(stepKey));
    };

    if (stop()) throw new Error('Stopped');
    if (ctx.waitForStart) await ctx.waitForStart('register');

    await log('stripe: waiting for register form');
    await waitForStripeReady(view, 'register', stop, 120_000, proxyEnabled);

    if (stop()) throw new Error('Stopped');
    await maybePause('register_settle');
    await log('stripe: filling register form');
    const filled = await view.evaluate<{ ok: boolean; okEmail: boolean; okName: boolean; okPass: boolean; consentChecked?: boolean }>(FILL_REGISTER, {
      email: tempMail?.address ?? '',
      fullName: `${registration.firstName} ${registration.lastName}`,
      password: registration.password,
    });
    if (!filled.ok) throw new Error(`Stripe: register form not filled (email=${filled.okEmail} name=${filled.okName} pass=${filled.okPass})`);
    await log('stripe: register form filled', { consentChecked: !!filled.consentChecked });

    await maybePause('before_register_submit');
    let submitted = await view.evaluate<{ ok: boolean; reason?: string; text?: string }>(SUBMIT_REGISTER);
    if (!submitted.ok && submitted.reason === 'submit-disabled') {
      // Consent/validation can enable the button slightly after field events.
      for (let i = 0; i < 20 && !stop(); i++) {
        await sleep(250);
        submitted = await view.evaluate<{ ok: boolean; reason?: string; text?: string }>(SUBMIT_REGISTER);
        if (submitted.ok || submitted.reason !== 'submit-disabled') break;
      }
    }
    if (!submitted.ok) throw new Error(`Stripe: create account not submitted (${submitted.reason || 'unknown'})`);
    await log('stripe: create account submitted', { button: submitted.text || '' });

    // Wait for Stripe verification email and open the verify link.
    if (!tempMail) throw new Error('Stripe: temp mail is required');
    await maybePause('before_verify_email_wait');
    await log('stripe: waiting for verify email link');
    const verify = await tempMail.waitForStripeVerifyLink(180_000);
    if (stop()) throw new Error('Stopped');
    await log('stripe: verify email found, opening link', { preview: (verify.message?.preview || '').slice(0, 120) });
    await maybePause('before_open_verify_link');
    await view.goto(verify.url);
    await waitForStripeReady(view, 'email_verified', stop, 120_000, proxyEnabled);
    await maybePause('after_verify_link_load');

    // Click Done/Go to Dashboard on verified screen (if present), then proceed.
    // Give the verified confirmation UI time to fully render before looking for the button.
    await sleep(4_500);
    let done = await view.evaluate<{ ok: boolean; text?: string; reason?: string; seen?: string[] }>(CLICK_EMAIL_VERIFIED_DONE);
    if (!done.ok) {
      const start = Date.now();
      while (!stop() && Date.now() - start < 10_000) {
        await sleep(500);
        done = await view.evaluate<{ ok: boolean; text?: string; reason?: string; seen?: string[] }>(CLICK_EMAIL_VERIFIED_DONE);
        if (done.ok) break;
      }
    }
    if (done.ok) {
      await log('stripe: email verified confirmation clicked', { button: done.text || '' });
      await maybePause('after_email_verified_click');
      await waitForStageChange(view, 'email_verified', stop, 60_000).catch(() => undefined);
    } else {
      await log('stripe: email verified confirmation not shown, continuing', { stage: await readStage(view).catch(() => 'unknown'), seen: (done.seen || []).slice(0, 8) });
    }

    // Business name form (form-2).
    const stageAfterVerify = await waitForAnyStage(view, ['business', 'settings', 'personal'], stop, 90_000);
    if (stageAfterVerify === 'business') {
      await maybePause('business_settle');
      await log('stripe: filling business name');
      const biz = await view.evaluate<{ ok: boolean }>(FILL_BUSINESS, { businessName: `${registration.firstName} ${registration.lastName} Services` });
      if (!biz.ok) throw new Error('Stripe: business name input not found');
      await maybePause('before_business_continue');
      const cont = await view.evaluate<{ ok: boolean; reason?: string }>(SUBMIT_BUSINESS);
      if (!cont.ok) throw new Error(`Stripe: business continue not submitted (${cont.reason || 'unknown'})`);
      await log('stripe: business name submitted');
      // Stripe may transition through intermediate onboarding forms; skip them by going to settings.
      await sleep(2_000);
    } else {
      await log('stripe: business form not shown, continuing', { stage: stageAfterVerify });
    }

    // Skip forms 3/4/5 and go directly to settings.
    if (stop()) throw new Error('Stopped');
    await maybePause('before_open_settings');
    const settingsUrl = await view.evaluate<string>(GET_SETTINGS_URL).catch(() => DEFAULT_SETTINGS_URL);
    const targetSettingsUrl = settingsUrl || DEFAULT_SETTINGS_URL;
    await log('stripe: opening settings page', { url: targetSettingsUrl });

    const navigateToSettings = async () => {
      const current = await view.evaluate<string>('() => location.href').catch(() => '');
      if (/\/settings(?:[/?#]|$)/i.test(current) && !/\/settings\/user(?:[/?#]|$)/i.test(current)) {
        await log('stripe: already on settings URL, reloading to ensure content renders', { href: current });
      }
      try {
        await view.goto(targetSettingsUrl);
      } catch (err) {
        await log('stripe: settings goto failed, trying in-page navigation', { error: err instanceof Error ? err.message : String(err), url: targetSettingsUrl });
        await view.evaluate(`(url) => { location.assign(url); return true; }`, targetSettingsUrl).catch(() => null);
      }
    };

    await navigateToSettings();
    try {
      await waitForStripeReady(view, 'settings', stop, 120_000, proxyEnabled);
    } catch (err) {
      // Retry once; sometimes Stripe lands on a shell page before settings content renders.
      const href = await view.evaluate<string>('() => location.href').catch(() => '');
      const onSettingsUrl = /\/settings(?:[/?#]|$)/i.test(href) && !/\/settings\/user(?:[/?#]|$)/i.test(href);
      if (onSettingsUrl) {
        await log('stripe: settings URL loaded but readiness probe missed, continuing', { href, error: err instanceof Error ? err.message : String(err) });
      } else {
        await log('stripe: settings page not ready, retrying navigation', { href, error: err instanceof Error ? err.message : String(err), url: targetSettingsUrl });
        if (stop()) throw err;
        await sleep(1_000);
        await navigateToSettings();
        await waitForStripeReady(view, 'settings', stop, 120_000, proxyEnabled);
      }
    }
    const settingsHref = await view.evaluate<string>('() => location.href').catch(() => '');
    await log('stripe: settings page ready', { href: settingsHref });
    await maybePause('settings_settle');

    // Form-6: click Personal details.
    await log('stripe: opening personal details');
    let pd = await view.evaluate<{ ok: boolean; reason?: string; text?: string; href?: string }>(CLICK_PERSONAL_DETAILS);
    if (!pd.ok) {
      const start = Date.now();
      while (!stop() && Date.now() - start < 15_000) {
        await sleep(500);
        pd = await view.evaluate<{ ok: boolean; reason?: string; text?: string; href?: string }>(CLICK_PERSONAL_DETAILS);
        if (pd.ok) break;
      }
    }
    if (!pd.ok) {
      // maybe already on personal details
      const s = await readStage(view);
      if (s !== 'personal') throw new Error(`Stripe: personal details link not found (${pd.reason || 'unknown'})`);
    } else {
      await log('stripe: personal details clicked', { text: pd.text || '', href: pd.href || '' });
      await waitForAnyStage(view, ['personal'], stop, 60_000);
    }
    await maybePause('personal_settle');

    // Form-7: click add contact phone number.
    await log('stripe: opening add contact phone number');
    const add = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_ADD_CONTACT_PHONE);
    if (!add.ok) throw new Error(`Stripe: add contact phone number not found (${add.reason || 'unknown'})`);
    await waitForAnyStage(view, ['phone_code', 'phone_form'], stop, 60_000);
    await maybePause('after_add_contact_click');

    // Form-8: enter Stripe 6-digit code (098-466 style) from temp mail; auto-submits.
    let stage = await readStage(view);
    if (stage !== 'phone_form') {
      await log('stripe: waiting for phone verification code email');
      const codeMsg = await tempMail.waitForStripeCode(180_000);
      if (stop()) throw new Error('Stopped');
      const code = (codeMsg.code || '').replace(/\D/g, '').slice(0, 6);
      if (code.length !== 6 || /^(\d)\1{5}$/.test(code)) {
        throw new Error(`Stripe: invalid verification code (${codeMsg.code || 'empty'})`);
      }
      await maybePause('before_phone_code_fill');
      const filledCode = await view.evaluate<{ ok: boolean; reason?: string }>(FILL_PHONE_CODE, code);
      if (!filledCode.ok) throw new Error(`Stripe: phone code input not found (${filledCode.reason || 'unknown'})`);
      await log('stripe: phone verification code entered', { code });
      await waitForAnyStage(view, ['phone_form'], stop, 60_000);
      await maybePause('after_phone_code_submit');
    } else {
      await log('stripe: phone form opened without code step');
    }

    // Each attempt uses a fresh number. After two attempts, close/reopen the
    // modal for two more fresh numbers before restarting the sequence.
    // A "Too many attempts" rate limit gets one modal close/reopen recovery
    // with another number; if it repeats, fail the round so the engine restarts
    // the whole flow from the beginning.
    const maxAttempts = 4;
    let currentNumber = ctx.number;
    let rateLimitRecovered = false;
    const getFreshNumber = async () => {
      const fetchRetries = 5;
      for (let attempt = 1; attempt <= fetchRetries; attempt++) {
        if (stop()) throw new Error('Stopped');
        try {
          return await ctx.getNextNumber();
        } catch (err) {
          if (stop()) throw new Error('Stopped');
          const message = err instanceof Error ? err.message : String(err);
          if (attempt === fetchRetries) throw err;
          const delayMs = Math.min(10_000, attempt * 2_000);
          await log(`stripe: fetching next phone number failed (${attempt}/${fetchRetries}); retrying in ${delayMs / 1000}s`, { error: message });
          await sleep(delayMs);
        }
      }
      throw new Error('Stripe: unable to fetch another phone number');
    };
    for (let i = 0; i < maxAttempts; i++) {
      if (stop()) throw new Error('Stopped');
      stage = await readStage(view);
      if (stage !== 'phone_form') throw new Error(`Stripe: phone form unavailable for attempt ${i + 1} (stage: ${stage})`);

      const number = currentNumber;
      if (stop()) throw new Error('Stopped');
      const full = number.full.startsWith('+') ? number.full : `+${number.full.replace(/\D/g, '')}`;
      await log(`stripe: submitting fresh phone number (attempt ${i + 1}/${maxAttempts})`, { full, country: number.country, countryCode: number.countryCode });

      const submitPhone = async (attempt: number): Promise<'submitted' | 'rate_limited'> => {
        const current = await readStage(view);
        if (current !== 'phone_form') throw new Error(`Stripe: phone form unavailable for attempt ${attempt} (stage: ${current})`);
        const target = await fillStripePhoneModal(view, number, log, maybePause);
        await log(`stripe: phone submitted (attempt ${attempt}/${maxAttempts})`, { iso: target.iso, dial: target.dial, national: target.national });
        await sleep(2_000);
        if (stop()) throw new Error('Stopped');
        if (await hasTooManyAttempts(view)) return 'rate_limited';
        await waitForAnyStage(view, ['phone_code', 'personal', 'settings'], stop, 60_000).catch(() => undefined);
        await maybePause('after_phone_submit');
        await sleep(Math.max(0, waitMs('after_phone_submit_wait')));
        if (stop()) throw new Error('Stopped');
        if (await hasTooManyAttempts(view)) return 'rate_limited';
        return 'submitted';
      };

      const backToPhoneForm = async () => {
        // Stage detection can lag or misclassify Stripe's code screen. Look
        // for and click its stable analytics selector directly first.
        let back: { ok: boolean; reason?: string; text?: string; exact?: boolean } = { ok: false };
        const deadline = Date.now() + 10_000;
        while (!stop() && Date.now() < deadline) {
          back = await view.evaluate<{ ok: boolean; reason?: string; text?: string; exact?: boolean }>(CLICK_BACK_FROM_CODE);
          if (back.ok) break;
          await sleep(300);
        }
        if (back.ok) {
          await log('stripe: clicked Back after phone submission', { text: back.text || '', exactSelector: !!back.exact });
          await waitForAnyStage(view, ['phone_form'], stop, 30_000);
          return;
        }
        const current = await readStage(view);
        if (current === 'personal') {
          const add = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_ADD_CONTACT_PHONE);
          if (!add.ok) throw new Error(`Stripe: could not reopen phone modal (${add.reason || 'unknown'})`);
          await waitForAnyStage(view, ['phone_form'], stop, 30_000);
          return;
        }
        throw new Error(`Stripe: cannot return to phone form from ${current}`);
      };

      const outcome = await submitPhone(i + 1);
      if (outcome === 'rate_limited') {
        if (rateLimitRecovered) {
          await log('stripe: too many attempts repeated after modal reopen; restarting flow from beginning');
          throw new Error('Stripe: Too many attempts. Please try again later.');
        }
        rateLimitRecovered = true;
        await log('stripe: too many attempts detected after phone submission; closing and reopening modal for another number');
        await closeAndReopenPhoneModal(view, stop, maybePause, log);
        await maybePause('before_next_phone_round');
        currentNumber = await getFreshNumber();
        i--; // retry this attempt slot with the fresh number
        continue;
      }
      // Always use Back on the code screen after a number submission. For
      // attempts 2 and 4, close the phone modal only after Back returns to the
      // number form.
      await backToPhoneForm();
      if (i === 1 || i === 3) {
        const close = await view.evaluate<{ ok: boolean; reason?: string }>(CLOSE_PHONE_MODAL);
        if (!close.ok) throw new Error(`Stripe: could not close phone modal (${close.reason || 'unknown'})`);
        await waitForAnyStage(view, ['personal'], stop, 30_000);
        if (i === 1) {
          const reopen = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_ADD_CONTACT_PHONE);
          if (!reopen.ok) throw new Error(`Stripe: could not reopen phone modal (${reopen.reason || 'unknown'})`);
          await waitForAnyStage(view, ['phone_form'], stop, 30_000);
        }
      }

      if (i < maxAttempts - 1) {
        await maybePause('before_next_phone_round');
        currentNumber = await getFreshNumber();
      }
    }

    await log('stripe: flow complete');
    return 'Stripe flow completed';
  },
};

function fullPhone(value: string) {
  const trimmed = (value || '').trim();
  if (!trimmed) return '';
  return trimmed.startsWith('+') ? trimmed : `+${trimmed.replace(/\D/g, '')}`;
}
