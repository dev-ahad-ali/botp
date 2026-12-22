import type { BrowserWindow } from 'electron';
import { WebContentsView } from 'electron';
import { registerBrowserWebContents } from './browserEnvironment';

const EMAIL_RE = /[\w.+-]+@[\w.-]+\.[a-z]{2,}/i;
const STOP = { stopped: true } as const;
const LOAD_RETRIES = 2;
const LOAD_RETRY_DELAY_MS = 2_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const SELECTORS = {
  address: [
    'input#mail',
    'input[name="mail"]',
    '[data-qa="current-email"]',
    'input[aria-label*="temporary email" i]',
    'input[readonly]',
    'input[disabled]',
    '[data-testid="email-address"]',
    '.email-address',
  ],
  copy: [
    '[data-qa="copy-button"]',
    'button[title*="copy" i]',
    'button[aria-label*="copy" i]',
    '[data-testid="copy-email"]',
    '.copy-button',
  ],
  regenerate: [
    '[data-qa="random-button"]',
    'button[title*="refresh" i]',
    'button[title*="generate" i]',
    '[data-testid="regenerate-email"]',
    '.generate-button',
  ],
  inbox: [
    '[data-qa="message"]',
    '.email-list li',
    '.message-list li',
    '.mail-list .mail-item',
    '[data-testid="email-item"]',
    'li',
    'tr',
    '[role="row"]',
  ],
  body: [
    '.message__body',
    '[data-qa="message-body"]',
    '.email-content',
    '.message-body',
    '.mail-content',
    '[data-testid="email-body"]',
    'article',
  ],
  messageLink: ['a.viewLink[data-mail-id]', '.viewLink[data-mail-id]', 'a[href*="/view/"]', '[data-qa="message"] a[href*="/message/"]'],
  delete: ['[data-qa="delete-button"]', '#click-to-delete', 'button.click-to-delete', 'a.click-to-delete', 'button[title*="delete" i]'],
  change: ['#click-to-change', 'a.click-to-change', 'a[href="/en/change"]', 'a[title*="change" i]'],
};

type StopSignal = { promise: Promise<void>; resolve: () => void; triggered: boolean };

function createStopSignal(): StopSignal {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve, triggered: false };
}

let win: BrowserWindow | null = null;
let view: WebContentsView | null = null;
let attached = false;
let top = 120;
let siteUrl = '';
let inboxUrl = '';
let homeUrl = '';
let stopSignal = createStopSignal();
let stopRequested = false;
let sessionId = 0;
let loadFailures = 0;
const MAX_AUTO_RELOADS = 2;

export function setMainWindow(window: BrowserWindow) {
  win = window;
}

/** Clears a consumed stop signal so the next run starts with a fresh wait. */
export function resetStop() {
  stopRequested = false;
  stopSignal = createStopSignal();
}

export function stopWaits() {
  stopRequested = true;
  stopSignal.triggered = true;
  stopSignal.resolve();
}

export function isStopped() {
  return stopRequested;
}

export function updateBounds() {
  if (!view || !win) return;
  const [width, height] = win.getContentSize();
  view.setBounds({ x: 0, y: top, width, height: Math.max(height - top, 0) });
}

async function ensureView(): Promise<WebContentsView> {
  if (!view) {
    // A fresh in-memory partition per reset behaves like a brand-new browser profile.
    view = new WebContentsView({ webPreferences: { partition: `automation-browser-${sessionId}`, disableBlinkFeatures: 'WebAuthentication,WebAuthenticationConditionalUI' } });
    registerBrowserWebContents(view.webContents);
    // Block clicks on ads/other links inside the inbox; only home and opened messages stay loaded.
    view.webContents.on('will-navigate', (event, url) => {
      if (!isAllowedTempUrl(url)) event.preventDefault();
    });
    view.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    view.webContents.on('did-navigate', (_e, url) => {
      siteUrl = url;
      win?.webContents.send('tempSite:url', url);
    });
    view.webContents.on('did-finish-load', () => {
      loadFailures = 0;
    });
    view.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || !view) return;
      if (loadFailures >= MAX_AUTO_RELOADS) return;
      const target = url && /^https?:/i.test(url) && isAllowedTempUrl(url) ? url : siteUrl || homeUrl || inboxUrl;
      if (!target) return;
      loadFailures += 1;
      const delay = LOAD_RETRY_DELAY_MS * loadFailures;
      console.warn(`[temp-mail-view] load failed (${code}) for ${url}; retry ${loadFailures}/${MAX_AUTO_RELOADS} in ${delay}ms`);
      setTimeout(() => {
        if (!view) return;
        void loadWithRetry(view.webContents, target).catch((err) => {
          console.warn('[temp-mail-view] auto-reload failed', err);
        });
      }, delay);
    });
  }
  return view;
}

async function run<T>(fn: string, arg?: unknown): Promise<T> {
  const current = await ensureView();
  return current.webContents.executeJavaScript(`(${fn})(${JSON.stringify(arg ?? null)})`, true) as Promise<T>;
}

const FIND_VISIBLE = `(selectors) => {
  for (const selector of selectors) {
    for (const el of document.querySelectorAll(selector)) {
      if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) return el;
    }
  }
  return null;
}`;

const READ_ADDRESS = `(arg) => {
  for (const selector of arg.selectors.address) {
    for (const el of document.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const text = ((el.value || el.textContent || '') + '').trim();
      const match = text.match(/${EMAIL_RE.source}/i);
      if (match) return match[0];
    }
  }
  return ((document.body.innerText || '').match(/${EMAIL_RE.source}/i) || [''])[0];
}`;

