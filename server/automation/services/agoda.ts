import type { AutomationService, ServiceView } from '../types';
import { waitForPage } from '../wait';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const pause = () => sleep(400);

const BASE_URL = 'https://www.agoda.com/account/signin.html?option=signup&ottoken=eyJhbGciOiJBMjU2S1ciLCJlbmMiOiJBMjU2Q0JDLUhTNTEyIn0.RY9sHkIgcnnv-H71DBDi5Gpz8V1Aw4E5cTnT6L_2sjUr9gbaSd-a5VGbkSmuamv4W24_0YHCBdgz6-N4m5EJ7e_y9QGAJNBN.Rti3Oa_5jV-lVGcKvoO-rQ.Axo6SCzOj_CxNyDjHxoiHOsTSA_fmTlHsMNL29GXYCTtXS0nqkpqnuE1rAkL_NFj.Ns43BIIzYpoDGeh1c3ldhwPv7LwSp5Z3YEDrBCeqwug&returnurl=%2F%3Fsite_id%3D1922890%26tag%3D56607b72-e9a1-472a-8654-4037959dedf1%26gad_source%3D1%26gad_campaignid%3D21045100972%26gbraid%3D0AAAAAD-GdVmX88Lq-zmggEFfcTlZC7-3p%26gclid%3DEAIaIQobChMIxYKz6Y7BmAMVEZ5lmAh1vkzfREAAYASAAEgLhxPD_BwE%26ds%3DeYifu4GgTtKSXzZK';
const PROFILE_URL = 'https://www.agoda.com/account/profile.html';

type Stage = 'email' | 'name' | 'otp' | 'profile' | 'unknown';

function isAgodaUrl(url: string) {
  return /agoda[.]com/i.test(url);
}

function isCanonicalAgodaStart(url: string) {
  try {
    const u = new URL(url);
    if (!/agoda[.]com$/i.test(u.hostname) && !/[.]agoda[.]com$/i.test(u.hostname)) return false;
    // Keep the exact configured signin/signup URL (ottoken + return params) as canonical.
    return u.pathname === '/account/signin.html' && u.searchParams.get('option') === 'signup' && !!u.searchParams.get('ottoken');
  } catch {
    return false;
  }
}

function isAgodaUlSignup(url: string) {
  return /agoda[.]com\/[a-z-]+\/ul\/login\/signup/i.test(url) || /agoda[.]com\/ul\/login/i.test(url);
}

const DOC_HELPERS = `
  const winOf = (el) => (el && el.ownerDocument && el.ownerDocument.defaultView) || window;
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect?.();
    const style = winOf(el).getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.05));
  };
  const allDocs = () => {
    const docs = [];
    const seen = new Set();
    const visit = (doc, depth = 0) => {
      if (!doc || seen.has(doc) || depth > 5) return;
      seen.add(doc);
      for (const frame of Array.from(doc.querySelectorAll('iframe'))) {
        try {
          if (visible(frame) && frame.contentDocument) visit(frame.contentDocument, depth + 1);
        } catch {}
      }
      // Search inner app/modal frames before the outer Agoda shell.
      docs.push(doc);
    };
    visit(document);
    return docs;
  };
  const labelTextFor = (el) => {
    if (!el || !el.id || !el.ownerDocument) return '';
    const lbl = el.ownerDocument.querySelector('label[for="' + CSS.escape(el.id) + '"]');
    return lbl ? (lbl.textContent || '') : '';
  };
  const queryAllDocs = (selector) => {
    const out = [];
    for (const doc of allDocs()) out.push(...Array.from(doc.querySelectorAll(selector)));
    return out;
  };
  const allBodyText = () => allDocs().map((d) => (d.body && d.body.innerText) || '').join('\\n').toLowerCase();
  const allUrls = () => allDocs().map((d) => (d.location && d.location.href) || '').filter(Boolean);
  const setNativeValue = (el, value) => {
    const w = winOf(el);
    const proto = el.tagName === 'SELECT'
      ? w.HTMLSelectElement?.prototype
      : el.tagName === 'TEXTAREA' ? w.HTMLTextAreaElement?.prototype : w.HTMLInputElement?.prototype;
    const setter = (proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set)
      || Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value')?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
  };
`;

const DETECT_STAGE_BODY = `
  ${DOC_HELPERS}
  const urls = allUrls();
  const url = urls[0] || '';
  if (!/agoda[.]com/i.test(url)) return 'offsite';
  const text = allBodyText();
  const has = (re) => re.test(text);
  const inputs = queryAllDocs('input').filter(visible);
  const meta = (i) => ((i.getAttribute('type')||'') + ' ' + (i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('data-selenium')||'') + ' ' + (i.getAttribute('data-cy')||'') + ' ' + (i.getAttribute('autocomplete')||'') + ' ' + labelTextFor(i)).toLowerCase();
  const hasEmail = inputs.some((i) => i.type === 'email' || /email|username/.test(meta(i)));
  const hasFirst = inputs.some((i) => /first|given/.test(meta(i)));
  const hasLast = inputs.some((i) => /last|family|surname/.test(meta(i)));
  const otpInputs = inputs.filter((i) => {
    const t = meta(i) + ' ' + (i.getAttribute('inputmode')||'').toLowerCase();
    return /otp|code|verification|one-time|digit|pin/.test(t) || i.autocomplete === 'one-time-code' || (i.maxLength === 1 && inputs.filter(x => x.maxLength === 1).length >= 4);
  });
  const hasOtpSingle = inputs.some((i) => {
    const t = meta(i);
    return (i.maxLength === 6 || /otp|verification code|one-time/.test(t)) && i.type !== 'email' && i.type !== 'password';
  });
  const onProfile = urls.some((u) => u.indexOf('/account/profile.html') !== -1);
  const onSignin = urls.some((u) => u.indexOf('/account/signin') !== -1 || u.indexOf('/account/signup') !== -1 || u.indexOf('/ul/login') !== -1);
  const hasLinkPhone = queryAllDocs('[data-cy="link-button-phone"], [data-element-name="link-phone-number-button"], button, a, [role="button"]').some((el) =>
    visible(el) && ((el.getAttribute('data-cy')||'') === 'link-button-phone' || (/link/i.test((el.textContent||'').trim()) && /phone|mobile/.test((el.closest('div,li,section,form')?.textContent||'').toLowerCase()))));
  const hasContinue = queryAllDocs('button,[role="button"],input[type="submit"]').some((el) =>
    visible(el) && /continue|next|sign up|sign in|log in|create account|submit/i.test((el.textContent||el.value||'') + ' ' + (el.getAttribute('aria-label')||'')));
  const textInput = inputs.find((i) => ['text','email','tel',''].includes((i.type||'').toLowerCase()) && !/password|search|first|last|code|otp|phone|mobile|name/.test(meta(i)));

  if (hasLinkPhone || (onProfile && has('profile'))) return 'profile';
  // Agoda's Universal Login OTP screen may render only digit boxes, with no
  // matching text in the visible body. The input signature is enough to identify it.
  if (otpInputs.length >= 4 || hasOtpSingle) return 'otp';
  if (hasFirst && hasLast) return 'name';
  if (hasEmail && (hasContinue || has('continue') || has('sign up') || has('email') || onSignin)) return 'email';
  if (onSignin && textInput && hasContinue && !hasFirst && !hasLast && otpInputs.length < 4) return 'email';
  if (onProfile) return 'profile';
  return 'unknown';
`;

