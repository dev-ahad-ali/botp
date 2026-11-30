import type { Session, WebContents } from 'electron';

export type BrowserEnvironment = {
  timezoneId?: string;
  locale?: string;
  geolocation?: { latitude: number; longitude: number };
  proxyRules?: string;
  webrtcGuard?: boolean;
};

/**
 * Shared browser-environment state for every embedded view.
 *
 * All three views use the same in-memory Electron partition, so a session-level
 * proxy/permission setting applies to all of them. The CDP emulation calls are
 * applied per webContents but driven from this one shared configuration.
 */
const views = new Set<WebContents>();
const attachedDebugger = new WeakSet<WebContents>();
const configuredSessions = new WeakSet<Session>();
const proxyState = new Map<Session, string>();

let current: BrowserEnvironment = {};

const warn = (message: string, error?: unknown) => {
  const detail = error instanceof Error ? error.message : error ? String(error) : '';
  console.warn(`[browser-env] ${message}${detail ? `: ${detail}` : ''}`);
};

async function send(wc: WebContents, method: string, params: Record<string, unknown>) {
  try {
    await wc.debugger.sendCommand(method, params);
  } catch (error) {
    warn(`${method} failed`, error);
  }
}

async function applyToWebContents(wc: WebContents, env: BrowserEnvironment) {
  if (wc.isDestroyed()) return;
  try {
    if (!wc.debugger.isAttached()) {
      wc.debugger.attach('1.3');
      attachedDebugger.add(wc);
    }
  } catch (error) {
    warn('debugger attach failed', error);
    return;
  }

  if (env.timezoneId) {
    await send(wc, 'Emulation.setTimezoneOverride', { timezoneId: env.timezoneId });
  } else {
    await send(wc, 'Emulation.clearTimezoneOverride', {});
  }

  if (env.locale) {
    await send(wc, 'Emulation.setLocaleOverride', { locale: env.locale });
    await send(wc, 'Network.setUserAgentOverride', { acceptLanguage: env.locale });
  } else {
    await send(wc, 'Emulation.setLocaleOverride', { locale: '' });
    await send(wc, 'Network.setUserAgentOverride', { acceptLanguage: '' });
  }

  if (env.geolocation) {
    await send(wc, 'Emulation.setGeolocationOverride', {
      latitude: env.geolocation.latitude,
      longitude: env.geolocation.longitude,
      accuracy: 100,
    });
  } else {
    await send(wc, 'Emulation.clearGeolocationOverride', {});
  }

  await send(wc, 'Network.setWebRTCIPHandlingPolicy', {
    policy: env.webrtcGuard ? 'disable_non_proxied_udp' : 'default',
  });
}

function configurePermissions(session: Session) {
  if (configuredSessions.has(session)) return;
  configuredSessions.add(session);

  const allowsGeolocation = () => !!current.geolocation;
  session.setPermissionRequestHandler((_wc, permission, callback) => {
    if (permission === 'geolocation' || permission === 'geolocation-approximate') {
      callback(allowsGeolocation());
      return;
    }
    callback(true);
  });
}

async function applyToSession(session: Session, env: BrowserEnvironment) {
  configurePermissions(session);

  const wanted = env.proxyRules || '';
  if (proxyState.get(session) === wanted) return;
  try {
    if (wanted) {
      await session.setProxy({ mode: 'fixed_servers', proxyRules: wanted });
    } else {
      await session.setProxy({ mode: 'direct' });
    }
    proxyState.set(session, wanted);
  } catch (error) {
    warn('proxy configuration failed', error);
  }
}

/** Called by each embedded view as soon as its WebContentsView is created. */
export function registerBrowserWebContents(wc: WebContents) {
  if (views.has(wc)) return;
  views.add(wc);
  wc.once('destroyed', () => {
    views.delete(wc);
    if (attachedDebugger.has(wc)) {
      attachedDebugger.delete(wc);
      try { if (wc.debugger.isAttached()) wc.debugger.detach(); } catch { /* already gone */ }
    }
  });

  // A view may be created before the first number is fetched. Applying now makes
  // a stored environment effective immediately once the page loads.
  void Promise.all([applyToWebContents(wc, current), applyToSession(wc.session, current)]);
}

/** Applies a new environment to all currently existing embedded views. */
export async function applyBrowserEnvironment(env: BrowserEnvironment) {
  current = env;
  const contents = [...views].filter((wc) => !wc.isDestroyed());
  await Promise.all(contents.map((wc) => applyToWebContents(wc, env)));
  const sessions = new Set(contents.map((wc) => wc.session));
  await Promise.all([...sessions].map((session) => applyToSession(session, env)));
}

/** Reapplies the last environment after a browser reset creates new views/sessions. */
export async function reapplyBrowserEnvironment() {
  await applyBrowserEnvironment(current);
}