/** Reads only the address field, so stale addresses in page text/messages cannot be mistaken for the new one. */
const READ_INPUT_ADDRESS = `(arg) => {
  for (const selector of ['input#mail', ...arg.selectors.address]) {
    for (const el of document.querySelectorAll(selector)) {
      const sources = [
        el.value,
        el.textContent,
        el.getAttribute && el.getAttribute('data-value'),
        el.getAttribute && el.getAttribute('title'),
        el.getAttribute && el.getAttribute('placeholder'),
      ];
      for (const source of sources) {
        const text = ((source || '') + '').trim();
        const match = text.match(/${EMAIL_RE.source}/i);
        if (match) return match[0];
      }
    }
  }
  return '';
}`;

const CLICK_ACTION = `(arg) => {
  const visible = ${FIND_VISIBLE};
  const el = visible(arg.selectors);
  if (el) { el.click(); return true; }
  const candidates = document.querySelectorAll('button, a, [role="button"]');
  for (const candidate of candidates) {
    const r = candidate.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const text = ((candidate.innerText || candidate.textContent || '') + '').toLowerCase();
    if (arg.text.some((needle) => text.includes(needle))) {
      candidate.click();
      return true;
    }
  }
  return false;
}`;

const CLICK_BY_TEXT = `(arg) => {
  for (const el of document.querySelectorAll('button, a, [role="button"]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const text = ((el.innerText || el.textContent || '') + '').toLowerCase();
    if (arg.text.some((needle) => text.includes(needle))) {
      el.click();
      return ((el.innerText || el.textContent || '') + '').trim();
    }
  }
  return '';
}`;

const LIST_MESSAGES = `(arg) => {
  const rows = [];
  const seen = new Set();
  for (const selector of arg.selectors.inbox) {
    for (const el of document.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const text = ((el.innerText || el.textContent || '') + '').trim().replace(/\\s+/g, ' ');
      if (!text || text.length > 1000 || seen.has(text)) continue;
      if (!/@|\\d|verify|code|otp|twilio|agoda/i.test(text)) continue;
      seen.add(text);
      rows.push(text);
    }
  }
  return rows.slice(0, 50);
}`;

const CLICK_MESSAGE = `(arg) => {
  const seen = new Set();
  const rows = [];
  for (const selector of arg.selectors.inbox) {
    for (const el of document.querySelectorAll(selector)) {
      const r = el.getBoundingClientRect();
      if (r.width === 0 || r.height === 0) continue;
      const text = ((el.innerText || el.textContent || '') + '').trim().replace(/\\s+/g, ' ');
      if (!text || text.length > 1000 || seen.has(text)) continue;
      if (!/@|\\d|verify|code|otp|twilio|agoda/i.test(text)) continue;
      seen.add(text);
      rows.push({ el, text });
    }
  }
  const row = rows[arg.index];
  if (!row) return null;
  row.el.click();
  return row.text;
}`;

const READ_BODY = `(arg) => {
  const visible = ${FIND_VISIBLE};
  const el = visible(arg.selectors.body);
  if (el) return ((el.innerText || el.textContent || '') + '').trim().slice(0, 4000);
  return (document.body.innerText || '').slice(0, 4000);
}`;

const FIND_TWILIO_MESSAGE = `() => {
  const seen = new Set();
  for (const el of document.querySelectorAll('[data-qa="message"], a.viewLink[data-mail-id]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const text = ((el.innerText || el.textContent || '') + '').trim().replace(/\\s+/g, ' ');
    const parent = el.matches('a') ? (el.closest('.col-box')?.parentElement?.textContent || '') : '';
    const fullText = (text + ' ' + parent).trim().replace(/\\s+/g, ' ');
    if (!fullText || seen.has(fullText)) continue;
    seen.add(fullText);
    const haystack = fullText.toLowerCase();
    if (!/twilio|no-reply@twilio\\.com|verify your email/.test(haystack)) continue;
    const link = el.matches('a[href]') ? el : el.querySelector('a.viewLink[data-mail-id], a[href*="/view/"], a[href*="/message/"]');
    return {
      href: link?.href || '',
      id: link?.getAttribute?.('data-mail-id') || '',
      preview: text.slice(0, 300),
      haystack: fullText,
    };
  }
  return null;
}`;

const CLICK_TWILIO_MESSAGE = `() => {
  for (const el of document.querySelectorAll('[data-qa="message"]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const haystack = ((el.innerText || el.textContent || '') + '').toLowerCase();
    if (/twilio|no-reply@twilio\\.com|verify your email/.test(haystack)) {
      el.click();
      return true;
    }
  }
  return false;
}`;

const READ_CODE_FROM_MESSAGE = `() => {
  const text = (document.body.innerText || '').replace(/\\u00a0/g, ' ');
  const after = text.split(/enter the following code/i)[1] || '';
  const m = after.match(/\\b[A-Z0-9]{4,10}\\b/);
  if (m) return m[0];
  for (const span of document.querySelectorAll('table p span, p span, span')) {
    const value = ((span.textContent || '') + '').trim();
    if (/^[A-Z0-9]{4,10}$/.test(value)) return value;
  }
  return '';
}`;

const FIND_AGODA_MESSAGE = `() => {
  const seen = new Set();
  for (const el of document.querySelectorAll('[data-qa="message"], a.viewLink[data-mail-id], .email-list li, .message-list li, .mail-list .mail-item, [data-testid="email-item"]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const text = ((el.innerText || el.textContent || '') + '').trim().replace(/\\s+/g, ' ');
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const haystack = text.toLowerCase();
    if (!/agoda|otp for agoda|email otp|your email otp/.test(haystack)) continue;
    const link = el.matches('a[href]') ? el : el.querySelector('a.viewLink[data-mail-id], a[href*="/view/"], a[href*="/message/"]');
    return { href: link?.href || '', id: link?.getAttribute?.('data-mail-id') || '', preview: text.slice(0, 300), haystack: text };
  }
  return null;
}`;