async function waitForAgodaReady(
  view: ServiceView,
  stage: Stage | 'any',
  stop: () => boolean,
  timeoutMs = 90_000,
  proxyEnabled = false,
) {
  const label = stage === 'any' ? 'Agoda page' : `Agoda ${stage} page`;
  await waitForPage(view, stop, {
    label,
    timeoutMs,
    settleMs: proxyEnabled ? 1500 : 500,
    readyFn: `(wanted) => {
      const detect = () => { ${DETECT_STAGE_BODY} };
      const current = detect();
      if (current === 'offsite') return false;
      if (wanted === 'any') {
        if (current !== 'unknown') return true;
        ${DOC_HELPERS}
        // Wait for the Universal Login iframe or profile page to mount an interactive control.
        return queryAllDocs('input').some((i) => visible(i) && !['hidden','search'].includes((i.type||'').toLowerCase()));
      }
      if (wanted === 'profile') return current === 'profile';
      if (wanted === 'email') {
        if (current === 'email') return true;
        ${DOC_HELPERS}
        const onSignin = allUrls().some((u) => u.indexOf('/account/signin') !== -1 || u.indexOf('/account/signup') !== -1 || u.indexOf('/ul/login') !== -1);
        const hasAnyInput = queryAllDocs('input').some((i) => visible(i) && !['hidden','password','checkbox','radio','submit','button','search'].includes((i.type||'').toLowerCase()));
        return onSignin && hasAnyInput;
      }
      return current === wanted;
    }`,
    arg: stage,
  });
}

const READ_STAGE = `() => {
  ${DETECT_STAGE_BODY}
}`;

async function readStage(view: ServiceView): Promise<Stage> {
  try {
    const s = await view.evaluate<string>(READ_STAGE);
    if (s === 'email' || s === 'name' || s === 'otp' || s === 'profile') return s;
  } catch { /* ignore */ }
  return 'unknown';
}

const FILL_EMAIL = `(email) => {
  ${DOC_HELPERS}
  const inputs = queryAllDocs('input').filter(visible);
  const meta = (i) => ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('data-selenium')||'') + ' ' + (i.getAttribute('data-cy')||'')).toLowerCase();
  const input = inputs.find((i) => i.type === 'email')
    || inputs.find((i) => /email|username/.test(meta(i)))
    || inputs.find((i) => ['text',''].includes((i.type||'').toLowerCase()) && !/first|last|name|phone|code|otp|password|search/.test(meta(i)));
  if (!input) return { ok: false, reason: 'email-input-not-found', inputs: inputs.map((i)=>({type:i.type,name:i.name||'',id:i.id||'',ph:i.placeholder||'',aria:i.getAttribute('aria-label')||''})).slice(0,8) };
  const w = winOf(input);
  input.focus();
  input.click?.();
  setNativeValue(input, '');
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  setNativeValue(input, email);
  input.dispatchEvent(new w.Event('input', { bubbles: true }));
  input.dispatchEvent(new w.Event('change', { bubbles: true }));
  input.dispatchEvent(new w.KeyboardEvent('keyup', { bubbles: true, key: 'm' }));
  input.blur?.();
  return { ok: true, meta: { type: input.type, name: input.name||'', id: input.id||'' } };
}`;

const CLICK_CONTINUE = `() => {
  ${DOC_HELPERS}
  const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  const isNavButton = (el) => {
    if (el.closest('header, nav, footer')) return true;
    const elemName = (el.getAttribute('data-element-name') || '').toLowerCase();
    return elemName === 'sign-in-button' || elemName === 'sign-up-button' || elemName.startsWith('header-');
  };
  const labels = ['continue', 'next', 'submit', 'verify', 'sign up', 'signup', 'create account'];
  const els = queryAllDocs('button, [role="button"], input[type="submit"]').filter((el) => visible(el) && !isNavButton(el));
  const labelOf = (el) => ((el.textContent||el.value||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-selenium')||'')).trim().toLowerCase();
  let btn = null;
  for (const label of labels) {
    btn = els.find((el) => enabled(el) && labelOf(el) === label)
      || els.find((el) => enabled(el) && labelOf(el).includes(label));
    if (btn) break;
  }
  if (!btn) {
    btn = els.find((el) => enabled(el) && /submit|continue|signup/i.test((el.className||'') + ' ' + (el.getAttribute('data-element-name')||'')));
  }
  if (!btn) {
    for (const label of labels) {
      btn = els.find((el) => labelOf(el).includes(label));
      if (btn) break;
    }
  }
  if (!btn) return { ok: false, reason: 'continue-not-found' };
  if (!enabled(btn)) return { ok: false, reason: 'continue-disabled', text: ((btn.textContent||'').trim().slice(0, 40)) };
  btn.click();
  return { ok: true, text: ((btn.textContent||'').trim().slice(0, 40)) };
}`;

