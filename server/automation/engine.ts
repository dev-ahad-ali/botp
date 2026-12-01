import { prisma } from '../db';
import { getConfig } from '../config';
import { getProvider } from '../dbOps';
import { randomPassword, randomFirstName, randomLastName } from '../generators';
import { getNumber } from '../numbers/client';
import * as tempMail from '../tempMail/session';
import { applyBrowserEnvironment } from '../../electron/browserEnvironment';
import { resetBrowserViews } from '../../electron/browserReset';
import * as serviceView from '../../electron/serviceView';
import { buildBrowserEnvironment } from './environment';
import { SERVICES } from './registry';
import type { AutomationEvent, AutomationService, ServiceView } from './types';

const BROWSER_RESET_EVERY = 5;
const BROWSER_RESET_PAUSE_MS = 90_000;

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

/** Returns the service view to its configured start URL and waits for the stage-1 form. */
async function resetService(service: AutomationService, view: ServiceView) {
  await stoppable(serviceView.reset());
  await wait(400);
  if (shouldStop) throw new Error('Stopped');
  await service.waitForStart?.(view, () => shouldStop, 30_000);
}

export async function startAutomation(onEvent: (e: AutomationEvent) => void) {
  if (running) return;
  running = true;
  shouldStop = false;
  stopSignal = makeStopSignal();
  tempMail.resetStop();

  const emit = (e: AutomationEvent) => onEvent(e);
  emit({ type: 'status', running: true });
  emit({ type: 'stage', stage: 'signup' });

  try {
    const cfg = await getConfig();
    const service = SERVICES[cfg.selected_service || 'twilio'];
    if (!service) throw new Error(`Unknown service: ${cfg.selected_service || 'twilio'}`);

    const ranges = await prisma.range.findMany({ where: { enabled: true }, orderBy: { sortOrder: 'asc' } });
    if (!ranges.length) throw new Error('No ranges configured');

    // Rotate through every selected range; an empty selection still means "rotate all".
    // selected_range_id is kept as a backwards-compatible single-range fallback.
    const selectedIds = (cfg.selected_range_ids ?? '')
      .split(',')
      .map((value) => Number(value.trim()))
      .filter((id) => Number.isFinite(id) && id > 0);
    if (!selectedIds.length && cfg.selected_range_id) selectedIds.push(Number(cfg.selected_range_id));
    const selected = ranges.filter((r) => selectedIds.includes(r.id));
    const rotation = selected.length ? selected : ranges;

    const usesTempMail = service.usesTempMail !== false;
    let provider: Awaited<ReturnType<typeof getProvider>> = null;
    if (usesTempMail) {
      const providerId = cfg.selected_tempmail_id ? Number(cfg.selected_tempmail_id) : null;
      const byId = providerId ? await getProvider(providerId) : null;
      provider = byId?.url
        ? byId
        : await prisma.tempMailProvider.findFirst({ where: { enabled: true, url: { not: '' } }, orderBy: { sortOrder: 'asc' } });
      if (!provider?.url) throw new Error('Select a temp-mail website in Configuration');
    }
    if (shouldStop) throw new Error('Stopped');

    serviceView.rememberStartUrl(service.startUrl);
    const view: ServiceView = {
      goto: async (url) => { await serviceView.openSite(url); },
      evaluate: <T>(fn: string, arg?: unknown) => serviceView.evaluate<T>(fn, arg),
      url: () => serviceView.getUrl(),
    };

    // Start clean: reload the service form and throw away the address left over from the previous run.
    await resetService(service, view);
    if (shouldStop) throw new Error('Stopped');

    let address = '';
    if (usesTempMail && provider) {
      const opened = await stoppable(tempMail.openTempMail(provider));
      emit({ type: 'temp:open', service: provider.name, url: provider.url });
      address = await stoppable(tempMail.freshAddress(opened.address));
      emit({ type: 'temp:address', address });
      emit({ type: 'focus', tab: 'tempsite' });
    }
    if (shouldStop) throw new Error('Stopped');

    let attempt = 0;
    while (!shouldStop) {
      const range = rotation[attempt++ % rotation.length];
      if (attempt > 1 && usesTempMail) {
        emit({ type: 'focus', tab: 'tempsite' });
        address = await stoppable(tempMail.freshAddress(address));
        emit({ type: 'temp:address', address });
        if (shouldStop) break;
      }

      emit({ type: 'focus', tab: 'service' });
      emit({ type: 'stage', stage: 'signup' });
      const run = await prisma.run.create({
        data: { serviceKey: service.key, rangeId: range.id, providerId: provider?.id ?? null, status: 'running' },
      });

      const log = async (message: string, data?: unknown) => {
        await prisma.runLog.create({
          data: { runId: run.id, level: 'info', message, data: data === undefined ? null : JSON.stringify(data) },
        });
        emit({ type: 'log', runId: run.id, message, data });
      };

      emit({ type: 'run:start', runId: run.id, range: range.display, pkg: provider?.adapterKey ?? service.key });
      if (usesTempMail && provider) await log(`temp-mail site: ${provider.name} (${address})`);

      try {
        const number = await stoppable(getNumber({ url: cfg.number_api_url, headerRaw: cfg.number_api_header, rid: range.prefix }));
        if (shouldStop) throw new Error('Stopped');
        await log(`phone fetched: ${number.phone}`, { country: number.country, countryCode: number.countryCode, dialCode: number.dialCode });
        emit({
          type: 'run:info',
          runId: run.id,
          phone: number.phone,
          email: usesTempMail ? address : undefined,
          range: range.display,
        });

        // Apply the number's country environment to all embedded views before the
        // service form is submitted. Missing flags clear any previous overrides.
        const { environment, profile } = buildBrowserEnvironment(cfg, number);
        try {
          await stoppable(applyBrowserEnvironment(environment));
          await log('browser environment applied', {
            country: number.country || profile?.name || null,
            timezone: environment.timezoneId || null,
            locale: environment.locale || null,
            geolocation: environment.geolocation ? 'set' : null,
            proxy: environment.proxyRules ? 'configured' : null,
            webrtcGuard: environment.webrtcGuard ? 'enabled' : null,
          });
        } catch (err) {
          if (shouldStop) throw err;
          const message = err instanceof Error ? err.message : String(err);
          await log(`browser environment failed: ${message}`);
        }

        await service.run({
          view,
          email: address,
          password: randomPassword(16),
          firstName: randomFirstName(),
          lastName: randomLastName(),
          number,
          rangeDisplay: range.display,
          getNumber: async () => {
            const retry = await stoppable(getNumber({ url: cfg.number_api_url, headerRaw: cfg.number_api_header, rid: range.prefix }));
            if (shouldStop) throw new Error('Stopped');
            await log(`retry phone fetched: ${retry.phone}`, {
              country: retry.country,
              countryCode: retry.countryCode,
              dialCode: retry.dialCode,
            });
            return retry;
          },
          getCode: async () => {
            if (!usesTempMail) throw new Error('This service does not use email verification');
            emit({ type: 'stage', stage: 'email-code' });
            emit({ type: 'focus', tab: 'tempsite' });
            const found = await stoppable(tempMail.waitForTwilioCode(180_000));
            if (shouldStop) throw new Error('Stopped');
            emit({ type: 'temp:code', code: found.code });
            await log(`verification code: ${found.code}`);
            emit({ type: 'focus', tab: 'service' });
            return found.code;
          },
          log,
          stop: () => shouldStop,
        });

        if (shouldStop) throw new Error('Stopped');
        await prisma.run.update({ where: { id: run.id }, data: { status: 'success', endedAt: new Date() } });
        emit({ type: 'run:done', runId: run.id, status: 'success' });
        emit({ type: 'stage', stage: 'done' });
        if (!shouldStop) {
          try {
            await resetService(service, view);
            await log('service reset to signup form');
            await wait(500);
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
      }

      if (!shouldStop && attempt % BROWSER_RESET_EVERY === 0) {
        await log(`browser reset after ${attempt} runs; waiting ${BROWSER_RESET_PAUSE_MS / 1000}s for pages to load`);
        await resetBrowserViews();
        await wait(BROWSER_RESET_PAUSE_MS);
        if (shouldStop) break;
        await log('browser reset complete; continuing');
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    emit({ type: 'log', runId: 0, message: `automation error: ${message}` });
  } finally {
    await serviceView.reset().catch(() => undefined);
    tempMail.closeAll();
    running = false;
    emit({ type: 'stage', stage: 'idle' });
    emit({ type: 'status', running: false });
    for (const resolve of stopWaiters) resolve();
    stopWaiters = [];
  }
}

/** Resolves only after the run has actually unwound, so callers can safely reset the views. */
export function stopAutomation(): Promise<void> {
  if (!running) return Promise.resolve();
  shouldStop = true;
  stopSignal.resolve();
  tempMail.stopWaits();
  return new Promise((resolve) => { stopWaiters.push(resolve); });
}
