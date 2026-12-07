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
      const url = location.href || '';
      if (!/agoda[.]com/i.test(url)) return false;
      const visible = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect?.();
        const style = window.getComputedStyle?.(el);
        return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
      };
      const text = ((document.body && document.body.innerText) || '').toLowerCase();
      const inputs = Array.from(document.querySelectorAll('input,button,[role="button"]')).filter(visible);
      const hasEmail = Array.from(document.querySelectorAll('input')).some((i) => visible(i) && (i.type === 'email' || /email/i.test((i.getAttribute('name')||'')+' '+(i.getAttribute('placeholder')||'')+' '+(i.getAttribute('aria-label')||'')+' '+(i.id||'')+' '+(i.getAttribute('data-selenium')||'')+' '+(i.getAttribute('data-cy')||''))));
      const hasTextInput = Array.from(document.querySelectorAll('input')).some((i) => visible(i) && ['text','email','tel','number',''].includes((i.type||'').toLowerCase()));
      const hasFirst = Array.from(document.querySelectorAll('input')).some((i) => visible(i) && /first|given/i.test((i.getAttribute('name')||'')+' '+(i.getAttribute('placeholder')||'')+' '+(i.getAttribute('aria-label')||'')+' '+(i.id||'')));
      const hasLast = Array.from(document.querySelectorAll('input')).some((i) => visible(i) && /last|family|surname/i.test((i.getAttribute('name')||'')+' '+(i.getAttribute('placeholder')||'')+' '+(i.getAttribute('aria-label')||'')+' '+(i.id||'')));
      const otpSingle = Array.from(document.querySelectorAll('input')).some((i) => visible(i) && (i.autocomplete === 'one-time-code' || ((i.maxLength === 6 || /otp|verification|code/i.test((i.getAttribute('name')||'')+' '+(i.id||'')+' '+(i.getAttribute('aria-label')||''))) && i.type !== 'email' && i.type !== 'password')));
      const digitInputs = Array.from(document.querySelectorAll('input')).filter((i) => visible(i) && i.maxLength === 1);
      const hasOtp = otpSingle || digitInputs.length >= 4;
      const onProfile = url.indexOf('/account/profile.html') !== -1;
      const hasLinkPhone = Array.from(document.querySelectorAll('button,a,[role="button"]')).some((el) => visible(el) && /link/i.test((el.textContent||'')) && /phone|mobile/i.test((el.closest('div,li,section,form')?.textContent||'')));
      const current = (hasLinkPhone || (onProfile && (/profile|personal info|my profile/i.test(text) || hasLinkPhone))) ? 'profile'
        : (hasOtp ? 'otp' : ((hasFirst && hasLast) ? 'name' : ((hasEmail || (hasTextInput && /email|continue|sign in|sign up|log in|create account/.test(text))) ? 'email' : (onProfile ? 'profile' : 'unknown'))));
      if (wanted === 'any') {
        // The engine only needs the Agoda page loaded; run() handles stage-specific waits.
        return /agoda[.]com/i.test(url) || document.readyState === 'complete';
      }
      if (wanted === 'profile') return current === 'profile';
      if (wanted === 'email') {
        if (current === 'email') return true;
        const onSignin = url.indexOf('/account/signin') !== -1 || url.indexOf('/account/signup') !== -1;
        const hasAnyInput = Array.from(document.querySelectorAll('input')).some((i) => visible(i) && !['hidden','password','checkbox','radio','submit','button','search'].includes((i.type||'').toLowerCase()));
        return onSignin && hasAnyInput;
      }
      return current === wanted;
    }`,
    arg: stage,
  });
}

const READ_STAGE = `() => {
  const url = location.href || '';
  const text = (document.body?.innerText || '').toLowerCase();
  const has = (re) => re.test(text);
  const visible = (el) => {
    if (!el) return false;
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };
  const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
  const meta = (i) => ((i.getAttribute('type')||'') + ' ' + (i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('data-selenium')||'') + ' ' + (i.getAttribute('data-cy')||'') + ' ' + (i.getAttribute('autocomplete')||'')).toLowerCase();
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
  const onProfile = url.indexOf('/account/profile.html') !== -1;
  const onSignin = url.indexOf('/account/signin') !== -1 || url.indexOf('/account/signup') !== -1;
  const hasLinkPhone = Array.from(document.querySelectorAll('button,a,[role="button"]')).some((el) => visible(el) && /link/i.test((el.textContent||'').trim()) && /phone|mobile/.test((el.closest('div,li,section,form')?.textContent||'').toLowerCase()));
  const hasContinue = Array.from(document.querySelectorAll('button,[role="button"],input[type="submit"]')).some((el) => visible(el) && /continue|next|sign up|sign in|log in|create account|submit/i.test((el.textContent||el.value||'') + ' ' + (el.getAttribute('aria-label')||'')));
  const textInput = inputs.find((i) => ['text','email','tel',''].includes((i.type||'').toLowerCase()) && !/password|search|first|last|code|otp|phone|mobile|name/.test(meta(i)));

  if (hasLinkPhone || (onProfile && has('profile'))) return 'profile';
  if ((otpInputs.length >= 4 || hasOtpSingle) && (has('otp') || has('verification') || has('code') || has('email'))) return 'otp';
  if (hasFirst && hasLast) return 'name';
  if (hasEmail && (hasContinue || has('continue') || has('sign up') || has('email') || onSignin)) return 'email';
  // Fallback: Agoda signin page with a single text/email input is the email step.
  if (onSignin && textInput && hasContinue && !hasFirst && !hasLast && otpInputs.length < 4) return 'email';
  if (onProfile) return 'profile';
  return 'unknown';
}`;

async function readStage(view: ServiceView): Promise<Stage> {
  try {
    const s = await view.evaluate<string>(READ_STAGE);
    if (s === 'email' || s === 'name' || s === 'otp' || s === 'profile') return s;
  } catch { /* ignore */ }
  return 'unknown';
}

const FILL_EMAIL = `(email) => {
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };
  const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
  const meta = (i) => ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('data-selenium')||'') + ' ' + (i.getAttribute('data-cy')||'')).toLowerCase();
  const input = inputs.find((i) => i.type === 'email')
    || inputs.find((i) => /email|username/.test(meta(i)))
    || inputs.find((i) => ['text',''].includes((i.type||'').toLowerCase()) && !/first|last|name|phone|code|otp|password|search/.test(meta(i)));
  if (!input) return { ok: false, reason: 'email-input-not-found', inputs: inputs.map((i)=>({type:i.type,name:i.name||'',id:i.id||'',ph:i.placeholder||'',aria:i.getAttribute('aria-label')||''})).slice(0,8) };
  input.focus();
  input.click?.();
  const proto = Object.getPrototypeOf(input);
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set || Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;
  if (setter) setter.call(input, ''); else input.value = '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  if (setter) setter.call(input, email); else input.value = email;
  input.dispatchEvent(new Event('input', { bubbles: true }));
  input.dispatchEvent(new Event('change', { bubbles: true }));
  input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: 'm' }));
  input.blur?.();
  return { ok: true, meta: { type: input.type, name: input.name||'', id: input.id||'' } };
}`;

const CLICK_CONTINUE = `() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.1));
  };
  const enabled = (el) => !el.disabled && el.getAttribute('aria-disabled') !== 'true';
  const labels = ['continue','next','sign up','signup','submit','verify','create account'];
  const els = Array.from(document.querySelectorAll('button, [role="button"], input[type="submit"]')).filter(visible);
  const btn = els.find((el) => {
    const t = ((el.textContent||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-selenium')||'')).trim().toLowerCase();
    return enabled(el) && labels.some((l) => t === l || t.includes(l));
  }) || els.find((el) => enabled(el) && /submit|continue|signup/i.test((el.className||'') + ' ' + (el.getAttribute('data-element-name')||'')))
    || els.find((el) => {
      const t = ((el.textContent||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-selenium')||'')).trim().toLowerCase();
      return labels.some((l) => t === l || t.includes(l));
    });
  if (!btn) return { ok: false, reason: 'continue-not-found' };
  if (!enabled(btn)) return { ok: false, reason: 'continue-disabled', text: ((btn.textContent||'').trim().slice(0, 40)) };
  btn.click();
  return { ok: true, text: ((btn.textContent||'').trim().slice(0, 40)) };
}`;

const FILL_NAME = `async (arg) => {
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };
  const setVal = async (input, value) => {
    input.scrollIntoView?.({ block: 'center' });
    input.focus();
    input.click?.();
    input.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('focus', { bubbles: false }));
    await sleep(150);
    const proto = window.HTMLInputElement && window.HTMLInputElement.prototype;
    const setter = proto && Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(input, '');
    else input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(80);
    if (setter) setter.call(input, String(value));
    else input.value = String(value);
    input.dispatchEvent(new InputEvent('input', { bubbles: true, data: String(value), inputType: 'insertText' }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: String(value).slice(-1) || 'a' }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: String(value).slice(-1) || 'a' }));
    input.dispatchEvent(new Event('blur', { bubbles: true }));
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }));
    await sleep(150);
  };
  const inputs = Array.from(document.querySelectorAll('input')).filter(visible).filter((i) => {
    const t = ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('type')||'')).toLowerCase();
    return ['text','search',''].includes((i.type||'').toLowerCase()) && !/email|phone|mobile|password|code|otp|search/.test(t);
  });
  const find = (kind) => inputs.find((i) => {
    const t = ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('autocomplete')||'')).toLowerCase();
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
  last.dispatchEvent(new Event('blur', { bubbles: true }));
  return { ok: true };
}`;

const FILL_OTP = `(code) => {
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };
  const setVal = (input, value) => {
    input.focus();
    input.value = '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.value = value;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    input.dispatchEvent(new KeyboardEvent('keyup', { bubbles: true, key: value.slice(-1) || '0' }));
  };
  const inputs = Array.from(document.querySelectorAll('input')).filter(visible);
  const digitInputs = inputs.filter((i) => i.maxLength === 1 && /[0-9]|digit|otp|code/i.test((i.getAttribute('inputmode')||'') + ' ' + (i.getAttribute('name')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.getAttribute('autocomplete')||'')) || (i.maxLength === 1 && inputs.filter(x => x.maxLength === 1).length >= 6));
  const six = digitInputs.slice(0, 6);
  if (six.length >= 6) {
    const chars = String(code).replace(/\D/g, '').slice(0, 6).split('');
    if (chars.length < 6) return { ok: false, reason: 'otp-code-invalid' };
    chars.forEach((ch, idx) => setVal(six[idx], ch));
    six[5].blur?.();
    return { ok: true, mode: 'multi' };
  }
  const single = inputs.find((i) => {
    const t = ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('autocomplete')||'')).toLowerCase();
    return /otp|verification|code|one-time/.test(t) || i.autocomplete === 'one-time-code';
  }) || inputs.find((i) => i.maxLength === 6 && i.type !== 'email' && i.type !== 'password');
  if (!single) return { ok: false, reason: 'otp-input-not-found' };
  setVal(single, String(code).replace(/\D/g, '').slice(0, 6));
  single.blur?.();
  return { ok: true, mode: 'single' };
}`;

const CLICK_LINK_PHONE = `() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };
  const els = Array.from(document.querySelectorAll('button, a, [role="button"]')).filter(visible);
  const btn = els.find((el) => {
    const t = ((el.textContent||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-element-name')||'')).trim().toLowerCase();
    return t.includes('link') && (t.includes('phone') || t.includes('mobile') || (el.getAttribute('data-cy')||'').includes('link-button-phone'));
  }) || els.find((el) => ((el.getAttribute('data-element-name')||'').toLowerCase().includes('link-phone')));
  if (!btn) return { ok: false, reason: 'link-phone-not-found' };
  btn.click();
  return { ok: true, text: ((btn.textContent||'').trim().slice(0,40)) };
}`;

const HAS_PHONE_MODAL = `() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };
  const iframe = Array.from(document.querySelectorAll('iframe')).find((f) => visible(f) && /phoneassociation|phone-association|mfa/i.test((f.getAttribute('src')||'') + ' ' + (f.getAttribute('title')||'') + ' ' + (f.getAttribute('data-cy')||'')));
  if (iframe) return { ok: true, kind: 'iframe' };
  const modal = Array.from(document.querySelectorAll('[role="dialog"], [data-cy*="phone"], [class*="modal"]')).find((el) => visible(el) && /phone|mobile|country/i.test((el.textContent||'').toLowerCase()));
  return { ok: !!modal, kind: modal ? 'dialog' : null };
}`;

const FILL_PHONE_MODAL = `(arg) => {
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.1));
  };
  const docs = [document];
  for (const f of Array.from(document.querySelectorAll('iframe'))) {
    try {
      if (visible(f) && f.contentDocument) docs.push(f.contentDocument);
    } catch {}
  }
  const norm = (v) => (v || '').toString().trim().toLowerCase();
  const wantedCountry = norm(arg.country || '');
  const wantedCode = String(arg.dialCode || '').replace(/\D/g, '');
  const wantedNameHints = [wantedCountry, norm(arg.countryName || '')].filter(Boolean);

  let countrySet = false;
  for (const doc of docs) {
    const selects = Array.from(doc.querySelectorAll('select')).filter(visible);
    for (const sel of selects) {
      const meta = ((sel.getAttribute('name')||'') + ' ' + (sel.getAttribute('aria-label')||'') + ' ' + (sel.id||'') + ' ' + (sel.closest('label')?.textContent||'')).toLowerCase();
      if (!/country|phone|dial|code/.test(meta) && selects.length > 1) continue;
      const options = Array.from(sel.options || []);
      let match = null;
      if (wantedCode) {
        match = options.find((o) => {
          const t = norm(o.textContent);
          const v = norm(o.value);
          return t.includes('+' + wantedCode) || v === wantedCode || v === ('+' + wantedCode) || t.includes('(' + wantedCode + ')');
        });
      }
      if (!match && wantedNameHints.length) {
        match = options.find((o) => {
          const t = norm(o.textContent);
          const v = norm(o.value);
          return wantedNameHints.some((h) => h && (t.includes(h) || v.includes(h)));
        });
      }
      if (!match) continue;
      sel.value = match.value;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      countrySet = true;
      break;
    }
    if (countrySet) break;

    // Combobox/custom dropdown fallback.
    const combos = Array.from(doc.querySelectorAll('[role="combobox"], button[aria-haspopup="listbox"], input[aria-expanded]')).filter(visible);
    for (const combo of combos) {
      const meta = ((combo.getAttribute('name')||'') + ' ' + (combo.getAttribute('aria-label')||'') + ' ' + (combo.textContent||'') + ' ' + (combo.closest('label')?.textContent||'')).toLowerCase();
      if (!/country|code|phone/.test(meta)) continue;
      combo.click();
      const options = Array.from(doc.querySelectorAll('[role="option"], li, button, div')).filter(visible);
      const match = options.find((o) => {
        const t = norm(o.textContent);
        return (wantedCode && (t.includes('+' + wantedCode) || t.includes(wantedCode))) || wantedNameHints.some((h) => h && t.includes(h));
      });
      if (match) { match.click(); countrySet = true; break; }
    }
    if (countrySet) break;
  }

  let phoneSet = false;
  for (const doc of docs) {
    const inputs = Array.from(doc.querySelectorAll('input')).filter(visible);
    const phone = inputs.find((i) => {
      const t = ((i.getAttribute('name')||'') + ' ' + (i.getAttribute('placeholder')||'') + ' ' + (i.getAttribute('aria-label')||'') + ' ' + (i.id||'') + ' ' + (i.getAttribute('type')||'')).toLowerCase();
      return /phone|mobile|number|tel/.test(t) && !/country|code|otp/.test(t);
    }) || inputs.find((i) => i.type === 'tel') || inputs.find((i) => /tel|phone/i.test(i.getAttribute('inputmode')||''));
    if (!phone) continue;
    phone.focus();
    phone.value = '';
    phone.dispatchEvent(new Event('input', { bubbles: true }));
    phone.value = String(arg.nationalNumber || '');
    phone.dispatchEvent(new Event('input', { bubbles: true }));
    phone.dispatchEvent(new Event('change', { bubbles: true }));
    phone.blur();
    phoneSet = true;
    break;
  }

  return { ok: phoneSet, countrySet, phoneSet };
}`;

const SUBMIT_PHONE_MODAL = `() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity || 1) > 0.1));
  };
  const docs = [document];
  for (const f of Array.from(document.querySelectorAll('iframe'))) {
    try { if (visible(f) && f.contentDocument) docs.push(f.contentDocument); } catch {}
  }
  for (const doc of docs) {
    const buttons = Array.from(doc.querySelectorAll('button, [role="button"], input[type="submit"]')).filter(visible);
    const btn = buttons.find((el) => {
      const t = ((el.textContent||'') + ' ' + (el.getAttribute('aria-label')||'') + ' ' + (el.getAttribute('data-element-name')||'')).trim().toLowerCase();
      return ['continue','submit','save','confirm','send code','verify','add'].some((l) => t === l || t.includes(l));
    });
    if (btn && !/cancel|close|back/.test(((btn.textContent||'')+' '+(btn.getAttribute('aria-label')||'')).toLowerCase())) {
      btn.click();
      return { ok: true, text: (btn.textContent||'').trim().slice(0,40) };
    }
  }
  return { ok: false, reason: 'submit-not-found' };
}`;

const CLOSE_PHONE_MODAL = `() => {
  const visible = (el) => {
    const r = el.getBoundingClientRect?.();
    const style = window.getComputedStyle?.(el);
    return !!r && r.width > 0 && r.height > 0 && (!style || (style.visibility !== 'hidden' && style.display !== 'none'));
  };
  const docs = [document];
  for (const f of Array.from(document.querySelectorAll('iframe'))) {
    try { if (visible(f) && f.contentDocument) docs.push(f.contentDocument); } catch {}
  }
  // Try close buttons in top doc first (modal chrome usually outside iframe)
  const buttons = Array.from(document.querySelectorAll('button, [role="button"], a')).filter(visible);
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

async function ensureProfile(view: ServiceView, stop: () => boolean, proxyEnabled: boolean, log: (m: string) => Promise<void>) {
  const stage = await readStage(view);
  if (stage === 'profile') return;
  await log(`opening profile page: ${PROFILE_URL}`);
  await view.goto(PROFILE_URL);
  await waitForAgodaReady(view, 'profile', stop, 90_000, proxyEnabled);
}

async function submitPhoneModal(args: {
  view: ServiceView;
  stop: () => boolean;
  log: (msg: string, data?: unknown) => Promise<void>;
  number: { country?: string; countryCode?: string; dialCode?: string; national?: string; nationalFormat?: string; phone: string };
  label: string;
}) {
  const { view, stop, log, number, label } = args;
  await log(`${label}: waiting 15s before phone modal interaction`);
  await sleep(15_000);
  if (stop()) throw new Error('Stopped');

  const modal = await view.evaluate<{ ok: boolean; kind: string | null }>(HAS_PHONE_MODAL).catch(() => ({ ok: false, kind: null }));
  if (!modal.ok) {
    // Try clicking link again once
    await log(`${label}: phone modal not detected, clicking Link phone number again`);
    const clicked = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_LINK_PHONE).catch(() => ({ ok: false, reason: 'eval-failed' }));
    if (!clicked.ok) throw new Error(`Agoda: could not open phone modal (${clicked.reason || 'unknown'})`);
    await sleep(15_000);
  }

  const dialCode = (number.dialCode || '').replace(/\D/g, '') || (number.phone.match(/^\+?(\d{1,3})/)?.[1] ?? '');
  const national = (number.nationalFormat || number.national || '').trim() || number.phone.replace(/^\+?\d{1,3}/, '').trim();
  await log(`${label}: filling phone modal`, { country: number.country, countryCode: number.countryCode, dialCode, nationalFormat: national });
  const filled = await view.evaluate<{ ok: boolean; countrySet: boolean; phoneSet: boolean }>(FILL_PHONE_MODAL, {
    country: (number.countryCode || '').toLowerCase(),
    countryName: number.country || '',
    dialCode,
    nationalNumber: national,
  }).catch(() => ({ ok: false, countrySet: false, phoneSet: false }));
  if (!filled.phoneSet) throw new Error('Agoda: phone number input not found in modal');
  await log(`${label}: modal filled`, filled);

  await sleep(400);
  const submitted = await view.evaluate<{ ok: boolean; reason?: string; text?: string }>(SUBMIT_PHONE_MODAL).catch(() => ({ ok: false, reason: 'eval-failed' }));
  if (!submitted.ok) throw new Error(`Agoda: phone modal submit not found (${submitted.reason || 'unknown'})`);
  await log(`${label}: submitted phone modal`, submitted);

  await sleep(3000);
  await view.evaluate(CLOSE_PHONE_MODAL).catch(() => null);
  await sleep(500);
}

