import type { Range } from '@prisma/client';
import { prisma } from '../db';
import { DEFAULT_GROUP_ID, getEffectiveConfig } from '../config';
import { getProvider, listProviders, listServices } from '../dbOps';
import { randomPassword, randomFirstName, randomLastName } from '../generators';
import { getLatestFacebookConsoleRange, getNumber } from '../numbers/client';
import * as tempMail from '../tempMail/session';
import { applyBrowserEnvironment } from '../../electron/browserEnvironment';
import { resetBrowserViews } from '../../electron/browserReset';
import * as serviceView from '../../electron/serviceView';
import { buildBrowserEnvironment, newProxySession } from './environment';
import { SERVICES } from './registry';
import type { AutomationEvent, AutomationService, ServiceView } from './types';
import { getWaitMs } from './waits';

/** Defaults; per-service overrides come from config. */
const DEFAULT_SERVICE_BATCH_SIZE = 5;
const ROUND_MAX_RETRIES = 3;

const serviceRoundsKey = (serviceKey: string) => `service_rounds_${serviceKey}`;
const serviceResetEveryKey = (serviceKey: string) => `service_reset_every_${serviceKey}`;
const serviceRotateNumbersKey = (serviceKey: string) => `service_rotate_numbers_${serviceKey}`;

function positiveInt(value: string | undefined, fallback: number) {
  const n = Number((value ?? '').trim());
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}
function nonNegativeInt(value: string | undefined, fallback: number) {
  const n = Number((value ?? '').trim());
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : fallback;
}

let running = false;
let shouldStop = false;
let stopSignal = makeStopSignal();
let stopWaiters: Array<() => void> = [];

function makeStopSignal() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => { resolve = r; });
  return { promise, resolve };
}

/** Sleep that is interrupted immediately by Stop. */
function wait(ms: number) {
  if (shouldStop) return Promise.resolve();
  return Promise.race([new Promise<void>((resolve) => setTimeout(resolve, ms)), stopSignal.promise]);
}

/** Rejects as soon as Stop is pressed, so a slow API call cannot swallow the stop request. */
function stoppable<T>(work: Promise<T>): Promise<T> {
  const stopped = stopSignal.promise.then(() => { throw new Error('Stopped'); });
  void stopped.catch(() => undefined);
  return Promise.race([work, stopped]);
}

const parseIds = (value?: string) =>
  (value ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isFinite(id) && id > 0);

const serviceRangesKey = (serviceKey: string) => `service_ranges_${serviceKey}`;
const serviceRangeModeKey = (serviceKey: string) => `service_range_mode_${serviceKey}`;
const serviceRangeCountriesKey = (serviceKey: string) => `service_range_countries_${serviceKey}`;
const serviceRotationStyleKey = (serviceKey: string) => `service_rotation_style_${serviceKey}`;

type RotationStyle = 'serial_start' | 'serial_end' | 'random';

function parseRotationStyle(raw?: string): RotationStyle {
  const v = (raw ?? '').trim().toLowerCase();
  if (v === 'serial_end' || v === 'random') return v;
  return 'serial_start';
}

function pickRandomRange(pool: Range[], excludeId?: number): Range {
  if (pool.length <= 1) return pool[0];
  const candidates = excludeId === undefined ? pool : pool.filter((r) => r.id !== excludeId);
  const source = candidates.length ? candidates : pool;
  return source[Math.floor(Math.random() * source.length)];
}

/** Returns the service view to its configured start URL and waits for the stage-1 form. */
async function resetService(service: AutomationService, view: ServiceView, proxyEnabled: boolean, cfg: Record<string, string>) {
  await stoppable(serviceView.reset());
  await wait(getWaitMs(cfg, '__engine', 'after_browser_reset', proxyEnabled));
  if (shouldStop) throw new Error('Stopped');
  await service.waitForStart?.(view, () => shouldStop, 90_000, proxyEnabled, (stepKey) => getWaitMs(cfg, service.key, stepKey, proxyEnabled));
}

/** Destroys and recreates the embedded browser session, then waits for the stage-1 form. */
async function resetBrowserForRound(service: AutomationService, view: ServiceView, proxyEnabled: boolean, cfg: Record<string, string>) {
  await stoppable(resetBrowserViews({ includeTempMail: service.usesTempMail !== false }));
  await wait(getWaitMs(cfg, '__engine', 'after_browser_reset', proxyEnabled));
  if (shouldStop) throw new Error('Stopped');
  await service.waitForStart?.(view, () => shouldStop, 90_000, proxyEnabled, (stepKey) => getWaitMs(cfg, service.key, stepKey, proxyEnabled));
}