const FIND_STRIPE_MESSAGE = `(arg) => {
  const want = (arg && arg.want) || 'any';
  const seen = new Set();
  const matches = [];
  for (const el of document.querySelectorAll('[data-qa="message"], a.viewLink[data-mail-id], .email-list li, .message-list li, .mail-list .mail-item, [data-testid="email-item"]')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const text = ((el.innerText || el.textContent || '') + '').trim().replace(/\\s+/g, ' ');
    if (!text || seen.has(text)) continue;
    seen.add(text);
    const haystack = text.toLowerCase();
    if (!/stripe/.test(haystack)) continue;
    const isVerify = /verify your email|confirm/.test(haystack) && !/verification code|\b\d{3}-\d{3}\b/.test(haystack);
    const isCode = /verification code|your stripe verification code|\b\d{3}-\d{3}\b/.test(haystack);
    const link = el.matches('a[href]') ? el : el.querySelector('a.viewLink[data-mail-id], a[href*="/view/"], a[href*="/message/"]');
    matches.push({ href: link?.href || '', id: link?.getAttribute?.('data-mail-id') || '', preview: text.slice(0, 300), haystack: text, isVerify, isCode });
  }
  if (want === 'verify') return matches.find((m) => m.isVerify) || matches.find((m) => !m.isCode) || null;
  if (want === 'code') return matches.find((m) => m.isCode) || matches.find((m) => !m.isVerify) || null;
  return matches[0] || null;
}`;

const READ_STRIPE_CODE = `(arg) => {
  const DASHES = /[\\u2010\\u2011\\u2012\\u2013\\u2014\\u2015\\u2212]/g;
  const INVISIBLE = /[\\u00ad\\u200b\\u200c\\u200d\\u2060\\ufeff]/g;
  const norm = (v) => (v || '')
    .replace(/\\u00a0/g, ' ')
    .replace(DASHES, '-')
    .replace(INVISIBLE, '')
    .replace(/\\s+/g, ' ')
    .trim();
  const isPlausible = (digits) => /^\\d{6}$/.test(digits) && !/^(\\d)\\1{5}$/.test(digits);
  const format = (digits) => digits.slice(0, 3) + '-' + digits.slice(3, 6);
  const fromDigits = (raw) => {
    const digits = (raw || '').replace(/\\D/g, '');
    return isPlausible(digits) ? format(digits) : '';
  };

  const collectDocs = () => {
    const docs = [document];
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      try {
        const d = frame.contentDocument || frame.contentWindow?.document;
        if (d) docs.push(d);
      } catch {}
    }
    return docs;
  };

  const docs = collectDocs();
  const contentSelectors = [
    '.inbox-data-content-intro',
    '.inbox-data-content',
    '[data-qa="message-body"]',
    '.message__body',
    '.email-content',
    '.mail-content',
    '.message-body',
    '[data-testid="email-body"]',
    'article',
  ];

  const contentScopes = [];
  for (const doc of docs) {
    for (const sel of contentSelectors) {
      for (const el of Array.from(doc.querySelectorAll(sel))) contentScopes.push(el);
    }
  }

  const onMessagePage = /\\/(?:view|message)\\//.test(location.pathname || '') || contentScopes.length > 0;

  // Most precise: find a standalone code element inside the opened message content.
  // Stripe renders the code as a big bold <td><span>096-486</span></td>.
  const extractFromElements = (root) => {
    const els = Array.from(root.querySelectorAll('td, span, p, div, strong, b, font, h1, h2, h3, h4, h5'));
    for (const el of els) {
      const t = norm(el.textContent || '');
      if (!t || t.length > 12) continue;
      const exact = t.match(/^(\\d{3})[\\s-]*(\\d{3})$/);
      if (exact) {
        const code = fromDigits(exact[1] + exact[2]);
        if (code) return code;
      }
    }
    return '';
  };

  // Any dashed code in a block of text ("098-466", "098 466", unicode dashes, soft hyphens).
  const dashedFromText = (text) => {
    const t = norm(text);
    const re = /(?<!\\d)(\\d{3})\\s*-\\s*(\\d{3})(?!\\d)/g;
    let m;
    while ((m = re.exec(t))) {
      const code = fromDigits(m[1] + m[2]);
      if (code) return code;
    }
    return '';
  };

  // Six digits sitting near the words "verification code".
  const nearFromText = (text) => {
    const t = norm(text);
    const m = t.match(/verification code[^0-9]{0,160}(\\d{3})[\\s-]*(\\d{3})(?!\\d)/i)
      || t.match(/verification code[^0-9]{0,160}(\\d{6})(?!\\d)/i);
    return m ? fromDigits(m[1] + (m[2] || '')) : '';
  };

  const readScope = (scope) => {
    if (!scope) return '';
    const exact = extractFromElements(scope);
    if (exact) return exact;
    const texts = [scope.innerText, scope.textContent].map(norm).filter(Boolean);
    // Also scan a tag-stripped copy of the HTML in case the body is shown as source text.
    try {
      texts.push(norm((scope.innerHTML || '').replace(/<[^>]*>/g, ' ')));
    } catch {}
    for (const text of texts) {
      const dashed = dashedFromText(text);
      if (dashed) return dashed;
      const near = nearFromText(text);
      if (near) return near;
    }
    return '';
  };

  // When a message is open, trust only the opened message content.
  if (onMessagePage) {
    for (const scope of contentScopes) {
      const code = readScope(scope);
      if (code) return code;
    }
    const subject = norm((() => {
      for (const doc of docs) {
        const el = doc.querySelector('.user-data-subject h4, .user-data-subject, [class*="subject"]');
        const t = norm(el?.textContent || '');
        if (t) return t;
      }
      return '';
    })());
    if (subject) {
      const code = dashedFromText(subject) || nearFromText(subject);
      if (code) return code;
    }
    for (const doc of docs) {
      const code = readScope(doc.body);
      if (code) return code;
    }
  }

  // Not on the message page: only trust the inbox row preview (strict dashed format).
  return dashedFromText(arg && arg.preview) || '';
}`;