const FILL_NAME = `async (arg) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  ${DOC_HELPERS}
  const setVal = async (input, value) => {
    const w = winOf(input);
    input.scrollIntoView?.({ block: 'center' });
    input.focus();
    input.click?.();
    input.dispatchEvent(new w.FocusEvent('focusin', { bubbles: true }));
    input.dispatchEvent(new w.FocusEvent('focus', { bubbles: false }));
    await sleep(150);
    setNativeValue(input, '');
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    await sleep(80);
    setNativeValue(input, String(value));
    input.dispatchEvent(new w.InputEvent('input', { bubbles: true, data: String(value), inputType: 'insertText' }));
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    input.dispatchEvent(new w.KeyboardEvent('keydown', { bubbles: true, key: String(value).slice(-1) || 'a' }));
    input.dispatchEvent(new w.KeyboardEvent('keyup', { bubbles: true, key: String(value).slice(-1) || 'a' }));
    input.dispatchEvent(new w.Event('blur', { bubbles: true }));
    input.dispatchEvent(new w.FocusEvent('focusout', { bubbles: true }));
    await sleep(150);
  };
  const inputs = queryAllDocs('input').filter(visible).filter((i) => {
    const t = ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('type')||'') + ' ' + labelTextFor(i)).toLowerCase();
    return ['text','search',''].includes((i.type||'').toLowerCase()) && !/email|phone|mobile|password|code|otp|search/.test(t);
  });
  const find = (kind) => inputs.find((i) => {
    const t = ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('autocomplete')||'') + ' ' + labelTextFor(i)).toLowerCase();
    return kind === 'first' ? /first|given/.test(t) : /last|family|surname/.test(t);
  });
  let first = find('first');
  let last = find('last');
  if ((!first || !last) && inputs.length >= 2) {
    if (!first) first = inputs[0];
    if (!last) last = inputs.find((i) => i !== first) || inputs[1];
  }
  if (!first || !last) return { ok: false, reason: 'name-inputs-not-found', count: inputs.length };
  await setVal(first, arg.firstName);
  await sleep(250);
  await setVal(last, arg.lastName);
  await sleep(250);
  last.dispatchEvent(new (winOf(last)).Event('blur', { bubbles: true }));
  return { ok: true };
}`;

const FILL_OTP = `(code) => {
  ${DOC_HELPERS}
  const setVal = (input, value) => {
    const w = winOf(input);
    input.focus();
    setNativeValue(input, '');
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    setNativeValue(input, value);
    input.dispatchEvent(new w.Event('input', { bubbles: true }));
    input.dispatchEvent(new w.Event('change', { bubbles: true }));
    input.dispatchEvent(new w.KeyboardEvent('keyup', { bubbles: true, key: value.slice(-1) || '0' }));
  };
  const inputs = queryAllDocs('input').filter(visible);
  const digitInputs = inputs.filter((i) => {
    const cy = i.getAttribute('data-cy') || '';
    const nm = i.getAttribute('name') || '';
    if (/otp-cell|otp-box/i.test(cy) || /^otp-/i.test(nm)) return true;
    return (i.maxLength === 1 && /[0-9]|digit|otp|code/i.test((i.getAttribute('inputmode')||'') + ' ' + nm + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.getAttribute('autocomplete')||'') + ' ' + cy))
      || (i.maxLength === 1 && inputs.filter((x) => x.maxLength === 1).length >= 6);
  });
  const six = digitInputs.slice(0, 6);
  if (six.length >= 6) {
    const chars = String(code).replace(/\\D/g, '').slice(0, 6).split('');
    if (chars.length < 6) return { ok: false, reason: 'otp-code-invalid' };
    chars.forEach((ch, idx) => setVal(six[idx], ch));
    six[5].blur?.();
    return { ok: true, mode: 'multi' };
  }
  const single = inputs.find((i) => {
    const t = ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('autocomplete')||'') + ' ' + (i.getAttribute('data-cy')||'')).toLowerCase();
    return /otp|verification|code|one-time/.test(t) || i.autocomplete === 'one-time-code';
  }) || inputs.find((i) => i.maxLength === 6 && i.type !== 'email' && i.type !== 'password');
  if (!single) return { ok: false, reason: 'otp-input-not-found' };
  setVal(single, String(code).replace(/\\D/g, '').slice(0, 6));
  single.blur?.();
  return { ok: true, mode: 'single' };
}`;

const CLICK_LINK_PHONE = `() => {
  ${DOC_HELPERS}
  const direct = queryAllDocs('[data-cy="link-button-phone"], [data-element-name="link-phone-number-button"]').find(visible);
  if (direct) { direct.click(); return { ok: true, text: ((direct.textContent||'').trim().slice(0,40)) }; }
  const els = queryAllDocs('button, a, [role="button"]').filter(visible);
  const btn = els.find((el) => {
    const t = ((el.textContent||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-element-name')||'')).trim().toLowerCase();
    return t.includes('link') && (t.includes('phone') || t.includes('mobile') || (el.getAttribute('data-cy')||'').includes('link-button-phone'));
  }) || els.find((el) => ((el.getAttribute('data-element-name')||'').toLowerCase().includes('link-phone')));
  if (!btn) return { ok: false, reason: 'link-phone-not-found' };
  btn.click();
  return { ok: true, text: ((btn.textContent||'').trim().slice(0,40)) };
}`;

