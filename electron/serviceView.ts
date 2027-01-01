import type { BrowserWindow } from 'electron';
import { WebContentsView } from 'electron';
import { registerBrowserWebContents } from './browserEnvironment';

let win: BrowserWindow | null = null;
let view: WebContentsView | null = null;
let attached = false;
let top = 120;
let siteUrl = '';
let startUrl = '';
let sessionId = 0;
let loadFailures = 0;
const MAX_AUTO_RELOADS = 2;
const DESKTOP_LAYOUT_WIDTH = 1280;
const MIN_DESKTOP_ZOOM = 0.25;

export function setMainWindow(window: BrowserWindow) {
  win = window;
}

export function getUrl() {
  return siteUrl;
}

export function getStartUrl() {
  return startUrl;
}

export function updateBounds() {
  if (!view || !win) return;
  const [width, height] = win.getContentSize();
  view.setBounds({ x: 0, y: top, width, height: Math.max(height - top, 0) });
  applyDesktopLayout(width);
}

function applyDesktopLayout(availableWidth: number) {
  if (!view || view.webContents.isDestroyed() || availableWidth <= 0) return;
  // Zoom out when the embedded pane is narrow so the page keeps a desktop-sized
  // CSS viewport instead of switching to a mobile responsive layout.
  const factor = Math.max(MIN_DESKTOP_ZOOM, Math.min(1, availableWidth / DESKTOP_LAYOUT_WIDTH));
  if (Math.abs(view.webContents.getZoomFactor() - factor) > 0.01) {
    view.webContents.setZoomFactor(factor);
  }
}

async function ensureView() {
  if (!view) {
    // A fresh in-memory partition per reset behaves like a brand-new browser profile.
    view = new WebContentsView({ webPreferences: { sandbox: true, partition: `automation-browser-${sessionId}`, disableBlinkFeatures: 'WebAuthentication,WebAuthenticationConditionalUI' } });
    registerBrowserWebContents(view.webContents);
    if (win) updateBounds();
    const track = (_e: Electron.Event, url: string) => {
      siteUrl = url;
      win?.webContents.send('serviceSite:url', url);
    };
    view.webContents.on('did-navigate', track);
    view.webContents.on('did-navigate-in-page', track);
    view.webContents.on('did-finish-load', () => {
      loadFailures = 0;
    });
    view.webContents.on('did-fail-load', (_e, code, _desc, url, isMainFrame) => {
      if (!isMainFrame || code === -3 || !view) return; // -3 = ERR_ABORTED
      if (loadFailures >= MAX_AUTO_RELOADS) return;
      const target = url && /^https?:/i.test(url) ? url : siteUrl || startUrl;
      if (!target) return;
      loadFailures += 1;
      const delay = LOAD_RETRY_DELAY_MS * loadFailures;
      console.warn(`[service-view] load failed (${code}) for ${url}; retry ${loadFailures}/${MAX_AUTO_RELOADS} in ${delay}ms`);
      setTimeout(() => {
        if (!view) return;
        void view.webContents.loadURL(target).catch((err) => {
          console.warn('[service-view] auto-reload failed', err);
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

/** Loads a URL without attaching the view. Used by the automation engine. */
export async function openSite(url: string) {
  if (!url) throw new Error('Service URL is not configured');
  const current = await ensureView();
  const currentUrl = current.webContents.getURL();
  if (currentUrl === url || siteUrl === url) return current;
  await loadWithRetry(current.webContents, url);
  siteUrl = url;
  return current;
}

/** Always reloads a URL, even when the view already reports it as current. */
export async function reloadSite(url: string) {
  if (!url) throw new Error('Service URL is not configured');
  const current = await ensureView();
  await loadWithRetry(current.webContents, url);
  siteUrl = url;
  win?.webContents.send('serviceSite:url', url);
  return current;
}

export async function attach(url?: string, nextTop?: number) {
  const current = await openSite(url || siteUrl || startUrl);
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
  const old = view;
  view = null;
  siteUrl = '';
  loadFailures = 0;
  sessionId += 1;
  old?.webContents.close();
}

export async function navigate(url: string) {
  // Manual navigation stays on the configured service entry page; the adapter may still
  // move through its own internal pages while the automation is running.
  if (startUrl && url !== startUrl) throw new Error('Service: only the configured start URL is allowed');
  await openSite(url);
}

export function back() { void view?.webContents.goBack(); }
export function forward() { void view?.webContents.goForward(); }
export function reload() { view?.webContents.reload(); }

export async function evaluate<T>(fn: string, arg?: unknown): Promise<T> {
  const current = await ensureView();
  return current.webContents.executeJavaScript(`(${fn})(${JSON.stringify(arg ?? null)})`, true) as Promise<T>;
}

export function rememberStartUrl(url: string) {
  startUrl = url;
}

export async function reset() {
  if (!startUrl) return;
  // Always reload: the form may still be on the start URL after an in-page navigation.
  await reloadSite(startUrl);
}