const READ_STRIPE_VERIFY_LINK = `() => {
  const norm = (v) => (v || '').replace(/&amp;/g, '&').replace(/&#38;/g, '&').replace(/&quot;/g, '"').replace(/&#x2F;/g, '/').replace(/&#61;/g, '=').trim();
  const clean = (v) => norm(v).replace(/[)>.,;\"'\\]]+$/, '').trim();
  const isConfirm = (href) => /dashboard\\.stripe\\.com\\/confirm_email/i.test(href) || (/stripe\\.com\\/confirm_email/i.test(href)) || (/stripe\\.com/i.test(href) && /confirm/i.test(href) && /email/i.test(href));

  const collectDocs = () => {
    const docs = [document];
    for (const frame of Array.from(document.querySelectorAll('iframe'))) {
      try {
        const d = frame.contentDocument || frame.contentWindow?.document;
        if (d) docs.push(d);
      } catch {}
    }
    return docs;
  };

  for (const doc of collectDocs()) {
    const anchors = Array.from(doc.querySelectorAll('a[href]'));
    for (const a of anchors) {
      const href = clean(a.getAttribute('href') || a.href || '');
      if (isConfirm(href)) return href;
    }
    for (const a of anchors) {
      const txt = ((a.textContent || '') + '').replace(/\\s+/g, ' ').trim().toLowerCase();
      const href = clean(a.getAttribute('href') || a.href || '');
      if (href && /^https?:/i.test(href) && (/verify/.test(txt) || /confirm/.test(txt)) && /stripe\\.com/.test(href)) return href;
    }

    const scopes = [
      doc.querySelector('.inbox-data-content-intro'),
      doc.querySelector('.inbox-data-content'),
      doc.querySelector('[data-qa="message-body"]'),
      doc.querySelector('.message__body'),
      doc.querySelector('.email-content'),
      doc.querySelector('.mail-content'),
      doc.querySelector('.inbox-data'),
      doc.body,
    ].filter(Boolean);

    for (const scope of scopes) {
      const html = scope.innerHTML || '';
      const text = ((scope.innerText || scope.textContent || '') + '');
      const blob = text + '\\n' + html;
      const patterns = [
        /https?:\\/\\/[^\\s\"'<>]*dashboard\\.stripe\\.com\\/confirm_email[^\\s\"'<>]*/i,
        /https?:\\/\\/[^\\s\"'<>]*stripe\\.com\\/[^\\s\"'<>]*confirm_email[^\\s\"'<>]*/i,
        /https?:\\/\\/dashboard\\.stripe\\.com\\/[^\\s\"'<>]*[?&]t=[^\\s\"'<>]*/i,
        /href=[\"']([^\"']*dashboard\\.stripe\\.com\\/confirm_email[^\"']*)[\"']/i,
        /href=[\"']([^\"']*stripe\\.com[^\"']*confirm_email[^\"']*)[\"']/i,
      ];
      for (const p of patterns) {
        const m = blob.match(p) || html.match(p) || text.match(p);
        if (m) {
          const found = clean(m[1] || m[0]);
          if (found.startsWith('http')) return found;
        }
      }
    }

    // Last resort: scan full document HTML for a Stripe confirm URL.
    const full = doc.documentElement?.outerHTML || doc.body?.innerHTML || '';
    const m = full.match(/https?:\\/\\/[^\\s\"'<>]*dashboard\\.stripe\\.com\\/confirm_email[^\\s\"'<>]*/i)
      || full.match(/https?:\\/\\/[^\\s\"'<>]*stripe\\.com\\/[^\\s\"'<>]*confirm_email[^\\s\"'<>]*/i);
    if (m) {
      const found = clean(m[0]);
      if (found.startsWith('http')) return found;
    }
  }
  return '';
}`;

const READ_AGODA_CODE = `(arg) => {
  const sources = [
    arg?.preview || '',
    arg?.haystack || '',
    document.querySelector('.user-data-subject h4, .user-data-subject, [class*="subject"]')?.textContent || '',
    document.body.innerText || '',
  ].map((v) => (v || '').replace(/\\u00a0/g, ' '));
  for (const text of sources) {
    const m = text.match(/(?:otp[^0-9]{0,20}|is\s*)(\\d{6})\\b/i) || text.match(/\\b(\\d{6})\\b/);
    if (m) return m[1];
  }
  return '';
}`;

export function findOtp(text: string) {
  return text.match(/\b(\d{6})\b/)?.[1]
    ?? text.match(/\b([A-Z0-9]{6})\b/)?.[1]
    ?? text.match(/\b(\d{4,8})\b/)?.[1]
    ?? null;
}

export function findStripeCode(text: string) {
  const normalized = (text || '')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const isPlausible = (digits: string) => /^\d{6}$/.test(digits) && !/^(\d)\1{5}$/.test(digits);

  // Explicit Stripe format: 098-466 (also tolerates unicode dashes and spaces).
  const dashed = /(?<!\d)(\d{3})\s*-\s*(\d{3})(?!\d)/.exec(normalized);
  if (dashed) {
    const digits = dashed[1] + dashed[2];
    if (isPlausible(digits)) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }

  const near = normalized.match(/verification code[^0-9]{0,160}(\d{3})[\s-]*(\d{3})(?!\d)/i)
    ?? normalized.match(/verification code[^0-9]{0,160}(\d{6})(?!\d)/i);
  if (near) {
    const digits = (near[1] + (near[2] || '')).replace(/\D/g, '').slice(0, 6);
    if (isPlausible(digits)) return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }

  // Last resort: only accept a standalone 6-digit token when the message context indicates Stripe code.
  if (/stripe|verification code/i.test(normalized)) {
    const plain = normalized.match(/(?<!\d)(\d{6})(?!\d)/)?.[1];
    if (plain && isPlausible(plain)) return `${plain.slice(0, 3)}-${plain.slice(3)}`;
  }
  return null;
}