const HAS_PHONE_MODAL = `() => {
  ${DOC_HELPERS}
  const iframe = Array.from(document.querySelectorAll('iframe')).find((f) => visible(f) && /phoneassociation|phone-association|mfa/i.test((f.getAttribute('src')||'') + ' ' + (f.getAttribute('title')||'') + ' ' + (f.getAttribute('data-cy')||'')));
  if (iframe) return { ok: true, kind: 'iframe' };
  const modal = Array.from(document.querySelectorAll('[role="dialog"], [data-cy*="phone"], [class*="modal"]')).find((el) => visible(el) && /phone|mobile|country/i.test((el.textContent||'').toLowerCase()));
  return { ok: !!modal, kind: modal ? 'dialog' : null };
}`;

const OPEN_PHONE_COUNTRY_LIST = `() => {
  ${DOC_HELPERS}
  for (const doc of allDocs()) {
    const native = Array.from(doc.querySelectorAll('select')).find((el) => visible(el) && /country|phone|dial|calling|code/i.test((el.name||'') + ' ' + (el.id||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.closest('label')?.textContent||'')));
    if (native) { native.focus(); native.click(); return { ok: true, kind: 'select' }; }
    const listButton = Array.from(doc.querySelectorAll('button[aria-haspopup="listbox"]')).find((el) => {
      const labelIds = (el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean);
      const label = labelIds.map((id) => doc.getElementById(id)?.textContent || '').join(' ');
      return visible(el) && /country|calling code|dial code/i.test(label);
    });
    if (listButton) { listButton.click(); return { ok: true, kind: 'labelled-country-list' }; }
    const candidates = Array.from(doc.querySelectorAll('[role="combobox"], [aria-haspopup="listbox"], button, [role="button"], input, [data-cy*="country" i], [data-testid*="country" i], [class*="country" i], [aria-label*="country" i]'))
      .filter(visible)
      .filter((el) => {
        const labelIds = (el.getAttribute('aria-labelledby')||'').split(/\\s+/).filter(Boolean);
        const label = labelIds.map((id) => doc.getElementById(id)?.textContent || '').join(' ');
        return /country|calling code|dial code|phone code/i.test(((el.getAttribute('name')||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + label + ' ' + (el.getAttribute('placeholder')||'') + ' ' + (el.getAttribute('data-cy')||'') + ' ' + (el.getAttribute('data-testid')||'') + ' ' + (el.className||'') + ' ' + (el.textContent||'')).toLowerCase());
      });
    const trigger = candidates[0];
    if (trigger) { trigger.focus?.(); trigger.click(); return { ok: true, kind: 'list' }; }

    // Agoda's phone-association frame can render the country picker as an
    // unlabeled flag/calling-code block immediately beside the phone input.
    const phone = Array.from(doc.querySelectorAll('input')).find((el) => visible(el) && (el.type === 'tel' || /phone|mobile|number|tel/i.test((el.name||'') + ' ' + (el.id||'') + ' ' + (el.getAttribute('placeholder')||''))))
      || Array.from(doc.querySelectorAll('input')).find(visible);
    let child = phone;
    for (let depth = 0; child && depth < 4; depth++, child = child.parentElement) {
      const siblings = [child.previousElementSibling, child.nextElementSibling].filter(Boolean);
      for (const sibling of siblings) {
        if (!visible(sibling)) continue;
        const clickable = sibling.matches('button,[role="button"],[role="combobox"],[aria-haspopup],[tabindex]')
          ? sibling
          : sibling.querySelector('button,[role="button"],[role="combobox"],[aria-haspopup],[tabindex]');
        const block = clickable || (sibling.querySelector('svg,[role="img"],img') ? sibling : null);
        if (block && visible(block)) { block.click(); return { ok: true, kind: 'phone-country-block' }; }
      }
    }
  }
  return { ok: false, reason: 'country-list-trigger-not-found' };
}`;

const SELECT_PHONE_COUNTRY = `async (arg) => {
  ${DOC_HELPERS}
  const norm = (v) => (v || '').toString().trim().toLowerCase().replace(/[^a-z0-9+]/g, '');
  const country = norm(arg.countryName || '');
  const code = norm(arg.countryCode || '');
  const dial = String(arg.dialCode || '').replace(/\\D/g, '');
  for (const doc of allDocs()) {
    const search = Array.from(doc.querySelectorAll('[data-cy="country-search-input"]')).find(visible);
    if (search && country) {
      const w = winOf(search);
      search.focus();
      setNativeValue(search, arg.countryName);
      search.dispatchEvent(new w.Event('input', { bubbles: true }));
      search.dispatchEvent(new w.Event('change', { bubbles: true }));
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const selects = Array.from(doc.querySelectorAll('select')).filter(visible);
    for (const sel of selects) {
      const meta = norm((sel.name||'') + ' ' + (sel.id||'') + ' ' + (sel.getAttribute('aria-label')||'') + ' ' + (sel.closest('label')?.textContent||''));
      if (meta && !/country|phone|dial|code/.test(meta)) continue;
      const option = Array.from(sel.options || []).find((o) => {
        const t = norm(o.textContent); const v = norm(o.value);
        return (country && (t.includes(country) || v === country)) || (code && (t.includes(code) || v === code)) || (dial && (t.includes('+' + dial) || v === dial || v === '+' + dial));
      });
      if (option) {
        const w = winOf(sel); setNativeValue(sel, option.value);
        sel.dispatchEvent(new w.Event('input', { bubbles: true }));
        sel.dispatchEvent(new w.Event('change', { bubbles: true }));
        return { ok: true, country: (option.textContent||'').trim() };
      }
    }
    const options = Array.from(doc.querySelectorAll('[data-cy="country-list-item"], [role="option"], [role="listbox"] li, li, button, [data-country], [data-country-code], [data-testid*="country" i], [data-cy*="country" i], [class*="option" i]'))
      .filter(visible)
      .map((el) => ({ el, text: ((el.textContent||el.getAttribute('aria-label')||'')+'').trim().replace(/\\s+/g, ' ') }))
      .filter((o) => o.text && o.text.length < 120);
    const match = options.find(({text}) => {
      const t = norm(text);
      return !!((country && t.includes(country)) || (code && t.includes(code)) || (dial && (t.includes('+' + dial) || t.includes('(' + dial + ')'))));
    });
    if (match) {
      const w = winOf(match.el);
      match.el.dispatchEvent(new w.MouseEvent('mousedown', { bubbles: true }));
      match.el.click();
      return { ok: true, country: match.text.slice(0, 80) };
    }
  }
  return { ok: false, reason: 'country-option-not-found' };
}`;

