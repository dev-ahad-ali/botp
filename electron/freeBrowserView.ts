import type { BrowserWindow } from 'electron';
import { WebContentsView } from 'electron';
import { registerBrowserWebContents } from './browserEnvironment';

let win: BrowserWindow | null = null;
let view: WebContentsView | null = null;
let attached = false;
let top = 190;
let home = 'https://www.google.com';
let sessionId = 0;
let loadFailures = 0;
const MAX_AUTO_RELOADS = 2;

export function setMainWindow(window: BrowserWindow) {
  win = window;
}

export function getUrl() {
  return view?.webContents.getURL() || '';
}

export function getHomeUrl() {
  return home;
}

export function updateBounds() {
  if (!view || !win) return;
  const [width, height] = win.getContentSize();
  view.setBounds({ x: 0, y: top, width, height: Math.max(height - top, 0) });
}

async function ensureView() {
  if (!view) {
    // A fresh in-memory partition per reset behaves like a brand-new browser profile.
    view = new WebContentsView({ webPreferences: { sandbox: true, partition: `automation-browser-${sessionId}`, disableBlinkFeatures: 'WebAuthentication,WebAuthenticationConditionalUI' } });
    registerBrowserWebContents(view.webContents);
    view.webContents.on('did-navigate', (_e, url) => win?.webContents.send('freeBrowser:url', url));
    view.webContents.on('did-navigate-in-page', (_e, url) => win?.webContents.send('freeBrowser:url', url));
    view.webContents.on('did-finish-load', () => {
      loadFailures = 0;
    });
    view.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || !view) return;
      if (loadFailures >= MAX_AUTO_RELOADS) return;
      const target = url && /^https?:/i.test(url) ? url : view.webContents.getURL() || home;
      if (!target) return;
      loadFailures += 1;
      const delay = LOAD_RETRY_DELAY_MS * loadFailures;
      console.warn(`[free-browser] load failed (${code}) for ${url}; retry ${loadFailures}/${MAX_AUTO_RELOADS} in ${delay}ms`);
      setTimeout(() => {
        if (!view) return;
        void loadWithRetry(view.webContents, target).catch((err) => {
          console.warn('[free-browser] auto-reload failed', err);
        });
      }, delay);
    });
  }
  return view;
}

const LOAD_RETRIES = 2;
const LOAD_RETRY_DELAY_MS = 2_000;
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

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
  if (!url) throw new Error('Free browser URL is not configured');
  const current = await ensureView();
  if (current.webContents.getURL() !== url) {
    await loadWithRetry(current.webContents, url);
  }
  return current;
}

export async function attach(url?: string, nextTop?: number) {
  const current = await openSite(url || home);
  if (nextTop !== undefined) top = nextTop;
  if (win && !attached) {
    win.contentView.addChildView(current);
    attached = true;
  }
  updateBounds();
  return current.webContents.getURL();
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
  const old = view;
  view = null;
  loadFailures = 0;
  sessionId += 1;
  old?.webContents.close();
}

export async function navigate(url: string) {
  await openSite(url);
}

export function back() { void view?.webContents.goBack(); }
export function forward() { void view?.webContents.goForward(); }
export function reload() { view?.webContents.reload(); }