export function findStripeVerifyLink(text: string) {
  const normalized = (text || '').replace(/\u00a0/g, ' ');
  const m = normalized.match(/https?:\/\/[^\s"'<>]*dashboard\.stripe\.com\/confirm_email[^\s"'<>]*/i)
    ?? normalized.match(/https?:\/\/[^\s"'<>]*stripe\.com\/[^\s"'<>]*confirm[^\s"'<>]*/i);
  if (!m) return null;
  return m[0].replace(/[)>.,;]+$/, '');
}

export function getUrl() {
  return siteUrl;
}

/** The configured inbox URL. All resets go here; the only other allowed page is an opened message. */
export function setHomeUrl(url: string) {
  homeUrl = url;
  inboxUrl = url;
}

export function getHomeUrl() {
  return homeUrl;
}

/**
 * Only the configured inbox, its opened-message links, and the site root are allowed.
 * temp-mail.org's Delete button generates a new mailbox and then navigates to '/',
 * so that redirect must not be blocked or the new address never renders.
 */
function isAllowedTempUrl(url: string) {
  if (!homeUrl) return true;
  try {
    const target = new URL(url);
    const home = new URL(homeUrl);
    if (target.origin !== home.origin) return false;
    const path = target.pathname.replace(/\/+$/, '') || '/';
    const homePath = home.pathname.replace(/\/+$/, '') || '/';
    return path === homePath || path === '/' || /\/(view|message)\/[^/]+/.test(target.pathname);
  } catch {
    return false;
  }
}

function isAbortError(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ERR_ABORTED';
}

async function loadWithRetry(wc: Electron.WebContents, url: string) {
  let lastError: unknown;
  for (let attempt = 0; attempt <= LOAD_RETRIES; attempt++) {
    try {
      await wc.loadURL(url);
      return;
    } catch (error) {
      if (isAbortError(error)) return;
      lastError = error;
      if (attempt < LOAD_RETRIES) await sleep(LOAD_RETRY_DELAY_MS * (attempt + 1));
    }
  }
  throw lastError;
}

export async function openSite(url: string) {
  if (!url) throw new Error('Temp mail URL is not configured');
  if (!isAllowedTempUrl(url)) throw new Error('Temp mail: only the inbox and opened messages are allowed');
  const current = await ensureView();
  if (current.webContents.getURL() !== url && siteUrl !== url) {
    await loadWithRetry(current.webContents, url);
  }
  siteUrl = url;
  if (!/\/(view|message)\//.test(url)) {
    inboxUrl = url;
    if (!homeUrl) homeUrl = url;
  }
  return current;
}

export async function attach(url?: string, nextTop?: number) {
  const current = await openSite(url || siteUrl || homeUrl);
  if (nextTop !== undefined) top = nextTop;
  if (win && !attached) {
    win.contentView.addChildView(current);
    attached = true;
  }
  updateBounds();
}

export function setTop(nextTop: number) {
  top = nextTop;
  updateBounds();
}

export function detach() {
  if (view && win && attached) {
    win.contentView.removeChildView(view);
    attached = false;
  }
}

export function isAttached() {
  return attached;
}

/** Destroys the current view and its session; the next attach gets an empty browser profile. */
export async function resetSession() {
  if (view && win && attached) win.contentView.removeChildView(view);
  attached = false;
  stopWaits();
  const old = view;
  view = null;
  siteUrl = '';
  inboxUrl = homeUrl;
  loadFailures = 0;
  sessionId += 1;
  old?.webContents.close();
  resetStop();
}

export async function navigate(url: string) {
  return openSite(url);
}

// History buttons are intentionally not wired to the temp-mail view: going back could
// restore a blocked page. The inbox is always reached through openSite(home).
export function reload() {
  if (homeUrl) void openSite(homeUrl);
  else view?.webContents.reload();
}

/** Prefer the address field; only fall back to page text if the field is not ready. */
export async function readAddress() {
  const input = (await run<string>(READ_INPUT_ADDRESS, { selectors: SELECTORS })).trim();
  if (input) return input;
  return (await run<string>(READ_ADDRESS, { selectors: SELECTORS })).trim();
}

export async function readInputAddress() {
  return (await run<string>(READ_INPUT_ADDRESS, { selectors: SELECTORS })).trim();
}

async function waitForInputAddress(timeoutMs: number, differentFrom = '') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('Stopped');
    const address = await readInputAddress().catch(() => '');
    if (address && address !== differentFrom) return address;
    await sleep(300);
  }
  return '';
}

async function settleOnHome(address: string) {
  const home = homeUrl || inboxUrl || siteUrl;
  if (home && siteUrl !== home) await openSite(home).catch(() => {});
  return address;
}

/**
 * Deletes the current temp-mail address and polls until a genuinely new one appears.
 * temp-mail.org's Delete handler creates a new mailbox, then sets location.href = '/',
 * so the navigation guard must allow the root path for the new address to render.
 */
