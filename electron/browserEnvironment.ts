import { app, type Session, type WebContents } from 'electron';

export type BrowserEnvironment = {
  timezoneId?: string;
  locale?: string;
  geolocation?: { latitude: number; longitude: number };
  proxyRules?: string;
  proxyCredentials?: { username: string; password: string };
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
const proxyCredentialsBySession = new WeakMap<Session, { username: string; password: string }>();

let current: BrowserEnvironment = {};
let proxyLoginConfigured = false;

const warn = (message: string, error?: unknown) => {
  const detail = error instanceof Error ? error.message : error ? String(error) : '';
  console.warn(`[browser-env] ${message}${detail ? `: ${detail}` : ''}`);
};

async function send(wc: WebContents, method: string, params: Record<string, unknown>, warnOnError = true) {
  try {
    await wc.debugger.sendCommand(method, params);
  } catch (error) {
    if (warnOnError) warn(`${method} failed`, error);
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

  // Some CDP commands are not available on all Electron/Chromium versions or
  // require specific parameters. Use supported fallbacks and only warn for real failures.
  await send(wc, 'Emulation.setTimezoneOverride', { timezoneId: env.timezoneId || '' });

  await send(wc, 'Emulation.setLocaleOverride', { locale: env.locale || '' });
  if (env.locale) {
    await send(wc, 'Network.setUserAgentOverride', { userAgent: wc.getUserAgent(), acceptLanguage: env.locale });
  } else {
    await send(wc, 'Network.setUserAgentOverride', { userAgent: wc.getUserAgent() });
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

  // Best-effort only; many Chromium builds do not expose this CDP command.
  await send(wc, 'Browser.setWebRTCIPHandlingPolicy', {
    policy: env.webrtcGuard ? 'disable_non_proxied_udp' : 'default',
  }, false);
}

function configureProxyAuth() {
  if (proxyLoginConfigured) return;
  proxyLoginConfigured = true;
  // Chromium cannot parse proxy credentials embedded in proxyRules for all proxy
  // types. Handle them via the app-level login event so socks5/http auth works.
  app.on('login', (event, webContents, _details, authInfo, callback) => {
    if (!authInfo.isProxy) return;
    const session = webContents?.session;
    const creds = (session && proxyCredentialsBySession.get(session)) || current.proxyCredentials;
    if (!creds) return;
    event.preventDefault();
    callback(creds.username, creds.password);
  });
}

const WEBAUTHN_BLOCK_SCRIPT = `(() => {
  try {
    const block = async () => { throw new DOMException('The operation either timed out or was not allowed.', 'NotAllowedError'); };
    const PK = window.PublicKeyCredential;
    if (PK && !PK.__otpPatched) {
      try { PK.isUserVerifyingPlatformAuthenticatorAvailable = async () => false; } catch {}
      try { PK.isConditionalMediationAvailable = async () => false; } catch {}
      try { PK.__otpPatched = true; } catch {}
    }
    const creds = navigator.credentials;
    if (creds && !creds.__otpPatched) {
      const origCreate = creds.create ? creds.create.bind(creds) : null;
      const origGet = creds.get ? creds.get.bind(creds) : null;
      const patched = Object.create(Object.getPrototypeOf(creds));
      for (const k of Object.getOwnPropertyNames(creds)) { try { if (!(k in patched)) patched[k] = creds[k]; } catch {} }
      patched.create = (o) => (o && o.publicKey) ? block() : (origCreate ? origCreate(o) : Promise.resolve(null));
      patched.get = (o) => (o && (o.publicKey || o.mediation === 'conditional')) ? block() : (origGet ? origGet(o) : Promise.resolve(null));
      if (creds.preventSilentAccess) patched.preventSilentAccess = creds.preventSilentAccess.bind(creds);
      patched.__otpPatched = true;
      try { Object.defineProperty(navigator, 'credentials', { value: patched, configurable: true, enumerable: true }); }
      catch { try { creds.create = patched.create; creds.get = patched.get; } catch {} }
    }
  } catch {}
})();`;

function configureWebAuthnBlock(session: Session) {
  try {
    const s = session as any;
    // Runs before any page script in any frame (Electron 35+). Prevents pages from
    // triggering WebAuthn/passkey flows that show the Windows native security dialog.
    const existing = typeof s.getPreloadScripts === 'function' ? s.getPreloadScripts() : [];
    if (!existing.some((p: any) => p?.id === 'otp-webauthn-block')) {
      s.registerPreloadScripts?.([{
        id: 'otp-webauthn-block',
        type: 'frame',
        script: WEBAUTHN_BLOCK_SCRIPT,
      }]);
    }
  } catch (error) {
    warn('webauthn preload registration failed', error);
  }

  // Fallback for pages already loaded / environments where preload scripts don't run:
  // inject on navigation as early as we can.
  try {
    const anySession = session as any;
    if (!anySession.__otpWebAuthnFallback) {
      anySession.__otpWebAuthnFallback = true;
      const handler = (_event: any, contents: WebContents) => {
        if (contents.isDestroyed() || contents.session !== session) return;
        const inject = () => { if (!contents.isDestroyed()) void contents.executeJavaScript(WEBAUTHN_BLOCK_SCRIPT, true).catch(() => {}); };
        contents.on('dom-ready', inject);
        inject();
      };
      app.on('web-contents-created', handler);
    }
  } catch (error) {
    warn('webauthn fallback registration failed', error);
  }
}

function configurePermissions(session: Session) {
  if (configuredSessions.has(session)) return;
  configuredSessions.add(session);

  const allowsGeolocation = () => !!current.geolocation;
  session.setPermissionRequestHandler((webContents, permission, callback) => {
    if (permission === 'geolocation' || permission === 'geolocation-approximate') {
      callback(allowsGeolocation());
      return;
    }
    if (permission === 'notifications') {
      let host = '';
      try { host = new URL(webContents.getURL()).hostname.toLowerCase(); } catch { /* ignore non-URL documents */ }
      const isTempMailIo = host === 'temp-mail.io' || host.endsWith('.temp-mail.io');
      callback(!isTempMailIo);
      return;
    }
    // Security keys / authenticators can trigger Windows native prompts.
    const p = String(permission);
    if (p === 'hid' || p === 'usb' || p === 'serial' || p === 'bluetooth') {
      callback(false);
      return;
    }
    callback(true);
  });

  // Prevent WebAuthn/security-key device chooser dialogs (Windows).
  (session as any).on?.('select-hid-device', (event: any, _details: any, callback: (id: string) => void) => {
    event.preventDefault();
    callback('');
  });
  (session as any).on?.('select-usb-device', (event: any, _details: any, callback: (id?: string) => void) => {
    event.preventDefault();
    callback();
  });
  (session as any).on?.('select-serial-port', (event: any, _details: any, callback: (id: string) => void) => {
    event.preventDefault();
    callback('');
  });
  (session as any).setDevicePermissionHandler?.(() => false);
  (session as any).setUSBProtectedClassesHandler?.(() => []);
}

async function applyToSession(session: Session, env: BrowserEnvironment) {
  configureProxyAuth();
  configureWebAuthnBlock(session);
  configurePermissions(session);
  if (env.proxyCredentials) proxyCredentialsBySession.set(session, env.proxyCredentials);
  else proxyCredentialsBySession.delete(session);

  const wanted = env.proxyRules || '';
  const credsKey = env.proxyCredentials ? `${env.proxyCredentials.username}:${env.proxyCredentials.password}` : '';
  const stateKey = `${wanted}\n${credsKey}`;
  if (proxyState.get(session) === stateKey) return;
  try {
    if (wanted) {
      await session.setProxy({ mode: 'fixed_servers', proxyRules: wanted });
    } else {
      await session.setProxy({ mode: 'direct' });
    }
    // Drop pooled sockets that may still use the previous proxy/config.
    await session.closeAllConnections().catch(() => undefined);
    proxyState.set(session, stateKey);
  } catch (error) {
    warn('proxy configuration failed', error);
  }
}

/** Called by each embedded view as soon as its WebContentsView is created. */
export function registerBrowserWebContents(wc: WebContents) {
  if (views.has(wc)) return;
  views.add(wc);
  // Must happen before navigation to prevent Windows native WebAuthn/passkey prompt.
  configureWebAuthnBlock(wc.session);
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

export async function getProxyStatus() {
  const contents = [...views].filter((wc) => !wc.isDestroyed());
  const session = contents[0]?.session;
  const resolved = session
    ? await session.resolveProxy('https://ip.decodo.com/json').catch((e) => (e instanceof Error ? e.message : String(e)))
    : null;
  return {
    proxyRules: current.proxyRules || null,
    proxyConfigured: !!current.proxyRules,
    hasCredentials: !!current.proxyCredentials,
    webrtcGuard: !!current.webrtcGuard,
    viewCount: contents.length,
    resolvedProxy: resolved,
  };
}
