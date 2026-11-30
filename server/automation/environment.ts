import type { BrowserEnvironment } from '../../electron/browserEnvironment';
import type { NumberInfo } from '../numbers/client';
import { resolveCountryProfile, type CountryProfile } from './countryProfile';

const flag = (value?: string) => ['1', 'true', 'yes', 'on'].includes((value || '').trim().toLowerCase());

const PROXY_URL = /^(http|https|socks4|socks5):\/\/(.+)$/i;

/** Accepts either Electron proxy rules or plain proxy URLs; supports country placeholders. */
function resolveProxyRules(template: string, profile: CountryProfile | null, number: NumberInfo) {
  const value = (template || '')
    .replace(/\{countrycode\}/gi, number.countryCode || profile?.iso2 || '')
    .replace(/\{country\}/gi, number.country || profile?.name || '')
    .replace(/\{dialcode\}/gi, digits(number.dialCode || number.countryCode))
    .replace(/\{timezone\}/gi, profile?.timezone || '')
    .trim();

  if (!value) return '';
  return value
    .split(';')
    .map((part) => {
      const trimmed = part.trim();
      const match = trimmed.match(PROXY_URL);
      return match ? `${match[1].toLowerCase()}=${match[2]}` : trimmed;
    })
    .filter(Boolean)
    .join('; ');
}

const digits = (value: string) => value.replace(/\D/g, '');

export function buildBrowserEnvironment(cfg: Record<string, string>, number: NumberInfo) {
  const profile = resolveCountryProfile({
    country: number.country,
    countryCode: number.countryCode,
    dialCode: number.dialCode,
    phone: number.full || number.phone,
  });

  const environment: BrowserEnvironment = {};

  if (flag(cfg.browser_timezone_enabled) && profile) {
    environment.timezoneId = profile.timezone;
  }
  if (flag(cfg.browser_locale_enabled) && profile) {
    environment.locale = profile.locale;
  }
  if (flag(cfg.browser_geolocation_enabled) && profile) {
    environment.geolocation = { latitude: profile.latitude, longitude: profile.longitude };
  }
  if (flag(cfg.browser_proxy_enabled)) {
    const proxyRules = resolveProxyRules(cfg.browser_proxy_rules || '', profile, number);
    if (proxyRules) environment.proxyRules = proxyRules;
  }
  if (flag(cfg.browser_webrtc_guard_enabled)) environment.webrtcGuard = true;

  return { environment, profile };
}