export async function freshAddress(previous = '', timeoutMs = 30_000) {
  if (stopRequested) throw new Error('Stopped');
  const started = Date.now();
  const home = homeUrl || inboxUrl || siteUrl;
  await openSite(home);

  // Wait for the real field to populate; a caller-supplied value may be stale page text.
  const before = await waitForInputAddress(Math.min(timeoutMs, 15_000));
  const baseline = before || previous;
  if (!baseline) throw new Error('Temp mail: address not found');
  console.log('[temp-mail] address before delete:', baseline, 'url:', siteUrl);

  // A reload can already have generated a new address before we click Delete.
  if (before && previous && before !== previous) return settleOnHome(before);

  let clicked = await run<boolean>(CLICK_ACTION, {
    selectors: ['#click-to-delete', ...SELECTORS.delete],
    text: ['delete this address', 'delete'],
  }).catch(() => false);
  if (!clicked) {
    await sleep(400);
    clicked = await run<boolean>(CLICK_ACTION, {
      selectors: ['#click-to-delete', ...SELECTORS.delete],
      text: ['delete this address', 'delete'],
    }).catch(() => false);
  }
  if (!clicked) throw new Error('Temp mail: delete button not found');
  console.log('[temp-mail] clicked delete, waiting for new address');

  const remaining = timeoutMs - (Date.now() - started);
  const next = remaining > 0
    ? await waitForInputAddress(remaining, baseline)
    : '';
  if (!next) throw new Error('Temp mail: timed out waiting for a new email address');
  console.log('[temp-mail] new address:', next, 'url:', siteUrl);
  return settleOnHome(next);
}

export async function copyAddress() {
  await waitForInputAddress(15_000);
  await run<boolean>(CLICK_ACTION, { selectors: SELECTORS.copy, text: ['copy'] }).catch(() => false);
  const address = await readAddress();
  if (!address) throw new Error('Temp mail: address not found');
  return address;
}

export async function regenerate() {
  const clicked = await run<boolean>(CLICK_ACTION, {
    selectors: SELECTORS.regenerate,
    text: ['generate', 'new email', 'new address', 'change'],
  }).catch(() => false);
  if (!clicked) reload();
  await sleep(700);
  return copyAddress();
}

export async function listMessages() {
  const rows = await run<string[]>(LIST_MESSAGES, { selectors: SELECTORS });
  return rows.map((preview) => ({
    subject: preview.split(' ')[0].slice(0, 160),
    preview,
    code: findOtp(preview),
  }));
}

export async function openMessage(index: number) {
  const preview = await run<string | null>(CLICK_MESSAGE, { selectors: SELECTORS, index });
  if (!preview) throw new Error(`Temp mail: message ${index} not found`);
  await sleep(300);
  const body = await run<string>(READ_BODY, { selectors: SELECTORS });
  return {
    subject: preview.split(' ')[0].slice(0, 160),
    preview,
    body,
    code: findOtp(`${preview}\n${body}`),
  };
}

async function findCode() {
  const messages = await listMessages();
  for (let i = 0; i < messages.length; i++) {
    if (messages[i].code) return { code: messages[i].code!, message: messages[i] };
    const opened = await openMessage(i).catch(() => null);
    if (opened?.code) return { code: opened.code, message: opened };
  }
  return null;
}

/** Clicks temp-mail.org's Delete button and waits until a new address is available. */
export async function deleteAddress() {
  return freshAddress();
}

/** Polls the inbox, opens the Twilio verification mail, reads its code, then returns to the inbox. */
export async function waitForTwilioCode(timeoutMs = 180_000) {
  if (stopRequested) throw new Error('Stopped');
  const signal = stopSignal;
  const inbox = homeUrl || inboxUrl || siteUrl;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('Stopped');
    const found = await Promise.race([
      run<{ href: string; id: string; preview: string; haystack: string } | null>(FIND_TWILIO_MESSAGE).catch(() => null),
      signal.promise.then(() => STOP),
    ]);
    if (found && 'stopped' in found) throw new Error('Stopped');

    if (found) {
      const inlineMatch = (found.haystack || '').match(/enter the following code\s*[:\s]*([A-Z0-9]{4,10})\b/i);
      if (inlineMatch) {
        return { code: inlineMatch[1], message: { subject: 'Verify your Email', preview: found.preview, body: found.haystack } };
      }
      if (found.href) {
        await openSite(found.href);
        await sleep(700);
        const code = await run<string>(READ_CODE_FROM_MESSAGE).catch(() => '');
        await openSite(inbox);
        await sleep(400);
        if (code) {
          return { code, message: { subject: 'Verify your Email', preview: found.preview, body: '' } };
        }
      } else if (await run<boolean>(CLICK_TWILIO_MESSAGE).catch(() => false)) {
        await sleep(900);
        const code = await run<string>(READ_CODE_FROM_MESSAGE).catch(() => '');
        await openSite(inbox).catch(() => {});
        await sleep(400);
        if (code) {
          return { code, message: { subject: 'Verify your Email', preview: found.preview, body: '' } };
        }
      }
    }
    await sleep(1500);
  }
  throw new Error('Temp mail: verification code timeout');
}

/** Polls the inbox for an Agoda OTP mail, reads the 6-digit code from subject/body, then returns to inbox. */
export async function waitForAgodaCode(timeoutMs = 180_000) {
  if (stopRequested) throw new Error('Stopped');
  const signal = stopSignal;
  const inbox = homeUrl || inboxUrl || siteUrl;
  const deadline = Date.now() + timeoutMs;

  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('Stopped');
    const found = await Promise.race([
      run<{ href: string; id: string; preview: string; haystack: string } | null>(FIND_AGODA_MESSAGE).catch(() => null),
      signal.promise.then(() => STOP),
    ]);
    if (found && 'stopped' in found) throw new Error('Stopped');

    if (found) {
      let code = await run<string>(READ_AGODA_CODE, { preview: found.preview, haystack: found.haystack }).catch(() => '');
      if (!code && found.href) {
        await openSite(found.href);
        await sleep(700);
        code = await run<string>(READ_AGODA_CODE, { preview: found.preview, haystack: found.haystack }).catch(() => '');
        await openSite(inbox).catch(() => {});
        await sleep(400);
      }
      if (code) {
        return { code, message: { subject: 'Agoda OTP', preview: found.preview, body: found.haystack || '' } };
      }
      if (siteUrl !== inbox) {
        await openSite(inbox).catch(() => {});
        await sleep(300);
      }
    }
    await sleep(1500);
  }
  throw new Error('Temp mail: Agoda OTP timeout');
}