const FILL_PHONE_MODAL = `(arg) => {
  ${DOC_HELPERS}
  const docs = allDocs();
  let phoneSet = false;
  for (const doc of docs) {
    const inputs = Array.from(doc.querySelectorAll('input')).filter(visible);
    const phone = inputs.find((i) => {
      const t = ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('type')||'')).toLowerCase();
      return /phone|mobile|number|tel/.test(t) && !/country|code|otp/.test(t);
    }) || inputs.find((i) => i.type === 'tel') || inputs.find((i) => /tel|phone/i.test(i.getAttribute('inputmode')||''));
    if (!phone) continue;
    const w = winOf(phone);
    phone.focus();
    setNativeValue(phone, '');
    phone.dispatchEvent(new w.Event('input', { bubbles: true }));
    setNativeValue(phone, String(arg.nationalNumber || ''));
    phone.dispatchEvent(new w.Event('input', { bubbles: true }));
    phone.dispatchEvent(new w.Event('change', { bubbles: true }));
    phone.blur();
    phoneSet = true;
    break;
  }

  return { ok: phoneSet, phoneSet };
}`;

const SUBMIT_PHONE_MODAL = `() => {
  ${DOC_HELPERS}
  for (const doc of allDocs()) {
    const phone = doc.querySelector('[data-cy="phone"], input[name="phone"], input[type="tel"]');
    const form = phone?.closest('form');
    const scope = form || doc;
    const buttons = Array.from(scope.querySelectorAll('button, [role="button"], input[type="submit"], [data-cy*="submit" i], [data-cy*="continue" i], [data-cy*="verify" i]')).filter(visible);
    const labelOf = (el) => ((el.textContent||el.value||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-element-name')||'') + ' ' + (el.getAttribute('data-cy')||'')).trim().toLowerCase();
    const btn = buttons.find((el) => {
      if (el.getAttribute('aria-haspopup') === 'listbox') return false;
      const t = labelOf(el);
      return /continue|next|submit|save|confirm|send|verify|add|link|done/.test(t) && !/cancel|close|back/.test(t);
    });
    if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
      btn.click();
      return { ok: true, via: 'button', text: labelOf(btn).slice(0, 80) };
    }
    if (form && typeof form.requestSubmit === 'function') {
      form.requestSubmit();
      return { ok: true, via: 'form.requestSubmit' };
    }
    if (phone) {
      phone.focus();
      phone.dispatchEvent(new (winOf(phone)).KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      phone.dispatchEvent(new (winOf(phone)).KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
      return { ok: true, via: 'phone-enter' };
    }
  }
  return { ok: false, reason: 'submit-not-found' };
}`;

const CLOSE_PHONE_MODAL = `() => {
  ${DOC_HELPERS}
  // Try close buttons in top doc first (modal chrome usually outside iframe)
  const buttons = queryAllDocs('button, [role="button"], a').filter(visible);
  const close = buttons.find((el) => {
    const t = ((el.textContent||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-element-name')||'')).trim().toLowerCase();
    return t === 'close' || t === 'x' || /close|dismiss/.test(t) || (el.getAttribute('aria-label')||'').toLowerCase().includes('close');
  });
  if (close) { close.click(); return { ok: true, via: 'button' }; }
  // Escape fallback
  document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
  document.dispatchEvent(new KeyboardEvent('keyup', { key: 'Escape', bubbles: true }));
  return { ok: true, via: 'escape' };
}`;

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

async function waitForSpecificStage(view: ServiceView, wanted: Stage, stop: () => boolean, timeoutMs = 180_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stop()) throw new Error('Stopped');
    const stage = await readStage(view);
    if (stage === wanted) return stage;
    await sleep(500);
  }
  const finalStage = await readStage(view);
  throw new Error(`Agoda: timed out waiting for ${wanted} form (current stage: ${finalStage}, url: ${view.url()})`);
}

async function ensureProfile(view: ServiceView, stop: () => boolean, proxyEnabled: boolean, log: (m: string, data?: unknown) => Promise<void>) {
  const isProfileUrl = () => /agoda\.com\/account\/profile\.html/i.test(view.url());

  const waitForProfileUrl = async (timeoutMs: number) => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      if (stop()) throw new Error('Stopped');
      if (isProfileUrl()) {
        // Give the page a moment to render profile controls, but URL match is the primary success signal.
        await waitForAgodaReady(view, 'profile', stop, 15_000, proxyEnabled).catch(() => undefined);
        if (isProfileUrl()) return;
      }
      await sleep(500);
    }
    throw new Error(`Agoda: profile URL not ready (${view.url()})`);
  };

  if (isProfileUrl()) {
    await waitForAgodaReady(view, 'profile', stop, 30_000, proxyEnabled).catch(() => undefined);
    if (isProfileUrl()) return;
  }

  for (let attempt = 1; attempt <= 2; attempt++) {
    if (stop()) throw new Error('Stopped');
    await log(`opening profile page (${attempt}/2): ${PROFILE_URL}`, { from: view.url() });
    await view.goto(PROFILE_URL).catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      // Navigation errors can be transient during SPA redirects; we'll re-check URL below.
      return msg;
    });
    try {
      await waitForProfileUrl(90_000);
      return;
    } catch (err) {
      if (stop()) throw err;
      const msg = err instanceof Error ? err.message : String(err);
      await log(`Agoda: profile navigation attempt ${attempt} did not settle`, { error: msg, url: view.url() });
      if (attempt === 2) throw err;
      await sleep(1500);
    }
  }
}

