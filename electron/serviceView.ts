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
}

async function ensureView() {
  if (!view) {
    // A fresh in-memory partition per reset behaves like a brand-new browser profile.
    view = new WebContentsView({ webPreferences: { sandbox: true, partition: `automation-browser-${sessionId}` } });
    registerBrowserWebContents(view.webContents);
    const track = (_e: Electron.Event, url: string) => {
      siteUrl = url;
      win?.webContents.send('serviceSite:url', url);
    };
    view.webContents.on('did-navigate', track);
    view.webContents.on('did-navigate-in-page', track);
  }
  return view;
}

function isAbortError(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code?: string }).code === 'ERR_ABORTED';
}

/** Loads a URL without attaching the view. Used by the automation engine. */
export async function openSite(url: string) {
  if (!url) throw new Error('Service URL is not configured');
  const current = await ensureView();
  const currentUrl = current.webContents.getURL();
  if (currentUrl === url || siteUrl === url) return current;
  try {
    await current.webContents.loadURL(url);
  } catch (error) {
    // Redirects or a superseding navigation can abort an in-flight load.
    if (!isAbortError(error)) throw error;
  }
  siteUrl = url;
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
  const current = await ensureView();
  // Always reload: the form may still be on the start URL after an in-page navigation.
  try {
    await current.webContents.loadURL(startUrl);
  } catch (error) {
    if (!isAbortError(error)) throw error;
  }
  siteUrl = startUrl;
  win?.webContents.send('serviceSite:url', startUrl);
}