/** Polls for a Stripe verification-code email (e.g. 098-466) and returns the code. */
export async function waitForStripeCode(timeoutMs = 180_000) {
  if (stopRequested) throw new Error('Stopped');
  const signal = stopSignal;
  const inbox = homeUrl || inboxUrl || siteUrl;
  const deadline = Date.now() + timeoutMs;

  const isPlausibleStripeCode = (code: string) => {
    const digits = (code || '').replace(/\D/g, '');
    if (digits.length !== 6) return false;
    if (/^(\d)\1{5}$/.test(digits)) return false; // reject 000000, 111111, etc.
    return true;
  };

  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('Stopped');
    const found = await Promise.race([
      run<{ href: string; id: string; preview: string; haystack: string; isVerify?: boolean; isCode?: boolean } | null>(FIND_STRIPE_MESSAGE, { want: 'code' }).catch(() => null),
      signal.promise.then(() => STOP),
    ]);
    if (found && 'stopped' in found) throw new Error('Stopped');

    if (found) {
      let code = '';
      if (found.href) {
        // Always open the message first. The code is in the opened email body.
        await openSite(found.href);
        await sleep(1200);

        // Ensure the message view is actually open; retry navigation once if needed.
        let opened = await run<boolean>(`() => /\\/view\\//.test(location.pathname || '') || !!document.querySelector('.inbox-data-content, .inbox-data-content-intro, [data-qa="message-body"]')`).catch(() => false);
        if (!opened) {
          await sleep(1000);
          opened = await run<boolean>(`() => /\\/view\\//.test(location.pathname || '') || !!document.querySelector('.inbox-data-content, .inbox-data-content-intro, [data-qa="message-body"]')`).catch(() => false);
        }
        if (!opened) {
          await openSite(found.href).catch(() => {});
          await sleep(1200);
        }

        // Poll a few times while the message body renders.
        for (let attempt = 0; attempt < 6 && !code; attempt++) {
          if (stopRequested) throw new Error('Stopped');
          code = await run<string>(READ_STRIPE_CODE, { preview: found.preview, haystack: found.haystack }).catch(() => '');
          if (code && isPlausibleStripeCode(code)) break;
          code = '';
          await sleep(700);
        }

        if (!code) {
          // Fallback: read opened-message text in Node and parse with tolerant regex.
          const snapshot = await run<{ text: string; href: string; onMessage: boolean }>(`() => {
            const scopes = [
              document.querySelector('.inbox-data-content-intro'),
              document.querySelector('.inbox-data-content'),
              document.querySelector('[data-qa="message-body"]'),
              document.querySelector('.message__body'),
              document.querySelector('.email-content'),
              document.querySelector('.mail-content'),
              document.querySelector('.message-body'),
              document.querySelector('[data-testid="email-body"]'),
              document.querySelector('article'),
            ].filter(Boolean);
            const text = scopes.map((el) => (el.innerText || el.textContent || '')).join('\\n');
            return {
              text: (text || '').slice(0, 30000),
              href: location.href || '',
              onMessage: /\\/view\\//.test(location.pathname || '') || scopes.length > 0,
            };
          }`).catch(() => ({ text: '', href: '', onMessage: false }));

          if (snapshot.onMessage) {
            const candidate = findStripeCode(snapshot.text) || '';
            if (isPlausibleStripeCode(candidate)) code = candidate;
          }

          if (!code) {
            console.warn('[temp-mail] Stripe code not found after opening message', {
              href: found.href,
              currentHref: snapshot.href,
              onMessage: snapshot.onMessage,
              preview: (found.preview || '').slice(0, 160),
              textSample: (snapshot.text || '').replace(/\s+/g, ' ').slice(0, 280),
            });
          }
        }

        await openSite(inbox).catch(() => {});
        await sleep(400);
      } else {
        // No direct link available; try safe extraction from preview/haystack only (strict pattern).
        const candidate = findStripeCode(`${found.preview || ''}\n${found.haystack || ''}`) || '';
        if (isPlausibleStripeCode(candidate)) code = candidate;
      }

      if (code && isPlausibleStripeCode(code)) {
        return { code, message: { subject: 'Stripe verification code', preview: found.preview, body: found.haystack || '' } };
      }
      if (siteUrl !== inbox) {
        await openSite(inbox).catch(() => {});
        await sleep(300);
      }
    }
    await sleep(1500);
  }
  throw new Error('Temp mail: Stripe verification code timeout');
}