export const agodaService: AutomationService = {
  key: 'agoda',
  name: 'Agoda',
  startUrl: BASE_URL,
  usesTempMail: true,
  resetBrowserPerRound: true,

  async waitForStart(view, stop, timeoutMs = 90_000, proxyEnabled = false) {
    await waitForAgodaReady(view, 'any', stop, timeoutMs, proxyEnabled);
  },

  async run(ctx) {
    const { view, log, stop, email, firstName, lastName, number, getNumber, getCode, proxyEnabled, stepPause } = ctx;
    const submitPauseMs = proxyEnabled ? 25_000 : 10_000;

    // Form 1: email
    await waitForAgodaReady(view, 'any', stop, 90_000, proxyEnabled);
    if (stop()) throw new Error('Stopped');
    let stage = await readStage(view);
    let debug: unknown = null;
    if (stage === 'unknown') {
      debug = await view.evaluate(`() => {
        const visible = (el) => { const r=el.getBoundingClientRect?.(); const s=window.getComputedStyle?.(el); return !!r && r.width>0 && r.height>0 && (!s || (s.visibility!=='hidden' && s.display!=='none')); };
        const inputs = Array.from(document.querySelectorAll('input')).map((i)=>({v:visible(i),t:i.type,n:i.name||'',id:i.id||'',ph:i.placeholder||'',aria:i.getAttribute('aria-label')||'',ds:i.getAttribute('data-selenium')||'',dc:i.getAttribute('data-cy')||'',ac:i.autocomplete||'',ml:i.maxLength})).filter(x=>x.v).slice(0,12);
        const buttons = Array.from(document.querySelectorAll('button,[role=button],input[type=submit]')).filter(visible).map(b=>((b.textContent||b.value||'')+'|'+(b.getAttribute('data-selenium')||'')+'|'+(b.getAttribute('data-element-name')||'')).trim().slice(0,60)).slice(0,12);
        return { url: location.href, title: document.title, inputs, buttons, body: (document.body?.innerText||'').slice(0,200) };
      }`).catch(() => null);
    }
    await log(`agoda stage: ${stage}`, { url: view.url(), debug });

    if (stage === 'profile') {
      // Already logged in/profile visible; proceed to phone linking.
    } else {
      if (stage !== 'email') {
        const url = view.url();
        if (/agoda[.]com/i.test(url) && (url.includes('/account/signin') || url.includes('/account/signup'))) {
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
      await stepPause(submitPauseMs);
      if (stop()) throw new Error('Stopped');
      const clicked = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_CONTINUE);
      if (!clicked.ok) throw new Error(`Agoda: ${clicked.reason || 'continue not found'}`);
      await log('submitted email form');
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
        await sleep(2000);
        await log(`filling Agoda name: ${firstName} ${lastName}`);
        const filledName = await view.evaluate<{ ok: boolean; reason?: string }>(FILL_NAME, { firstName, lastName });
        if (!filledName.ok) throw new Error(`Agoda: ${filledName.reason || 'name inputs not found'}`);
        await sleep(1000);
        await stepPause(proxyEnabled ? 10_000 : 2_000);
        if (stop()) throw new Error('Stopped');
        const cont = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_CONTINUE);
        if (!cont.ok) throw new Error(`Agoda: ${cont.reason || 'continue not found on name form'}`);
        await log('submitted name form');
        await pause();
        stage = await waitForStageChange(view, ['name'], stop, 45_000);
      }

      if (stage !== 'otp') {
        await waitForAgodaReady(view, 'any', stop, 45_000, proxyEnabled);
        stage = await readStage(view);
      }
      if (stage !== 'otp') throw new Error(`Agoda: expected OTP form after signup, got ${stage}`);

      // Form 3: OTP
      await log('waiting for Agoda OTP from temp mail');
      const code = await getCode();
      if (stop()) throw new Error('Stopped');
      const clean = String(code).replace(/\D/g, '').slice(0, 6);
      if (clean.length < 6) throw new Error(`Agoda: invalid OTP received (${code})`);
      await log(`submitting Agoda OTP: ${clean}`);
      const filledOtp = await view.evaluate<{ ok: boolean; reason?: string; mode?: string }>(FILL_OTP, clean);
      if (!filledOtp.ok) throw new Error(`Agoda: ${filledOtp.reason || 'otp input not found'}`);
      await stepPause(proxyEnabled ? 10_000 : 2_000);
      if (stop()) throw new Error('Stopped');
      // Some OTP forms auto-submit; try continue if present.
      await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_CONTINUE).catch(() => ({ ok: false, reason: 'no-continue' }));
      await pause();
      await sleep(3000);
    }

    // Go to profile page after OTP/signup.
    await ensureProfile(view, stop, proxyEnabled, log);
    if (stop()) throw new Error('Stopped');
    await log('Agoda profile page ready');

    // Form 4/5: link phone twice
    const first = number;
    await log('clicking Link phone number (first)');
    let clicked = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_LINK_PHONE);
    if (!clicked.ok) {
      await waitForAgodaReady(view, 'profile', stop, 30_000, proxyEnabled);
      clicked = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_LINK_PHONE);
      if (!clicked.ok) throw new Error(`Agoda: ${clicked.reason || 'Link phone number button not found'}`);
    }
    await submitPhoneModal({ view, stop, log, number: first, label: 'first phone' });

    if (stop()) throw new Error('Stopped');
    // get another number
    await log('fetching second number for Agoda phone link');
    const second = await getNumber();
    await log(`second phone fetched: ${second.phone}`, { country: second.country, countryCode: second.countryCode, dialCode: second.dialCode, nationalFormat: (second as any).nationalFormat || second.national });
    await log('clicking Link phone number (second)');
    clicked = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_LINK_PHONE);
    if (!clicked.ok) {
      await waitForAgodaReady(view, 'profile', stop, 30_000, proxyEnabled);
      clicked = await view.evaluate<{ ok: boolean; reason?: string }>(CLICK_LINK_PHONE);
      if (!clicked.ok) throw new Error(`Agoda: ${clicked.reason || 'Link phone number button not found (second)'}`);
    }
    await submitPhoneModal({ view, stop, log, number: second, label: 'second phone' });

    await log('Agoda round completed');
  },
};