const isEnvEnabled = (cfg: Record<string, string>, serviceKey?: string) => {
  const raw = (cfg.browser_env_services || cfg.browser_proxy_services || '').trim();
  if (!raw) return true; // empty = all services
  if (raw === 'none') return false;
  if (!serviceKey) return true;
  return raw.split(',').map((s) => s.trim()).filter(Boolean).includes(serviceKey);
};

const isProxyEnabled = (cfg: Record<string, string>, serviceKey?: string) => {
  const enabled = ['1', 'true', 'yes', 'on'].includes((cfg.browser_proxy_enabled || '').trim().toLowerCase());
  if (!enabled || !(cfg.browser_proxy_rules || '').trim()) return false;
  return isEnvEnabled(cfg, serviceKey);
};

export async function startAutomation(onEvent: (e: AutomationEvent) => void, hooks?: { onSuccessfulRound?: () => Promise<void>; groupId?: string }) {
  if (running) return;
  running = true;
  shouldStop = false;
  stopSignal = makeStopSignal();
  tempMail.resetStop();

  const emit = (e: AutomationEvent) => onEvent(e);
  emit({ type: 'status', running: true });
  emit({ type: 'stage', stage: 'signup' });

  let fatalRetryCount = 0;
  let singleServiceMode = false;
  let preserveSessionOnStop = false;
  const groupId = hooks?.groupId ?? DEFAULT_GROUP_ID;
  while (!shouldStop) {
  try {
    const cfg = await getEffectiveConfig(groupId);
    fatalRetryCount = 0;

    // Checkbox selection supports one or many services. `selected_service` is kept as a
    // backwards-compatible single-service fallback for older saved settings.
    const dbServices = await listServices();
    const enabledKeys = new Set(dbServices.map((service) => service.key));
    const selectedKeys = (cfg.selected_services ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter((key) => key && SERVICES[key] && enabledKeys.has(key));
    if (!selectedKeys.length && cfg.selected_service && SERVICES[cfg.selected_service] && enabledKeys.has(cfg.selected_service)) {
      selectedKeys.push(cfg.selected_service);
    }
    const uniqueKeys = [...new Set(selectedKeys)];
    if (!uniqueKeys.length) throw new Error('Select at least one service in Configuration');

    // Stable order: service table order first, then any extras in the saved selection.
    const orderedKeys = dbServices.map((service) => service.key).filter((key) => uniqueKeys.includes(key));
    for (const key of uniqueKeys) if (!orderedKeys.includes(key)) orderedKeys.push(key);
    const services = orderedKeys.map((key) => SERVICES[key]).filter(Boolean);
    if (!services.length) throw new Error('No automation services are available');
    singleServiceMode = services.length === 1;
    preserveSessionOnStop = services.some((s) => Boolean(s.preserveSession) || Boolean(s.noResetOnFailure));

    const ranges = await prisma.range.findMany({ where: { enabled: true }, orderBy: { sortOrder: 'asc' } });
    const fbLiveEnabled = ['1', 'true', 'yes', 'on'].includes((cfg.facebook_live_range_enabled || '').trim().toLowerCase());
    const needsDbRanges = services.some((s) => !(s.key === 'facebook' && fbLiveEnabled));
    if (!ranges.length && needsDbRanges) throw new Error('No ranges configured');
    const baseRanges: Range[] = ranges.length
      ? ranges
      : [{ id: 0, display: 'live-console', prefix: '', country: '', enabled: true, sortOrder: 0, createdAt: new Date() } as Range];

    const legacyIds = parseIds(cfg.selected_range_ids || cfg.selected_range_id);
    // Every service uses its own range assignment & rotation style.
    // Modes: 'all' (all enabled ranges), 'country' (ranges matching selected countries), 'custom' (checked range IDs).
    const rotations = new Map<string, Range[]>();
    const rotationStyles = new Map<string, RotationStyle>();
    for (const service of services) {
      const mode = (cfg[serviceRangeModeKey(service.key)] ?? '').trim().toLowerCase();
      const style = parseRotationStyle(cfg[serviceRotationStyleKey(service.key)]);
      rotationStyles.set(service.key, style);

      let pool: Range[];
      if (mode === 'country') {
        const countries = (cfg[serviceRangeCountriesKey(service.key)] ?? '')
          .split(',')
          .map((c) => c.trim().toLowerCase())
          .filter(Boolean);
        if (!countries.length) {
          throw new Error(`Select at least one country for ${service.name} in Configuration`);
        }
        const matched = ranges.filter((range) => countries.includes((range.country || '').trim().toLowerCase()));
        if (!matched.length) {
          throw new Error(`No enabled ranges found for ${service.name} in selected country (${countries.join(', ')})`);
        }
        pool = matched;
      } else if (mode === 'all') {
        pool = baseRanges;
      } else {
        const key = serviceRangesKey(service.key);
        const hasOwn = Object.prototype.hasOwnProperty.call(cfg, key);
        const ids = hasOwn ? parseIds(cfg[key]) : legacyIds;
        const picked = ids.length ? ranges.filter((range) => ids.includes(range.id)) : [];
        pool = picked.length ? picked : baseRanges;
      }

      rotations.set(service.key, style === 'serial_end' ? [...pool].reverse() : pool);
    }
    // Each service keeps its own rotation position across batches.
    const rangeIndex = new Map<string, number>(services.map((service) => [service.key, 0]));
    const rangeNumberCount = new Map<string, number>(services.map((service) => [service.key, 0]));
    const activeRandomRange = new Map<string, Range>();

    const needsTempMail = services.some((service) => service.usesTempMail !== false);
    const tempProviders: NonNullable<Awaited<ReturnType<typeof getProvider>>>[] = [];
    if (needsTempMail) {
      await listProviders();
      const ids = parseIds(cfg.selected_tempmail_ids || cfg.selected_tempmail_id);
      const byIds = (
        await Promise.all(ids.map((id) => getProvider(id)))
      ).filter((p): p is NonNullable<typeof p> => Boolean(p?.url && p.enabled));
      if (byIds.length) {
        tempProviders.push(...byIds);
      } else {
        const fallback = await prisma.tempMailProvider.findFirst({ where: { enabled: true, url: { not: '' } }, orderBy: { sortOrder: 'asc' } });
        if (fallback?.url) tempProviders.push(fallback);
      }
      if (!tempProviders.length) throw new Error('Select a temp-mail website in Configuration');
    }
    let tempProviderIndex = 0;
    let tempProviderUses = 0;
    const TEMPMAIL_ROTATE_EVERY = 5;
    let provider = tempProviders[0] ?? null;
    const lastAddressByProvider = new Map<number, string>();

    const openTempProvider = async (p: NonNullable<typeof provider>) => {
      const opened = await stoppable(tempMail.openTempMail(p));
      emit({ type: 'temp:open', service: p.name, url: p.url });
      return opened.address;
    };

    const ensureTempMailAddress = async (reason: 'initial' | 'next-round' | 'retry') => {
      if (!tempProviders.length) throw new Error('Select a temp-mail website in Configuration');
      const rotated = tempProviders.length > 1 && tempProviderUses >= TEMPMAIL_ROTATE_EVERY;
      if (rotated) {
        tempProviderIndex = (tempProviderIndex + 1) % tempProviders.length;
        tempProviderUses = 0;
      }
      provider = tempProviders[tempProviderIndex] ?? tempProviders[0];
      if (!provider) throw new Error('Select a temp-mail website in Configuration');

      if (rotated || reason !== 'next-round') {
        const openedAddress = await openTempProvider(provider);
        const previousForProvider = lastAddressByProvider.get(provider.id) || '';
        // If opening already gave a fresh address (e.g. new session or first time on this provider), reuse it without wasting a delete.
        address = (!openedAddress || openedAddress === previousForProvider)
          ? await stoppable(tempMail.freshAddress(openedAddress || address))
          : openedAddress;
      } else {
        // Same provider, next round in same session: generate a fresh email.
        address = await stoppable(tempMail.freshAddress(address));
      }
      lastAddressByProvider.set(provider.id, address);
      tempProviderUses += 1;
      emit({ type: 'temp:address', address });
      emit({ type: 'focus', tab: 'tempsite' });
      return address;
    };
    if (shouldStop) throw new Error('Stopped');

    let address = '';
    let attempt = 0;

    while (!shouldStop) {
      for (const service of services) {
        if (shouldStop) break;

        const usesTempMail = service.usesTempMail !== false;
        const rotation = rotations.get(service.key) ?? ranges;
        const rotationStyle = rotationStyles.get(service.key) ?? 'serial_start';
        if (service.rotateRangeEveryNumbers && service.rotateRangeEveryNumbers > 0) {
          const rotateN = positiveInt(cfg[serviceRotateNumbersKey(service.key)], service.rotateRangeEveryNumbers);
          emit({
            type: 'log',
            runId: 0,
            message: `${service.name}: rotating ${rotation.length} range(s) every ${rotateN} numbers [${rotationStyle}] (${rotation.map((r) => r.display).join(', ')})`,
          });
        }

        serviceView.rememberStartUrl(service.startUrl);
        const view: ServiceView = {
          goto: async (url) => { await serviceView.openSite(url); },
          reload: async (url) => { await serviceView.reloadSite(url); },
          evaluate: <T>(fn: string, arg?: unknown) => serviceView.evaluate<T>(fn, arg),
          url: () => serviceView.getUrl(),
        };

        // Start this service batch from a clean form (or fresh session for per-round reset services).
        // Services with preserveSession keep their existing logged-in page without reloading or resetting.
        // Services with noResetOnFailure never reload/reset; they recover by switching range/number.
        const proxyEnabled = isProxyEnabled(cfg, service.key);
        if (service.preserveSession || service.noResetOnFailure) {
          await service.waitForStart?.(view, () => shouldStop, 90_000, proxyEnabled, (stepKey) => getWaitMs(cfg, service.key, stepKey, proxyEnabled));
        } else if (service.resetBrowserPerRound) {
          await resetBrowserForRound(service, view, proxyEnabled, cfg);
        } else {
          await resetService(service, view, proxyEnabled, cfg);
        }
        if (shouldStop) break;

        // Only open temp mail for services that use it. A browser reset created a new
        // session, so open provider and guarantee a fresh address. Provider rotates every 5 generated emails.
        if (usesTempMail) {
          await ensureTempMailAddress(address ? 'retry' : 'initial');
        }
        if (shouldStop) break;

        const serviceBatchSize = positiveInt(cfg[serviceRoundsKey(service.key)], DEFAULT_SERVICE_BATCH_SIZE);
        // 0 = no mid-batch reset. Default: services that reset per round use 1, others 0.
        const resetEveryRaw = cfg[serviceResetEveryKey(service.key)];
        const resetEveryDefault = service.resetBrowserPerRound ? 1 : 0;
        const resetEveryParsed = resetEveryRaw === undefined || resetEveryRaw.trim() === '' ? resetEveryDefault : nonNegativeInt(resetEveryRaw, resetEveryDefault);
        const resetEvery = (service.preserveSession || service.noResetOnFailure)
          ? 0
          : service.resetBrowserPerRound
            ? Math.max(1, resetEveryParsed)
            : resetEveryParsed;
        let roundsSinceReset = 0;
        let serviceFailedExhausted = false;
        for (let round = 0; round < serviceBatchSize; round++) {
          if (shouldStop) break;

          let roundOk = false;
          let roundRetries = 0;
          while (!shouldStop && !roundOk && roundRetries <= ROUND_MAX_RETRIES) {
            const isRetry = roundRetries > 0;
            if (isRetry) {
              emit({ type: 'log', runId: 0, message: `${service.name}: retrying round ${round + 1}/${serviceBatchSize} (attempt ${roundRetries + 1}/${ROUND_MAX_RETRIES + 1})` });
              if (service.noResetOnFailure) {
                emit({ type: 'log', runId: 0, message: `${service.name}: retrying without browser reset (will switch range/get a new number)` });
              } else if (!service.preserveSession) {
                try {
                  await resetBrowserViews({ includeTempMail: usesTempMail });
                  const proxyEnabledRetry = isProxyEnabled(cfg, service.key);
                  await wait(getWaitMs(cfg, '__engine', 'after_browser_reset', proxyEnabledRetry));
                  if (service.resetBrowserPerRound) {
                    await resetBrowserForRound(service, view, proxyEnabledRetry, cfg);
                  } else {
                    await resetService(service, view, proxyEnabledRetry, cfg);
                  }
                  if (usesTempMail) {
                    await ensureTempMailAddress('retry');
                  }
                } catch (resetErr) {
                  if (shouldStop) break;
                  const rm = resetErr instanceof Error ? resetErr.message : String(resetErr);
                  emit({ type: 'log', runId: 0, message: `${service.name}: retry reset failed: ${rm}` });
                  roundRetries++;
                  continue;
                }
              }
            }

            // One sticky proxy session per automation round attempt.
            const proxySession = newProxySession();
            const proxyEnabled = isProxyEnabled(cfg, service.key);

            const rotateEveryNumbers = service.rotateRangeEveryNumbers && service.rotateRangeEveryNumbers > 0
              ? positiveInt(cfg[serviceRotateNumbersKey(service.key)], service.rotateRangeEveryNumbers)
              : 0;
            const takeRangeForNumber = (forceRotate = false) => {
              const count = rangeNumberCount.get(service.key) ?? 0;
              if (rotationStyle === 'random') {
                const prev = activeRandomRange.get(service.key);
                const needsNew = !prev || forceRotate || count % rotateEveryNumbers === 0 || !rotation.some((r) => r.id === prev.id);
                const chosen = needsNew ? pickRandomRange(rotation, prev?.id) : prev;
                if (needsNew) activeRandomRange.set(service.key, chosen);
                return {
                  range: chosen,
                  advance: () => { rangeNumberCount.set(service.key, count + 1); },
                };
              }
              const idx = Math.floor(count / rotateEveryNumbers) % rotation.length;
              return {
                range: rotation[idx],
                advance: () => { rangeNumberCount.set(service.key, count + 1); },
              };
            };

            let selectedRange: Range;
            let advanceInitialNumber = () => {};
            if (rotateEveryNumbers > 0) {
              const forceRotate = isRetry && rotation.length > 1;
              if (forceRotate && rotationStyle !== 'random') {
                const count = rangeNumberCount.get(service.key) ?? 0;
                const nextBlockStart = (Math.floor(count / rotateEveryNumbers) + 1) * rotateEveryNumbers;
                rangeNumberCount.set(service.key, nextBlockStart);
              }
              const taken = takeRangeForNumber(forceRotate);
              selectedRange = taken.range;
              advanceInitialNumber = taken.advance;
            } else if (rotationStyle === 'random') {
              const prev = activeRandomRange.get(service.key);
              selectedRange = pickRandomRange(rotation, prev?.id);
              activeRandomRange.set(service.key, selectedRange);
            } else {
              const index = rangeIndex.get(service.key) ?? 0;
              selectedRange = rotation[index % rotation.length];
              // Advance rotation only on first attempt of this round; retries keep same slot? No - advance to avoid stuck number/range.
              rangeIndex.set(service.key, index + 1);
            }
            const useLiveFacebookRange = service.key === 'facebook' && ['1', 'true', 'yes', 'on'].includes((cfg.facebook_live_range_enabled || '').trim().toLowerCase());
            const facebookConsoleUrl = (cfg.facebook_console_api_url || 'https://api.2oo9.cloud/MXS47FLFX0U/tness/@public/api/console').trim();

            if (usesTempMail && !isRetry) {
              if (round > 0) {
                await ensureTempMailAddress('next-round');
              }
              if (shouldStop) break;
            }

            emit({ type: 'focus', tab: 'service' });
            emit({ type: 'stage', stage: 'signup' });
            const run = await prisma.run.create({
              data: {
                serviceKey: service.key,
                rangeId: selectedRange.id,
                providerId: usesTempMail && provider ? provider.id : null,
                status: 'running',
              },
            });

            const log = async (message: string, data?: unknown) => {
              await prisma.runLog.create({
                data: { runId: run.id, level: 'info', message, data: data === undefined ? null : JSON.stringify(data) },
              });
              emit({ type: 'log', runId: run.id, message, data });
            };

            let activeRange = selectedRange;
            let activeRid = selectedRange.prefix;
            if (useLiveFacebookRange) {
              activeRid = await stoppable(getLatestFacebookConsoleRange({ url: facebookConsoleUrl, headerRaw: cfg.number_api_header }));
              activeRange = { ...selectedRange, display: activeRid, prefix: activeRid };
              await log(`Facebook live console range selected: ${activeRid}`, { consoleUrl: facebookConsoleUrl });
            }

            attempt += 1;
            emit({
              type: 'run:start',
              runId: run.id,
              service: service.name,
              range: activeRange.display,
              pkg: usesTempMail && provider ? provider.adapterKey : service.key,
            });
            if (usesTempMail && provider) await log(`temp-mail site: ${provider.name} (${address})`);

            try {
              const number = await stoppable(getNumber({ url: cfg.number_api_url, headerRaw: cfg.number_api_header, rid: activeRid }));
              if (shouldStop) throw new Error('Stopped');
              advanceInitialNumber();
              await log(`phone fetched: ${number.phone}`, { country: number.country, countryCode: number.countryCode, dialCode: number.dialCode, range: activeRid });
              emit({
                type: 'run:info',
                runId: run.id,
                phone: number.phone,
                email: usesTempMail ? address : undefined,
                range: activeRange.display,
              });

              const { environment, profile } = buildBrowserEnvironment(cfg, number, proxySession, service.key);
              try {
                await stoppable(applyBrowserEnvironment(environment));
                const activeSessionId = environment.proxyCredentials?.password.match(/_session-([A-Za-z0-9]{6,10})/i)?.[1] ?? null;
                await log('browser environment applied', {
                  country: number.country || profile?.name || null,
                  timezone: environment.timezoneId || null,
                  locale: environment.locale || null,
                  geolocation: environment.geolocation ? 'set' : null,
                  proxy: environment.proxyRules ? 'configured' : null,
                  proxySession: activeSessionId,
                  webrtcGuard: environment.webrtcGuard ? 'enabled' : null,
                });
              } catch (err) {
                if (shouldStop) throw err;
                const message = err instanceof Error ? err.message : String(err);
                await log(`browser environment failed: ${message}`);
              }

              const stepPause = async (ms = 400) => {
                await wait(ms);
              };
              const waitMs = (stepKey: string) => getWaitMs(cfg, service.key, stepKey, proxyEnabled);
              const firstName = randomFirstName();
              const lastName = randomLastName();
              const password = randomPassword(16);
              const getNextNumber = async () => {
                let retryRid = activeRid;
                let advanceRetryNumber = () => {};
                if (useLiveFacebookRange) {
                  retryRid = await stoppable(getLatestFacebookConsoleRange({ url: facebookConsoleUrl, headerRaw: cfg.number_api_header }));
                  if (retryRid !== activeRid) {
                    activeRid = retryRid;
                    activeRange = { ...selectedRange, display: retryRid, prefix: retryRid };
                    await log(`Facebook live console range refreshed: ${retryRid}`, { consoleUrl: facebookConsoleUrl });
                  }
                } else if (rotateEveryNumbers > 0) {
                  const taken = takeRangeForNumber();
                  advanceRetryNumber = taken.advance;
                  if (taken.range.id !== activeRange.id) {
                    activeRange = taken.range;
                    activeRid = taken.range.prefix;
                    await log(`range rotated after ${rotateEveryNumbers} numbers: ${activeRange.display}`);
                  }
                  retryRid = activeRid;
                }
                const retry = await stoppable(getNumber({ url: cfg.number_api_url, headerRaw: cfg.number_api_header, rid: retryRid }));
                if (shouldStop) throw new Error('Stopped');
                advanceRetryNumber();
                emit({
                  type: 'run:info',
                  runId: run.id,
                  phone: retry.phone,
                  range: activeRange.display,
                });
                await log(`retry phone fetched: ${retry.phone}`, {
                  country: retry.country,
                  countryCode: retry.countryCode,
                  dialCode: retry.dialCode,
                  range: retryRid,
                });
                return retry;
              };
              const outcome = await service.run({
                view,
                proxyEnabled,
                stepPause,
                waitMs,
                email: address,
                password,
                firstName,
                lastName,
                number,
                rangeDisplay: activeRange.display,
                getNumber: getNextNumber,
                getNextNumber,
                getCurrentRange: () => activeRange.display,
                registration: { firstName, lastName, password },
                tempMail: usesTempMail ? {
                  address,
                  waitForCode: (timeoutMs?: number) => stoppable(tempMail.waitForCode(timeoutMs ?? 180_000)) as Promise<any>,
                  waitForTwilioCode: (timeoutMs?: number) => stoppable(tempMail.waitForTwilioCode(timeoutMs ?? 180_000)) as Promise<any>,
                  waitForAgodaCode: (timeoutMs?: number) => stoppable(tempMail.waitForAgodaCode(timeoutMs ?? 180_000)) as Promise<any>,
                  waitForStripeCode: (timeoutMs?: number) => stoppable((tempMail as any).waitForStripeCode(timeoutMs ?? 180_000)) as Promise<any>,
                  waitForStripeVerifyLink: (timeoutMs?: number) => stoppable((tempMail as any).waitForStripeVerifyLink(timeoutMs ?? 180_000)) as Promise<any>,
                } : undefined,
                getCode: async () => {
                  if (!usesTempMail) throw new Error('This service does not use email verification');
                  emit({ type: 'stage', stage: 'email-code' });
                  emit({ type: 'focus', tab: 'tempsite' });
                  let code = '';
                  if (service.key === 'agoda') {
                    const found = await stoppable(tempMail.waitForAgodaCode(180_000));
                    code = found.code;
                  } else if (service.key === 'twilio') {
                    const found = await stoppable(tempMail.waitForTwilioCode(180_000));
                    code = found.code;
                  } else if (service.key === 'stripe') {
                    const found = await stoppable((tempMail as any).waitForStripeCode(180_000));
                    code = (found as any).code;
                  } else {
                    const found = await stoppable(tempMail.waitForCode(180_000));
                    code = typeof found === 'string' ? found : (found as any).code;
                  }
                  if (shouldStop) throw new Error('Stopped');
                  emit({ type: 'temp:code', code });
                  await log(`verification code: ${code}`);
                  emit({ type: 'focus', tab: 'service' });
                  return code;
                },
                log,
                stop: () => shouldStop,
                getConfig: (key) => cfg[key],
                waitForStart: async () => {
                  if (service.waitForStart) await service.waitForStart(view, () => shouldStop, 120_000, proxyEnabled, (stepKey: string) => getWaitMs(cfg, service.key, stepKey, proxyEnabled));
                },
              });

              if (shouldStop) throw new Error('Stopped');
              const completed = outcome === 'failed-to-create-account' ? 'failed-to-create-account' : 'success';
              await prisma.run.update({
                where: { id: run.id },
                data: {
                  status: completed === 'success' ? 'success' : 'failed',
                  endedAt: new Date(),
                  error: completed === 'failed-to-create-account' ? 'Failed to create account' : null,
                },
              });
              emit({
                type: 'run:done',
                runId: run.id,
                status: completed === 'success' ? 'success' : 'failed',
                error: completed === 'failed-to-create-account' ? 'Failed to create account' : undefined,
              });
              emit({ type: 'stage', stage: 'done' });
              roundOk = true;
              roundsSinceReset++;
              if (completed === 'success') {
                try {
                  await hooks?.onSuccessfulRound?.();
                } catch (err) {
                  const message = err instanceof Error ? err.message : String(err);
                  await log(`VPN rotation failed: ${message}`);
                }
              }
              const isLastRound = round === serviceBatchSize - 1;
              const shouldMidReset = !isLastRound && resetEvery > 0 && roundsSinceReset >= resetEvery;
              if (!shouldStop && shouldMidReset) {
                try {
                  if (service.resetBrowserPerRound || resetEvery > 0) {
                    await resetBrowserForRound(service, view, proxyEnabled, cfg);
                    await log('browser reset to signup form');
                  } else {
                    await resetService(service, view, proxyEnabled, cfg);
                    await log('service reset to signup form');
                  }
                  roundsSinceReset = 0;
                  await wait(getWaitMs(cfg, '__engine', 'after_browser_reset', proxyEnabled));
                } catch (err) {
                  if (shouldStop) break;
                  const message = err instanceof Error ? err.message : String(err);
                  await log(`service reset failed: ${message}`);
                }
              }
            } catch (err) {
              const message = err instanceof Error ? err.message : String(err);
              const status = shouldStop ? 'stopped' : 'failed';
              await prisma.run.update({
                where: { id: run.id },
                data: { status, endedAt: new Date(), error: message },
              });
              emit({ type: 'run:done', runId: run.id, status, error: message });
              if (shouldStop) break;
              roundRetries++;
              if (roundRetries > ROUND_MAX_RETRIES) {
                emit({ type: 'log', runId: 0, message: `${service.name}: round ${round + 1} failed after ${ROUND_MAX_RETRIES + 1} attempts: ${message}` });
                emit({ type: 'run:notify-failed', runId: run.id, service: service.name, error: message });
                serviceFailedExhausted = true;
              } else {
                await log(`round failed, will retry (${roundRetries}/${ROUND_MAX_RETRIES}): ${message}`);
              }
            }
          }
          if (shouldStop || serviceFailedExhausted) break;
        }

        if (serviceFailedExhausted && !shouldStop) {
          if (services.length > 1) {
            const next = services[(services.indexOf(service) + 1) % services.length];
            emit({ type: 'log', runId: 0, message: `${service.name}: exhausted retries; switching to ${next.name}` });
            emit({ type: 'focus', tab: 'service' });
            serviceView.rememberStartUrl(next.startUrl);
            await resetBrowserViews({ includeTempMail: next.usesTempMail !== false }).catch(() => undefined);
            await serviceView.openSite(next.startUrl).catch(() => undefined);
            const switchMs = getWaitMs(cfg, '__engine', 'service_switch', isProxyEnabled(cfg, next.key));
            emit({ type: 'log', runId: 0, message: `switched service tab to ${next.name} (${next.startUrl}); waiting ${Math.round(switchMs/1000)}s for page/captcha load` });
            await wait(switchMs);
            continue;
          } else if (service.preserveSession || service.noResetOnFailure) {
            emit({ type: 'log', runId: 0, message: `${service.name}: exhausted retries; continuing without browser reset` });
            continue;
          } else {
            emit({ type: 'log', runId: 0, message: `${service.name}: exhausted retries; resetting browser and restarting service` });
            emit({ type: 'focus', tab: 'service' });
            serviceView.rememberStartUrl(service.startUrl);
            await resetBrowserViews({ includeTempMail: service.usesTempMail !== false }).catch(() => undefined);
            await serviceView.openSite(service.startUrl).catch(() => undefined);
            const switchMs = getWaitMs(cfg, '__engine', 'service_switch', isProxyEnabled(cfg, service.key));
            emit({ type: 'log', runId: 0, message: `restarted ${service.name} (${service.startUrl}); waiting ${Math.round(switchMs/1000)}s for page/captcha load` });
            await wait(switchMs);
            continue;
          }
        }

        // After a service's batch, reset every embedded session before switching services,
        // unless this is a single preserveSession service that should run continuously until stopped.
        if (!shouldStop && !(services.length === 1 && service.preserveSession)) {
          const next = services[(services.indexOf(service) + 1) % services.length];
          emit({
            type: 'log',
            runId: 0,
            message: `${service.name}: ${serviceBatchSize} rounds complete; switching to ${next.name}`,
          });
          emit({ type: 'focus', tab: 'service' });
          serviceView.rememberStartUrl(next.startUrl);
          await resetBrowserViews({ includeTempMail: next.usesTempMail !== false });
          await serviceView.openSite(next.startUrl).catch(() => undefined);
          const switchMs = getWaitMs(cfg, '__engine', 'service_switch', isProxyEnabled(cfg, next.key));
          emit({ type: 'log', runId: 0, message: `switched service tab to ${next.name} (${next.startUrl}); waiting ${Math.round(switchMs/1000)}s for page/captcha load` });
          await wait(switchMs);
        }
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (shouldStop) break;
    fatalRetryCount++;
    emit({ type: 'log', runId: 0, message: `automation error: ${message}` });
    if (singleServiceMode && fatalRetryCount > ROUND_MAX_RETRIES) {
      emit({ type: 'log', runId: 0, message: `automation: single service exhausted ${ROUND_MAX_RETRIES + 1} fatal retries; stopping` });
      break;
    }
    emit({ type: 'log', runId: 0, message: `automation: reloading tabs and restarting (${fatalRetryCount}/${singleServiceMode ? ROUND_MAX_RETRIES + 1 : '∞'})` });
    if (!preserveSessionOnStop) {
      await resetBrowserViews().catch(() => undefined);
    }
    await wait(3000);
    continue;
  }
  break; // normal completion or manual stop
  } // while !shouldStop

  if (!preserveSessionOnStop) {
    await serviceView.reset().catch(() => undefined);
  }
  tempMail.closeAll();
  running = false;
  emit({ type: 'stage', stage: 'idle' });
  emit({ type: 'status', running: false });
  for (const resolve of stopWaiters) resolve();
  stopWaiters = [];
}

/** Resolves only after the run has actually unwound, so callers can safely reset the views. */
export function stopAutomation(): Promise<void> {
  if (!running) return Promise.resolve();
  shouldStop = true;
  stopSignal.resolve();
  tempMail.stopWaits();
  return new Promise((resolve) => { stopWaiters.push(resolve); });
}