/** Polls for a Stripe "Verify your email" mail and returns the confirm link. */
export async function waitForStripeVerifyLink(timeoutMs = 180_000) {
  if (stopRequested) throw new Error('Stopped');
  const signal = stopSignal;
  const inbox = homeUrl || inboxUrl || siteUrl;
  const deadline = Date.now() + timeoutMs;

  const normalize = (v: string) => (v || '')
    .replace(/&amp;/g, '&')
    .replace(/&#38;/g, '&')
    .replace(/&#x2F;/g, '/')
    .replace(/&#61;/g, '=')
    .replace(/&quot;/g, '"')
    .replace(/[)>.,;"'\]]+$/, '')
    .trim();

  const extractFromHtml = (html: string) => {
    const src = (html || '').replace(/&amp;/g, '&').replace(/&#38;/g, '&').replace(/&#x2F;/g, '/').replace(/&#61;/g, '=').replace(/&quot;/g, '"');
    const patterns = [
      /https?:\/\/[^\s"'<>]*dashboard\.stripe\.com\/confirm_email[^\s"'<>]*/i,
      /https?:\/\/[^\s"'<>]*stripe\.com\/[^\s"'<>]*confirm_email[^\s"'<>]*/i,
      /https?:\/\/dashboard\.stripe\.com\/[^\s"'<>]*[?&]t=[^\s"'<>]*/i,
      /href=["']([^"']*dashboard\.stripe\.com\/confirm_email[^"']*)["']/i,
      /href=["']([^"']*stripe\.com[^"']*confirm_email[^"']*)["']/i,
    ];
    for (const p of patterns) {
      const m = src.match(p);
      if (m) {
        const found = normalize(m[1] || m[0]);
        if (found.startsWith('http')) return found;
      }
    }
    return '';
  };

  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('Stopped');
    const found = await Promise.race([
      run<{ href: string; id: string; preview: string; haystack: string; isVerify?: boolean; isCode?: boolean } | null>(FIND_STRIPE_MESSAGE, { want: 'verify' }).catch(() => null),
      signal.promise.then(() => STOP),
    ]);
    if (found && 'stopped' in found) throw new Error('Stopped');

    if (found) {
      const inline = (found.haystack || '').match(/https?:\/\/[^\s"'<>]*dashboard\.stripe\.com\/confirm_email[^\s"'<>]*/i)?.[0]
        || (found.haystack || '').match(/https?:\/\/[^\s"'<>]*stripe\.com\/[^\s"'<>]*confirm_email[^\s"'<>]*/i)?.[0]
        || (found.preview || '').match(/https?:\/\/[^\s"'<>]*dashboard\.stripe\.com\/confirm_email[^\s"'<>]*/i)?.[0]
        || '';
      if (inline) return { url: normalize(inline), message: { subject: 'Verify your email', preview: found.preview, body: found.haystack || '' } };

      let opened = false;
      if (found.href) {
        await openSite(found.href);
        opened = true;
      } else {
        opened = await run<boolean>(`(arg) => {
          const want = (arg && arg.want) || 'verify';
          const rows = Array.from(document.querySelectorAll('[data-qa="message"], a.viewLink[data-mail-id], .email-list li, .message-list li, .mail-list .mail-item, [data-testid="email-item"]'));
          for (const el of rows) {
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            const text = ((el.innerText || el.textContent || '') + '').replace(/\\s+/g, ' ').trim().toLowerCase();
            if (!/stripe/.test(text)) continue;
            const isVerify = /verify your email|confirm/.test(text) && !/verification code|\\b\\d{3}-\\d{3}\\b/.test(text);
            const isCode = /verification code|your stripe verification code|\\b\\d{3}-\\d{3}\\b/.test(text);
            const ok = want === 'verify' ? (isVerify || !isCode) : (isCode || !isVerify);
            if (!ok) continue;
            const link = el.matches('a[href]') ? el : (el.querySelector('a.viewLink[data-mail-id], a[href*="/view/"], a[href*="/message/"]') || el);
            link.click();
            return true;
          }
          return false;
        }`, { want: 'verify' }).catch(() => false);
      }

      if (opened) {
        await sleep(1200);
        let url = normalize(await run<string>(READ_STRIPE_VERIFY_LINK).catch(() => ''));
        if (!url) {
          const start = Date.now();
          while (Date.now() - start < 12_000) {
            if (stopRequested) throw new Error('Stopped');
            url = normalize(await run<string>(READ_STRIPE_VERIFY_LINK).catch(() => ''));
            if (!url) {
              const html = await run<string>('() => document.documentElement?.outerHTML || document.body?.innerHTML || ""').catch(() => '');
              url = extractFromHtml(html);
            }
            if (url) break;
            await sleep(500);
          }
        }
        if (!url) {
          const html = await run<string>('() => document.documentElement?.outerHTML || document.body?.innerHTML || ""').catch(() => '');
          url = extractFromHtml(html);
          if (!url) {
            const debug = await run<{ hrefs: string[]; hasIntro: boolean; title: string; bodyText: string }>(`() => {
              const hrefs = Array.from(document.querySelectorAll('a[href]'))
                .map((a) => (a.getAttribute('href') || a.href || '').trim())
                .filter((h) => /stripe|confirm/i.test(h))
                .slice(0, 20);
              return {
                hrefs,
                hasIntro: !!document.querySelector('.inbox-data-content-intro'),
                title: (document.querySelector('.user-data-subject')?.textContent || '').replace(/\\s+/g, ' ').trim().slice(0, 120),
                bodyText: (document.querySelector('.inbox-data-content-intro')?.textContent || document.body?.innerText || '').replace(/\\s+/g, ' ').trim().slice(0, 200),
              };
            }`).catch(() => null);
            console.warn('[temp-mail] Stripe verify link not found after opening message', {
              openedHref: found.href || '',
              preview: (found.preview || '').slice(0, 120),
              debug,
            });
          }
        }
        await openSite(inbox).catch(() => {});
        await sleep(400);
        if (url) return { url, message: { subject: 'Verify your email', preview: found.preview, body: '' } };
      }

      if (siteUrl !== inbox) {
        await openSite(inbox).catch(() => {});
        await sleep(300);
      }
    }
    await sleep(1500);
  }
  throw new Error('Temp mail: Stripe verify-email link timeout');
}

export async function waitForCode(timeoutMs = 180_000) {
  if (stopRequested) throw new Error('Stopped');
  const signal = stopSignal;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (stopRequested) throw new Error('Stopped');
    const found = await Promise.race([
      findCode().catch(() => null),
      signal.promise.then(() => STOP),
    ]);
    if (found && 'stopped' in found) throw new Error('Stopped');
    if (found) return found;
    await sleep(2000);
  }
  throw new Error('Temp mail: OTP timeout');
}
