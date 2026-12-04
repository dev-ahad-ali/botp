import { randomBytes } from 'node:crypto';
import type { BrowserEnvironment } from '../../electron/browserEnvironment';
import type { NumberInfo } from '../numbers/client';
import { resolveCountryProfile, type CountryProfile } from './countryProfile';

const flag = (value?: string) => ['1', 'true', 'yes', 'on'].includes((value || '').trim().toLowerCase());

const PROXY_URL = /^(http|https|socks4|socks5|socks5h):\/\/(.+)$/i;

type ProxyConfig = { proxyRules: string; credentials?: { username: string; password: string } };

function normalizeProxyUrl(
  raw: string,
  countryCode = '',
): { proxyRules: string; credentials?: { username: string; password: string } } | null {
  const trimmed = raw.trim();
  const match = trimmed.match(PROXY_URL);
  if (!match) return null;

  const scheme = match[1].toLowerCase();
  let rest = match[2];
  let credentials: { username: string; password: string } | undefined;

  // Standard: scheme://user:pass@host:port
  const at = rest.lastIndexOf('@');
  if (at !== -1) {
    const auth = rest.slice(0, at);
    const host = rest.slice(at + 1);
    const sep = auth.indexOf(':');
    if (sep !== -1) {
      credentials = {
        username: decodeURIComponent(auth.slice(0, sep)),
        password: decodeURIComponent(auth.slice(sep + 1)),
      };
      rest = host;
    }
  } else {
    // Evomi-style shorthand: scheme://host:port:username:password
    // Only treat as credentials when the host is followed by exactly two extra
    // colon-separated fields and the first field is a valid port.
    const parts = rest.split(':');
    if (parts.length >= 4) {
      const port = Number(parts[1]);
      if (Number.isInteger(port) && port > 0 && port <= 65535) {
        const host = `${parts[0]}:${parts[1]}`;
        credentials = {
          username: decodeURIComponent(parts[2]),
          password: decodeURIComponent(parts.slice(3).join(':')),
        };
        rest = host;
      }
    }
  }

  if (credentials?.password && countryCode) {
    // Evomi-style country targeting: add _country-XX before session/lifetime params
    // when the password does not already contain a country target.
    if (!/(^|_)country-[A-Za-z]{2}(?=_|$)/i.test(credentials.password)) {
      const marker = /_(?:session|hardsession|lockedsession|lifetime)-/i.exec(credentials.password);
      const country = `_country-${countryCode.toUpperCase()}`;
      credentials = {
        ...credentials,
        password: marker
          ? `${credentials.password.slice(0, marker.index)}${country}${credentials.password.slice(marker.index)}`
          : `${credentials.password}${country}`,
      };
    }
  }

  // For Electron proxyRules, urlScheme keys are http/https/ftp/socks (not socks5/socks4).
  // Use the full proxy URL as an all-traffic rule so SOCKS5/HTTP(S) proxies work as entered.
  return { proxyRules: `${scheme}://${rest}`, credentials };
}

/** New Evomi-compatible sticky session ID: 10 alphanumeric characters. */
export function newProxySession() {
  return randomBytes(8).toString('hex').slice(0, 10);
}

/** Accepts either Electron proxy rules or plain proxy URLs; supports country and session placeholders. */
function resolveProxyConfig(
  template: string,
  profile: CountryProfile | null,
  number: NumberInfo | null,
  sessionId: string,
): ProxyConfig {
  const countryCode = (number?.countryCode || profile?.iso2 || '').trim().toUpperCase();
  const value = (template || '')
    .replace(/\{countrycode\}/gi, countryCode)
    .replace(/\{country\}/gi, number?.country || profile?.name || '')
    .replace(/\{dialcode\}/gi, digits(number?.dialCode || number?.countryCode || ''))
    .replace(/\{timezone\}/gi, profile?.timezone || '')
    .replace(/\{(?:session|random|run)\}/gi, sessionId)
    .trim();

  if (!value) return { proxyRules: '' };

  const rules: string[] = [];
  let credentials: { username: string; password: string } | undefined;

  for (const part of value.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const normalized = normalizeProxyUrl(trimmed, countryCode);
    if (normalized) {
      rules.push(normalized.proxyRules);
      if (normalized.credentials) credentials = normalized.credentials;
      continue;
    }
    rules.push(trimmed);
  }

  return { proxyRules: rules.join('; '), credentials };
}

const digits = (value: string) => value.replace(/\D/g, '');

function envEnabledForService(cfg: Record<string, string>, serviceKey?: string) {
  const raw = (cfg.browser_env_services || cfg.browser_proxy_services || '').trim();
  if (!raw) return true; // empty = all services
  if (raw === 'none') return false;
  if (!serviceKey) return true;
  return raw.split(',').map((s) => s.trim()).filter(Boolean).includes(serviceKey);
}

function proxyEnabledForService(cfg: Record<string, string>, serviceKey?: string) {
  const enabled = ['1', 'true', 'yes', 'on'].includes((cfg.browser_proxy_enabled || '').trim().toLowerCase());
  if (!enabled || !(cfg.browser_proxy_rules || '').trim()) return false;
  return envEnabledForService(cfg, serviceKey);
}

export function buildBrowserEnvironment(
  cfg: Record<string, string>,
  number?: NumberInfo | null,
  sessionId = newProxySession(),
  serviceKey?: string,
) {
  const profile = number
    ? resolveCountryProfile({
        country: number.country,
        countryCode: number.countryCode,
        dialCode: number.dialCode,
        phone: number.full || number.phone,
      })
    : null;

  const environment: BrowserEnvironment = {};

  if (!envEnabledForService(cfg, serviceKey)) {
    return { environment, profile };
  }

  if (flag(cfg.browser_timezone_enabled) && profile) {
    environment.timezoneId = profile.timezone;
  }
  if (flag(cfg.browser_locale_enabled) && profile) {
    environment.locale = profile.locale;
  }
  if (flag(cfg.browser_geolocation_enabled) && profile) {
    environment.geolocation = { latitude: profile.latitude, longitude: profile.longitude };
  }
  if (proxyEnabledForService(cfg, serviceKey)) {
    const proxy = resolveProxyConfig(cfg.browser_proxy_rules || '', profile, number ?? null, sessionId);
    if (proxy.proxyRules) environment.proxyRules = proxy.proxyRules;
    if (proxy.credentials) environment.proxyCredentials = proxy.credentials;
  }
  if (flag(cfg.browser_webrtc_guard_enabled)) environment.webrtcGuard = true;

  return { environment, profile };
}