async function submitPhoneModal(args: {
  view: ServiceView;
  stop: () => boolean;
  log: (msg: string, data?: unknown) => Promise<void>;
  number: { country?: string; countryCode?: string; dialCode?: string; national?: string; nationalFormat?: string; phone: string };
  label: string;
  waitMs: (key: string) => number;
  stepPause: (ms?: number) => Promise<void>;
}) {
  const { view, stop, log, number, label, waitMs, stepPause } = args;
  const modalLoadMs = waitMs('phone_modal_load');
  await log(`${label}: waiting ${Math.round(modalLoadMs / 1000)}s for phone modal to load`);
  await stepPause(modalLoadMs);
  if (stop()) throw new Error('Stopped');

  const modal = await view.evaluate<{ ok: boolean; kind: string | null }>(HAS_PHONE_MODAL).catch(() => ({ ok: false, kind: null }));
  if (!modal.ok) {
    // Try clicking link again once
    await log(`${label}: phone modal not detected, clicking Link phone number again`);
    const clicked = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_LINK_PHONE).catch(() => ({ ok: false, reason: 'eval-failed' }));
    if (!clicked.ok) throw new Error(`Agoda: could not open phone modal (${clicked.reason || 'unknown'})`);
    await stepPause(modalLoadMs);
  }

  const dialCode = (number.dialCode || '').replace(/\D/g, '') || (number.phone.match(/^\+?(\d{1,3})/)?.[1] ?? '');
  const national = (number.nationalFormat || number.national || '').trim() || number.phone.replace(/^\+?\d{1,3}/, '').trim();
  await log(`${label}: filling phone modal`, { country: number.country, countryCode: number.countryCode, dialCode, nationalFormat: national });
  const opened = await view.evaluate<{ ok: boolean; kind?: string; reason?: string }>(OPEN_PHONE_COUNTRY_LIST).catch(() => ({ ok: false, reason: 'eval-failed' } as { ok: boolean; kind?: string; reason?: string }));
  if (!opened.ok) throw new Error(`Agoda: could not open country list (${opened.reason || 'unknown'})`);
  await stepPause(waitMs('country_list_open'));
  const selected = await view.evaluate<{ ok: boolean; country?: string; reason?: string }>(SELECT_PHONE_COUNTRY, {
    countryName: number.country || '',
    countryCode: number.countryCode || '',
    dialCode,
  }).catch(() => ({ ok: false, reason: 'eval-failed' } as { ok: boolean; country?: string; reason?: string }));
  if (!selected.ok) throw new Error(`Agoda: could not select phone country (${selected.reason || 'unknown'})`);
  await log(`${label}: selected phone country`, { country: selected.country, picker: opened.kind });
  await stepPause(waitMs('after_country_select'));
  const filled = await view.evaluate<{ ok: boolean; phoneSet: boolean }>(FILL_PHONE_MODAL, { nationalNumber: national })
    .catch(() => ({ ok: false, phoneSet: false }));
  if (!filled.phoneSet) throw new Error('Agoda: phone number input not found in modal');
  await log(`${label}: modal filled`, filled);

  await stepPause(waitMs('before_phone_submit'));
  const submitted = await view.evaluate<{ ok: boolean; reason?: string; text?: string; via?: string }>(SUBMIT_PHONE_MODAL).catch(() => ({ ok: false, reason: 'eval-failed' }));
  if (!submitted.ok) throw new Error(`Agoda: phone modal submit not found (${submitted.reason || 'unknown'})`);
  await log(`${label}: submitted phone modal`, submitted);

  await stepPause(waitMs('after_phone_submit'));
  await view.evaluate(CLOSE_PHONE_MODAL).catch(() => null);
  await stepPause(waitMs('after_modal_close'));
}

export const agodaService: AutomationService = {
  key: 'agoda',
  name: 'Agoda',
  startUrl: BASE_URL,
  usesTempMail: true,
  resetBrowserPerRound: true,

  async waitForStart(view, stop, timeoutMs = 90_000, proxyEnabled = false) {
    await waitForAgodaReady(view, 'any', stop, timeoutMs, proxyEnabled);
    const url = view.url();
    if (isAgodaUlSignup(url) && !isCanonicalAgodaStart(url)) {
      let stage = await readStage(view);
      if (stage === 'unknown') {
        await waitForAgodaReady(view, 'email', stop, Math.min(15_000, timeoutMs), proxyEnabled).catch(() => undefined);
        stage = await readStage(view);
      }
      // Only restore canonical base URL when no usable signup form is detected.
      if (stage === 'unknown') {
        await view.goto(BASE_URL);
        await waitForAgodaReady(view, 'email', stop, timeoutMs, proxyEnabled);
      }
    }
  },

  async run(ctx) {
    const { view, log, stop, email, firstName, lastName, number, getNumber, getCode, proxyEnabled, stepPause, waitMs } = ctx;
    const pageSettleMs = waitMs('page_settle');

    // Form 1: email
    await waitForAgodaReady(view, 'any', stop, 90_000, proxyEnabled);
    if (stop()) throw new Error('Stopped');
    const currentUrl = view.url();
    if (isAgodaUlSignup(currentUrl) && !isCanonicalAgodaStart(currentUrl)) {
      let stageNow = await readStage(view);
      if (stageNow === 'unknown') {
        await waitForAgodaReady(view, 'email', stop, 15_000, proxyEnabled).catch(() => undefined);
        stageNow = await readStage(view);
      }
      if (stageNow === 'unknown') {
        await log('Agoda: redirected to UL signup URL without detected form, restoring configured base URL', { url: currentUrl, stage: stageNow });
        await view.goto(BASE_URL);
        await waitForAgodaReady(view, 'email', stop, 90_000, proxyEnabled);
      } else {
        await log('Agoda: UL signup URL detected but form stage is ready; continuing', { url: currentUrl, stage: stageNow });
      }
    }
    let stage = await readStage(view);
    if (stage === 'unknown') {
      await waitForAgodaReady(view, 'email', stop, 30_000, proxyEnabled).catch(() => undefined);
      stage = await readStage(view);
    }
    let debug: unknown = null;
    if (stage === 'unknown') {
      debug = await view.evaluate(`() => {
        ${DOC_HELPERS}
        const inputs = queryAllDocs('input').filter(visible).map((i)=>({t:i.type,n:i.name||'',id:i.id||'',ph:i.placeholder||'',aria:i.getAttribute('aria-label')||'',ds:i.getAttribute('data-selenium')||'',dc:i.getAttribute('data-cy')||'',ac:i.autocomplete||'',ml:i.maxLength})).slice(0,12);
        const buttons = queryAllDocs('button,[role=button],input[type=submit]').filter(visible).map(b=>((b.textContent||b.value||'')+'|'+(b.getAttribute('data-selenium')||'')+'|'+(b.getAttribute('data-element-name')||'')).trim().slice(0,60)).slice(0,12);
        return { urls: allUrls(), title: document.title, inputs, buttons, body: allBodyText().slice(0,200) };
      }`).catch(() => null);
    }
    await log(`agoda stage: ${stage}`, { url: view.url(), debug });

    if (stage === 'profile') {
      // Already logged in/profile visible; proceed to phone linking.
    } else {
      if (stage !== 'email') {
        const url = view.url();
        if (/agoda[.]com/i.test(url) && (url.includes('/account/signin') || url.includes('/account/signup') || url.includes('/ul/login'))) {
          await log(`Agoda: stage unknown on signin URL, attempting email flow anyway`, { url });
          stage = 'email';
        } else {
          // try to navigate to base URL if we landed somewhere odd
          await view.goto(BASE_URL);
          await waitForAgodaReady(view, 'email', stop, 90_000, proxyEnabled);
          stage = await readStage(view);
        }
      }
      if (stage !== 'email') throw new Error(`Agoda: expected email form, got ${stage} (${view.url()})`);

      await log('filling Agoda signup email');
      const filledEmail = await view.evaluate<{ ok: boolean; reason?: string }>(FILL_EMAIL, email);
      if (!filledEmail.ok) throw new Error(`Agoda: ${filledEmail.reason || 'email input not found'}`);
      await stepPause(pageSettleMs);
      if (stop()) throw new Error('Stopped');
      const clicked = await view.evaluate<{ ok: boolean; reason?: string; text?: string }>(CLICK_CONTINUE);
      if (!clicked.ok) throw new Error(`Agoda: ${clicked.reason || 'continue not found'}`);
      await log('submitted email form', { button: clicked.text || null });
      await pause();

      // Form 2: name
      const afterEmail = await waitForStageChange(view, ['email'], stop, 45_000);
      stage = afterEmail === 'unknown' ? await readStage(view) : afterEmail;
      if (stage === 'email') {
        // Some pages need extra time / second continue click; wait a bit then re-read.
        await waitForAgodaReady(view, 'any', stop, 45_000, proxyEnabled);
        stage = await readStage(view);
      }
      if (stage === 'name') {
        await stepPause(waitMs('before_name_fill'));
        await log(`filling Agoda name: ${firstName} ${lastName}`);
        const filledName = await view.evaluate<{ ok: boolean; reason?: string }>(FILL_NAME, { firstName, lastName });
        if (!filledName.ok) throw new Error(`Agoda: ${filledName.reason || 'name inputs not found'}`);
        await stepPause(waitMs('after_name_fill'));
        await stepPause(waitMs('name_submit_settle'));
        if (stop()) throw new Error('Stopped');
        const cont = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_CONTINUE);
        if (!cont.ok) throw new Error(`Agoda: ${cont.reason || 'continue not found on name form'}`);
        await log('submitted name form');
        await pause();
        // After the name submit, Agoda can keep its URL unchanged while the
        // OTP form hydrates. Poll the form stage directly instead of waiting
        // for a generic page-ready condition that can time out on this SPA.
        stage = await waitForSpecificStage(view, 'otp', stop, 180_000);
      }

      if (stage !== 'otp') stage = await waitForSpecificStage(view, 'otp', stop, 180_000);
      if (stage !== 'otp') throw new Error(`Agoda: expected OTP form after signup, got ${stage}`);

      // Form 3: OTP
      await log('waiting for Agoda OTP from temp mail');
      const code = await getCode();
      if (stop()) throw new Error('Stopped');
      const clean = String(code).replace(/\D/g, '').slice(0, 6);
      if (clean.length < 6) throw new Error(`Agoda: invalid OTP received (${code})`);

      // While waiting for the email code the SPA can re-render or redirect (more common with proxy/browser env).
      // Do not navigate/reset here; try to submit OTP on the current page.
      let otpStage = await readStage(view);
      if (otpStage !== 'otp' && otpStage !== 'profile') {
        await waitForAgodaReady(view, 'any', stop, 15_000, proxyEnabled).catch(() => undefined);
        otpStage = await readStage(view);
      }
      if (otpStage !== 'otp' && otpStage !== 'profile') {
        await log(`Agoda: stage after OTP fetch is ${otpStage}; waiting for OTP form`, { url: view.url() });
        const deadline = Date.now() + 30_000;
        while (Date.now() < deadline && otpStage !== 'otp' && otpStage !== 'profile') {
          if (stop()) throw new Error('Stopped');
          // Some env/proxy renders confuse stage detection; probe OTP inputs directly only when stage is unknown.
          if (otpStage === 'unknown' && isAgodaUrl(view.url())) {
            const probe = await view.evaluate<{ ok: boolean; reason?: string; mode?: string }>(FILL_OTP, clean).catch(() => ({ ok: false, reason: 'eval-failed' } as { ok: boolean; reason?: string; mode?: string }));
            if (probe.ok) {
              await log(`Agoda: OTP inputs filled while stage=${otpStage}`, { url: view.url(), mode: probe.mode || null });
              await stepPause(waitMs('otp_submit_settle'));
              if (stop()) throw new Error('Stopped');
              await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_CONTINUE).catch(() => ({ ok: false, reason: 'no-continue' }));
              await pause();
              await stepPause(waitMs('after_otp_to_profile'));
              otpStage = 'profile'; // mark handled
              break;
            }
          }
          await sleep(1000);
          otpStage = await readStage(view);
        }
        if (otpStage !== 'otp' && otpStage !== 'profile') {
          throw new Error(`Agoda: OTP form not ready after receiving code (stage: ${otpStage}, url: ${view.url()})`);
        }
      }
      if (otpStage === 'profile') {
        await log('Agoda: continuing after OTP/profile stage');
      } else if (otpStage === 'otp') {
        await log(`submitting Agoda OTP: ${clean}`);
        const filledOtp = await view.evaluate<{ ok: boolean; reason?: string; mode?: string }>(FILL_OTP, clean);
        if (!filledOtp.ok) {
          // One recovery attempt for transient SPA re-render.
          await sleep(1000);
          const retryFill = await view.evaluate<{ ok: boolean; reason?: string; mode?: string }>(FILL_OTP, clean).catch(() => ({ ok: false, reason: 'eval-failed' } as { ok: boolean; reason?: string; mode?: string }));
          if (!retryFill.ok) throw new Error(`Agoda: ${filledOtp.reason || retryFill.reason || 'otp input not found'}`);
        }
        await stepPause(waitMs('otp_submit_settle'));
        if (stop()) throw new Error('Stopped');
        // Some OTP forms auto-submit; try continue if present.
        await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_CONTINUE).catch(() => ({ ok: false, reason: 'no-continue' }));
        await pause();
        await stepPause(waitMs('after_otp_to_profile'));
      }
    }

    // Go to profile page after OTP/signup.
    if (!/agoda\.com\/account\/profile\.html/i.test(view.url())) {
      const postOtpDeadline = Date.now() + 15_000;
      while (Date.now() < postOtpDeadline) {
        if (stop()) throw new Error('Stopped');
        const s = await readStage(view).catch(() => 'unknown' as const);
        const u = view.url();
        if (s === 'profile' || /agoda\.com\/account\/profile\.html/i.test(u)) break;
        // If still on auth/otp page, give it time to finish login redirect.
        if (s === 'otp' || isAgodaUlSignup(u) || /\/account\/signin/i.test(u)) {
          await sleep(1000);
          continue;
        }
        break;
      }
    }
    await ensureProfile(view, stop, proxyEnabled, log);
    if (stop()) throw new Error('Stopped');
    await log('Agoda profile page ready');

    const waitAndClickLinkPhone = async (label: string) => {
      const deadline = Date.now() + 45_000;
      let lastReason = 'link-phone-not-found';
      while (Date.now() < deadline) {
        if (stop()) throw new Error('Stopped');
        const stageNow = await readStage(view).catch(() => 'unknown' as Stage);
        if (stageNow !== 'profile' && /agoda\.com\/account\/profile\.html/i.test(view.url())) {
          // Profile URL is correct but content still mounting; keep waiting.
        }
        const clicked = await view.evaluate<{ ok: boolean; reason?: string; text?: string }>(CLICK_LINK_PHONE).catch(() => ({ ok: false, reason: 'eval-failed', text: '' } as { ok: boolean; reason?: string; text?: string }));
        if (clicked.ok) {
          await log(`${label}: clicked link phone button`, { text: clicked.text || null, url: view.url() });
          return;
        }
        lastReason = clicked.reason || lastReason;
        await sleep(1000);
      }
      // Final attempt after one more readiness wait.
      await waitForAgodaReady(view, 'profile', stop, 15_000, proxyEnabled).catch(() => undefined);
      const clicked = await view.evaluate<{ ok: boolean; reason?: string; text?: string }>(CLICK_LINK_PHONE).catch(() => ({ ok: false, reason: 'eval-failed', text: '' } as { ok: boolean; reason?: string; text?: string }));
      if (!clicked.ok) throw new Error(`Agoda: ${clicked.reason || lastReason} (${label}, url: ${view.url()})`);
      await log(`${label}: clicked link phone button`, { text: clicked.text || null, url: view.url() });
    };

    // Form 4/5: link phone twice
    const first = number;
    await stepPause(waitMs('before_link_click'));
    await log('clicking Link phone number (first)', { url: view.url() });
    await waitAndClickLinkPhone('first phone');
    await submitPhoneModal({ view, stop, log, number: first, label: 'first phone', waitMs, stepPause });

    if (stop()) throw new Error('Stopped');
    // get another number
    await log('fetching second number for Agoda phone link');
    const second = await getNumber();
    await log(`second phone fetched: ${second.phone}`, { country: second.country, countryCode: second.countryCode, dialCode: second.dialCode, nationalFormat: (second as any).nationalFormat || second.national });
    await stepPause(waitMs('before_link_click'));
    await log('clicking Link phone number (second)', { url: view.url() });
    await waitAndClickLinkPhone('second phone');
    await submitPhoneModal({ view, stop, log, number: second, label: 'second phone', waitMs, stepPause });

    await log('Agoda round completed');
  },
};
