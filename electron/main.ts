import { app, BrowserWindow, ipcMain, Menu, Notification } from 'electron';
import { existsSync } from 'node:fs';
import path from 'node:path';

// Disable WebAuthn/passkey at the Chromium feature level so no page can trigger the
// Windows native "Windows Security / security key" dialog.
app.commandLine.appendSwitch('disable-features', 'WebAuthentication,WebAuthn');
import { startAutomation, stopAutomation } from '../server/automation/engine';
import { SERVICES } from '../server/automation/registry';
import type { TempMailEvent } from '../server/automation/types';
import { DEFAULT_GROUP_ID, getConfig, getEffectiveConfig, setEffectiveConfig, setEffectiveConfigMany } from '../server/config';
import * as dbOps from '../server/dbOps';
import { prisma } from '../server/db';
import { getNumber } from '../server/numbers/client';
import { resetBrowserViews } from './browserReset';
import { applyBrowserEnvironment, getProxyStatus } from './browserEnvironment';
import { buildBrowserEnvironment } from '../server/automation/environment';
import * as freeBrowser from './freeBrowserView';
import * as serviceView from './serviceView';
import * as tempView from './tempMailView';
import * as nordVpn from './nordVpn';
import {
  cleanupSoloGroup,
  getSharedAutomationState,
  getInstanceMembership,
  publishAutomationEvent,
  removeInstanceMembership,
  requestGlobalAutomationStart,
  requestGlobalAutomationStop,
  resetLocalSyncState,
  setInstanceMembership,
  soloGroupId,
  startSharedAutomationSync,
} from './sharedAutomation';

// Keep Chromium's existing profile, including browser sessions and renderer preferences.
const appData = app.getPath('appData');
const packagedLegacyProfile = path.join(appData, 'Twilio Automation');
const legacyProfile = app.isPackaged && existsSync(packagedLegacyProfile)
  ? packagedLegacyProfile
  : path.join(appData, 'twilio-automation');
app.setPath('userData', legacyProfile);
app.setName('OTP Automation');

const forcedGroupArg = process.argv.find((arg) => arg.startsWith('--otp-group='))?.slice('--otp-group='.length).trim();
const forcedGroupId = forcedGroupArg ? forcedGroupArg.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) : undefined;
let win: BrowserWindow | null = null;
let syncEnabled = true;
let instanceHeartbeat: NodeJS.Timeout | undefined;
let automationStarting = false;
let localAutomationRunning = false;
let pendingAutomationGeneration: string | undefined;
let activeAutomationGeneration: string | undefined;
let activeEventGroupId: string = DEFAULT_GROUP_ID;
let stopSharedSync: (() => void) | undefined;
let browserConfigSync: NodeJS.Timeout | undefined;
let lastBrowserConfigSignature = '';

const getGroupId = () => syncEnabled ? (forcedGroupId ?? DEFAULT_GROUP_ID) : soloGroupId();
const getSyncState = () => ({ groupId: getGroupId(), syncEnabled, forcedGroup: Boolean(forcedGroupId) });

async function setSyncEnabled(enabled: boolean) {
  if (syncEnabled === enabled) return getSyncState();
  syncEnabled = enabled;
  activeAutomationGeneration = undefined;
  pendingAutomationGeneration = undefined;
  await stopAutomation();
  resetLocalSyncState();
  await setInstanceMembership(getGroupId(), syncEnabled);
  const state = getSyncState();
  win?.webContents.send('sync:changed', state);
  win?.webContents.send('automation:event', { type: 'status', running: false });
  win?.webContents.send('automation:event', { type: 'stage', stage: 'idle' });
  return state;
}

async function selectedService() {
  const [cfg, services] = await Promise.all([getEffectiveConfig(getGroupId()), dbOps.listServices()]);
  const selectedKeys = (cfg.selected_services ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
  const key = selectedKeys.find((candidate) => services.some((s) => s.key === candidate))
    || cfg.selected_service
    || services[0]?.key;
  const service = services.find((s) => s.key === key) ?? services[0];
  if (!service) throw new Error('No services configured');
  // Always use the adapter's entry URL. A URL left over from a finished signup must never
  // become the reset target for the next run.
  const startUrl = SERVICES[service.key]?.startUrl || serviceView.getStartUrl();
  if (!startUrl) throw new Error(`No start URL configured for ${service.name}`);
  serviceView.rememberStartUrl(startUrl);
  return { service: service.name, url: startUrl, key: service.key };
}

const emitTemp = (event: TempMailEvent) => win?.webContents.send('tempMail:event', event);

const rotationEnabled = (cfg: Record<string, string>) => ['1', 'true', 'yes', 'on'].includes((cfg.vpn_rotation_enabled || '').trim().toLowerCase());
const rotationCount = (cfg: Record<string, string>) => {
  const parsed = Number(cfg.vpn_rotation_after || '1');
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : 1;
};
const rotationCountries = (cfg: Record<string, string>) => nordVpn.normalizeCountryCodes(cfg.vpn_rotation_countries || '');
const rotationMode = (cfg: Record<string, string>): 'cycle' | 'random' => cfg.vpn_rotation_mode === 'random' ? 'random' : 'cycle';

function sendAutomationLog(message: string) {
  const event = { type: 'log', runId: 0, message } as const;
  win?.webContents.send('automation:event', event);
  if (activeAutomationGeneration) void publishAutomationEvent(activeEventGroupId, activeAutomationGeneration, event).catch((error) => console.error('[automation-sync] event publish failed', error));
}

function sendAutomationEvent(event: Parameters<typeof publishAutomationEvent>[2]) {
  if (event.type === 'status') return;
  win?.webContents.send('automation:event', event);
  if (activeAutomationGeneration) void publishAutomationEvent(activeEventGroupId, activeAutomationGeneration, event).catch((error) => console.error('[automation-sync] event publish failed', error));
}

const emitVpnStatus = (status: nordVpn.NordVpnState) => win?.webContents.send('nordVpn:event', status);
async function pushVpnStatus() {
  try { emitVpnStatus(await nordVpn.getNordVpnStatus()); } catch { /* status is best-effort */ }
}

async function prepareVpnForAutomation(generation: string, groupId: string) {
  const cfg = await getEffectiveConfig(groupId);
  if (!rotationEnabled(cfg)) return;
  const configuredCountries = rotationCountries(cfg);
  if (!configuredCountries.length) throw new Error('Enable NordVPN rotation only after selecting at least one country in the NordVPN tab.');
  const available = new Set((await nordVpn.listNordCountries()).map((country) => country.code));
  const countries = configuredCountries.filter((country) => available.has(country));
  const unavailable = configuredCountries.filter((country) => !available.has(country));
  if (!countries.length) throw new Error(`None of the selected NordVPN countries are available: ${configuredCountries.join(', ')}.`);
  if (unavailable.length) sendAutomationLog(`NordVPN skipped unavailable selected countries: ${unavailable.join(', ')}.`);

  // Only one instance should issue NordVPN connect commands. All instances share
  // the same system VPN connection, so others must not send duplicate connects.
  const shared = await getSharedAutomationState(groupId);
  const isOwner = shared.requestedBy === process.pid || !shared.requestedBy;
  if (!isOwner) {
    // Wait briefly for owner to connect, but never block automation startup forever.
    const deadline = Date.now() + 60_000;
    let status = await nordVpn.getNordVpnStatus().catch(() => undefined);
    while (Date.now() < deadline) {
      if (status?.connected) break;
      await new Promise((resolve) => setTimeout(resolve, 1000));
      status = await nordVpn.getNordVpnStatus().catch(() => undefined);
    }
    if (status?.connected) sendAutomationLog(`NordVPN: using shared connection${status.countryCode ? ` (${status.countryCode})` : ''} (managed by another app instance).`);
    else sendAutomationLog('NordVPN: no shared connection detected yet; continuing (another app instance manages VPN).');
    await pushVpnStatus();
    return;
  }

  // Owner instance connects once. Others reuse the same shared VPN connection.
  const country = rotationMode(cfg) === 'random' ? countries[Math.floor(Math.random() * countries.length)] : countries[0];
  const result = await nordVpn.ensureNordVpnConnected(country, countries);
  if (result.switched) sendAutomationLog(`NordVPN switched ${result.from ? `${result.from} → ` : 'to '}${result.country}.`);
  else sendAutomationLog(`NordVPN already connected to ${result.country}.`);
  await pushVpnStatus();
}

async function rotateVpnAfterSuccessfulRound(_generation: string | undefined, groupId: string) {
  const cfg = await getEffectiveConfig(groupId);
  const enabled = rotationEnabled(cfg);
  const countries = rotationCountries(cfg);
  const every = rotationCount(cfg);
  const mode = rotationMode(cfg);

  // Count successful rounds across instances in this sync group (shared state/lock in nordVpn.ts),
  // so independent groups do not mix rotation counters.
  const result = await nordVpn.rotateAfterSuccessfulRound({ enabled, countries, every, mode, groupId });
  const scope = groupId === DEFAULT_GROUP_ID ? 'total across synced instances' : 'group total';
  if (result.rotated) sendAutomationLog(`NordVPN rotated ${result.from ? `${result.from} → ` : 'to '}${result.country} after ${result.successes} successful round${result.successes === 1 ? '' : 's'} (${scope}).`);
  else if (result.reason === 'waiting') sendAutomationLog(`NordVPN: ${result.successes}/${result.every} successful rounds until the next country switch (${scope}).`);
  else if (result.reason === 'single-country') sendAutomationLog('NordVPN: only one country is selected, so there is nothing to rotate to.');
  await pushVpnStatus();
}

async function syncBrowserSettingsAcrossInstances() {
  const cfg = await getConfig();
  const signature = JSON.stringify(Object.entries(cfg).filter(([key]) => key.startsWith('browser_')).sort(([a], [b]) => a.localeCompare(b)));
  if (signature === lastBrowserConfigSignature) return;
  lastBrowserConfigSignature = signature;
  const { environment } = buildBrowserEnvironment(cfg, null);
  await applyBrowserEnvironment(environment);
}

const notificationsEnabled = async () => {
  try {
    const cfg = await getConfig();
    const raw = (cfg.system_notifications_enabled ?? '1').trim().toLowerCase();
    return !['0', 'false', 'no', 'off'].includes(raw);
  } catch {
    return true;
  }
};

const notifyFailure = async (title: string, body: string) => {
  if (!(await notificationsEnabled())) return;
  if (!Notification.isSupported()) return;
  new Notification({ title, body: body.slice(0, 240) }).show();
};

function startLocalAutomation(generation: string) {
  const groupId = getGroupId();
  if (!win || activeAutomationGeneration === generation) return;
  if (automationStarting || localAutomationRunning) {
    pendingAutomationGeneration = generation;
    return;
  }
  automationStarting = true;
  activeAutomationGeneration = generation;
  activeEventGroupId = groupId;
  void (async () => {
    try {
      await prepareVpnForAutomation(generation, groupId);
      if (groupId !== getGroupId()) return;
      const sharedState = await getSharedAutomationState(groupId);
      if (!sharedState.running || sharedState.generation !== generation || groupId !== getGroupId()) return;
      automationStarting = false;
      localAutomationRunning = true;
      await startAutomation((event) => {
        sendAutomationEvent(event);
        if (event.type === 'run:notify-failed') void notifyFailure('Automation failed', `${event.service}: ${event.error}`);
        if (event.type === 'log' && event.runId === 0 && /^automation error:/i.test(event.message)) {
          void notifyFailure('Automation error', event.message.replace(/^automation error:\s*/i, ''));
        }
        if (event.type === 'temp:open' || event.type === 'temp:address' || event.type === 'temp:code') emitTemp(event);
      }, { groupId, onSuccessfulRound: () => rotateVpnAfterSuccessfulRound(generation, groupId) });
    } catch (error) {
      if (groupId === getGroupId()) sendAutomationLog(`Automation instance failed to start: ${error instanceof Error ? error.message : String(error)}`);
    }
  })().finally(() => {
    localAutomationRunning = false;
    if (activeAutomationGeneration === generation) activeAutomationGeneration = undefined;
    automationStarting = false;
    if (groupId !== getGroupId()) return;
    void pushVpnStatus();
    void getSharedAutomationState(groupId).then((state) => {
      if (groupId !== getGroupId()) return;
      const nextGeneration = state.generation || pendingAutomationGeneration;
      pendingAutomationGeneration = undefined;
      if (state.running && nextGeneration && nextGeneration !== generation) startLocalAutomation(nextGeneration);
    });
  });
}

async function selectedProvider(id?: number) {
  await dbOps.listProviders();
  const cfg = await getEffectiveConfig(getGroupId());
  const firstMultiId = (cfg.selected_tempmail_ids ?? '')
    .split(',')
    .map((v) => Number(v.trim()))
    .find((n) => Number.isFinite(n) && n > 0);
  const providerId = id ?? (cfg.selected_tempmail_id ? Number(cfg.selected_tempmail_id) : firstMultiId ?? null);
  const byId = providerId ? await dbOps.getProvider(providerId) : null;
  const provider = byId?.url
    ? byId
    : await prisma.tempMailProvider.findFirst({ where: { enabled: true, url: { not: '' } }, orderBy: { sortOrder: 'asc' } });
  if (!provider?.url) throw new Error('Select a temp-mail website in Configuration');
  return provider;
}

function createWindow() {
  win = new BrowserWindow({
    width: 1400,
    height: 900,
    title: 'OTP Automation',
    frame: false,
    webPreferences: {
      preload: path.join(__dirname, '../preload/preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  if (process.platform !== 'darwin') win.setMenuBarVisibility(false);
  const window = win;
  const sendMaximized = () => window.webContents.send('window:maximized', window.isMaximized());
  window.on('maximize', sendMaximized);
  window.on('unmaximize', sendMaximized);

  const url = process.env.ELECTRON_RENDERER_URL ?? `file://${path.join(__dirname, '../renderer/index.html')}`;
  void win.loadURL(url);
  tempView.setMainWindow(win);
  serviceView.setMainWindow(win);
  freeBrowser.setMainWindow(win);
  win.on('closed', () => { win = null; });
  win.on('resize', () => { tempView.updateBounds(); serviceView.updateBounds(); freeBrowser.updateBounds(); });
}

function registerIpc() {
  ipcMain.handle('window:openMenu', (event, x: number, y: number) => {
    const window = win;
    if (!window || event.sender !== window.webContents || !Number.isFinite(x) || !Number.isFinite(y)) return;
    const menu = Menu.getApplicationMenu();
    if (!menu) return;
    const zoom = event.sender.getZoomFactor();
    return new Promise<void>((resolve) => {
      menu.popup({ window, x: Math.round(x * zoom), y: Math.round(y * zoom), callback: resolve });
    });
  });
  ipcMain.handle('window:minimize', (event) => {
    if (win && event.sender === win.webContents) win.minimize();
  });
  ipcMain.handle('window:toggleMaximize', (event) => {
    if (!win || event.sender !== win.webContents) return;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
  });
  ipcMain.on('window:close', (event) => {
    if (win && event.sender === win.webContents) win.close();
  });
  ipcMain.handle('window:isMaximized', (event) =>
    !!win && event.sender === win.webContents && win.isMaximized(),
  );

  ipcMain.handle('config:get', () => getEffectiveConfig(getGroupId()));
  ipcMain.handle('config:set', async (_e, key: string, value: string) => {
    const row = await setEffectiveConfig(getGroupId(), key, value);
    if (key.startsWith('browser_')) await syncBrowserSettingsAcrossInstances().catch(() => undefined);
    return row;
  });
  ipcMain.handle('config:setMany', async (_e, values: Record<string, string>) => {
    const rows = await setEffectiveConfigMany(getGroupId(), values);
    if (Object.keys(values).some((key) => key.startsWith('browser_'))) await syncBrowserSettingsAcrossInstances().catch(() => undefined);
    return rows;
  });

  ipcMain.handle('providers:list', () => dbOps.listProviders());
  ipcMain.handle('providers:add', (_e, p: Parameters<typeof dbOps.addProvider>[0]) => dbOps.addProvider(p));
  ipcMain.handle('providers:setEnabled', (_e, id: number, enabled: boolean) => dbOps.setProviderEnabled(id, enabled));

  ipcMain.handle('ranges:list', () => dbOps.listRanges());
  ipcMain.handle('ranges:add', (_e, r: { display: string; country?: string }) => dbOps.addRange(r));
  ipcMain.handle('ranges:delete', (_e, id: number) => dbOps.deleteRange(id));
  ipcMain.handle('ranges:setEnabled', (_e, id: number, enabled: boolean) => dbOps.setRangeEnabled(id, enabled));

  ipcMain.handle('services:list', () => dbOps.listServices());
  ipcMain.handle('serviceSite:open', async (_e, key?: string) => {
    let info: { service: string; url: string; key: string };
    if (key) {
      const services = await dbOps.listServices();
      const service = services.find((s) => s.key === key);
      if (!service) throw new Error(`Unknown service: ${key}`);
      const startUrl = SERVICES[service.key]?.startUrl || serviceView.getStartUrl();
      if (!startUrl) throw new Error(`No start URL configured for ${service.name}`);
      info = { service: service.name, url: startUrl, key: service.key };
    } else {
      info = await selectedService();
    }
    serviceView.rememberStartUrl(info.url);
    await serviceView.openSite(info.url);
    win?.webContents.send('serviceSite:url', info.url);
    return info;
  });
  ipcMain.handle('serviceSite:resolve', () => selectedService());
  ipcMain.handle('serviceSite:reset', () => serviceView.reset());
  ipcMain.handle('serviceSite:attach', (_e, url: string, top?: number) => serviceView.attach(url, top));
  ipcMain.handle('serviceSite:setTop', (_e, top: number) => serviceView.setTop(top));
  ipcMain.handle('serviceSite:navigate', (_e, url: string) => serviceView.navigate(url));
  ipcMain.handle('serviceSite:detach', () => serviceView.detach());
  ipcMain.handle('serviceSite:back', () => serviceView.back());
  ipcMain.handle('serviceSite:forward', () => serviceView.forward());
  ipcMain.handle('serviceSite:reload', () => serviceView.reload());

  ipcMain.handle('runs:list', (_e, limit?: number) => dbOps.listRuns(limit ?? 20));

  ipcMain.handle('smoke:number', async (_e, overrides?: { url?: string; header?: string; rangeId?: string }) => {
    const cfg = await getEffectiveConfig(getGroupId());
    const ranges = await dbOps.listRanges();
    const selectedId = Number(overrides?.rangeId || cfg.selected_range_id || 0);
    const range = ranges.find((r) => r.id === selectedId) ?? ranges[0];
    if (!range) throw new Error('No ranges configured');
    const number = await getNumber({
      url: overrides?.url?.trim() || cfg.number_api_url,
      headerRaw: overrides?.header ?? cfg.number_api_header ?? '',
      rid: range.prefix,
    });
    return { phone: number.phone, range: range.display };
  });

  ipcMain.handle('tempSite:open', async (_e, id?: number) => {
    const provider = await selectedProvider(id);
    tempView.setHomeUrl(provider.url);
    await tempView.openSite(provider.url);
    const address = await tempView.copyAddress().catch(() => tempView.readAddress());
    emitTemp({ type: 'temp:open', service: provider.name, url: provider.url });
    emitTemp({ type: 'temp:address', address });
    return { address, service: provider.name, url: provider.url };
  });
  ipcMain.handle('tempSite:attach', async (_e, url?: string, top?: number) => {
    await tempView.attach(url, top);
    return tempView.getUrl();
  });
  ipcMain.handle('tempSite:setTop', (_e, top: number) => tempView.setTop(top));
  ipcMain.handle('tempSite:navigate', (_e, url: string) => tempView.navigate(url));
  ipcMain.handle('tempSite:detach', () => tempView.detach());
  ipcMain.handle('tempSite:reload', () => tempView.reload());
  ipcMain.handle('tempSite:address', () => tempView.readAddress());
  ipcMain.handle('tempSite:copy', () => tempView.copyAddress());
  ipcMain.handle('tempSite:regenerate', () => tempView.regenerate());
  ipcMain.handle('tempSite:delete', () => {
    tempView.resetStop();
    return tempView.deleteAddress();
  });
  ipcMain.handle('tempSite:messages', () => tempView.listMessages());
  ipcMain.handle('tempSite:openMessage', (_e, index: number) => tempView.openMessage(index));
  ipcMain.handle('tempSite:waitForCode', async (_e, timeoutMs?: number) => {
    tempView.resetStop();
    const found = await tempView.waitForCode(timeoutMs ?? 180_000);
    emitTemp({ type: 'temp:code', code: found.code });
    return found;
  });

  ipcMain.handle('sync:getState', () => getSyncState());
  ipcMain.handle('sync:set', (_e, enabled: boolean) => setSyncEnabled(Boolean(enabled)));

  ipcMain.handle('automation:status', () => ({ ...getSharedAutomationState(getGroupId()), ...getSyncState() }));
  ipcMain.handle('automation:start', async () => {
    try { await requestGlobalAutomationStart(getGroupId()); }
    catch (error) { sendAutomationLog(`Could not start shared automation: ${error instanceof Error ? error.message : String(error)}`); }
  });
  ipcMain.handle('automation:stop', async () => {
    await requestGlobalAutomationStop(getGroupId());
    await stopAutomation();
  });

  // Full browser reset: stop the run, throw away every embedded view/session, then
  // reopen the pages that were visible. New views use empty in-memory partitions.
  ipcMain.handle('browser:reset', async () => {
    await requestGlobalAutomationStop(getGroupId());
    await stopAutomation();
    await resetBrowserViews();
  });

  ipcMain.handle('browser:applyEnvironment', async () => {
    const cfg = await getEffectiveConfig(getGroupId());
    const { environment } = buildBrowserEnvironment(cfg, null);
    await applyBrowserEnvironment(environment);
    return {
      proxyRules: environment.proxyRules || null,
      proxyConfigured: !!environment.proxyRules,
      webrtcGuard: !!environment.webrtcGuard,
    };
  });

  ipcMain.handle('browser:testProxy', async () => {
    const cfg = await getEffectiveConfig(getGroupId());
    const { environment } = buildBrowserEnvironment(cfg, null);
    await applyBrowserEnvironment(environment);
    const url = 'https://api.ipify.org?format=json';
    await freeBrowser.attach(url);
    const status = await getProxyStatus();
    return {
      url,
      proxyRules: environment.proxyRules || null,
      proxyConfigured: !!environment.proxyRules,
      resolvedProxy: status.resolvedProxy,
    };
  });

  ipcMain.handle('freeBrowser:attach', (_e, url: string, top?: number) => freeBrowser.attach(url, top));
  ipcMain.handle('freeBrowser:setTop', (_e, top: number) => freeBrowser.setTop(top));
  ipcMain.handle('freeBrowser:navigate', (_e, url: string) => freeBrowser.navigate(url));
  ipcMain.handle('freeBrowser:detach', () => freeBrowser.detach());
  ipcMain.handle('freeBrowser:back', () => freeBrowser.back());
  ipcMain.handle('freeBrowser:forward', () => freeBrowser.forward());
  ipcMain.handle('freeBrowser:reload', () => freeBrowser.reload());

  ipcMain.handle('nordVpn:status', () => nordVpn.getNordVpnStatus());
  ipcMain.handle('nordVpn:countries', () => nordVpn.listNordCountries());
  ipcMain.handle('nordVpn:openApp', () => nordVpn.openNordVpnApp());
  ipcMain.handle('nordVpn:connect', async (_e, countryCode: string) => {
    const output = await nordVpn.connectNordCountry(countryCode);
    await pushVpnStatus();
    return output;
  });
  ipcMain.handle('nordVpn:disconnect', async () => {
    const output = await nordVpn.disconnectNordVpn();
    await pushVpnStatus();
    return output;
  });
}

app.whenReady().then(async () => {
  await nordVpn.registerNordVpnAppInstance().catch((error) => console.error('[nordvpn] instance registration failed', error));
  const existingMembership = await getInstanceMembership().catch(() => undefined);
  if (existingMembership) syncEnabled = existingMembership.syncEnabled;
  await setInstanceMembership(getGroupId(), syncEnabled).catch(() => undefined);
  instanceHeartbeat = setInterval(() => {
    void setInstanceMembership(getGroupId(), syncEnabled).catch(() => undefined);
  }, 5_000);
  instanceHeartbeat.unref();
  registerIpc();
  createWindow();
  app.on('activate', () => {
    if (!win && !quitCleanupStarted) createWindow();
  });
  stopSharedSync = startSharedAutomationSync({
    getGroupId,
    onEvent: (event) => {
      win?.webContents.send('automation:event', event);
      if (event.type === 'temp:open' || event.type === 'temp:address' || event.type === 'temp:code') emitTemp(event);
    },
    onStart: (generation) => startLocalAutomation(generation),
    onStop: () => { void stopAutomation(); },
  });
  browserConfigSync = setInterval(() => {
    void syncBrowserSettingsAcrossInstances().catch((error) => console.warn('[browser-env] shared setting apply failed', error));
  }, 1500);
  browserConfigSync.unref();
  try {
    await syncBrowserSettingsAcrossInstances();
  } catch (error) {
    console.warn('[browser-env] startup apply failed', error);
  }
});

let quitAfterVpnCleanup = false;
let quitCleanupStarted = false;

app.on('before-quit', (event) => {
  if (quitAfterVpnCleanup) return;
  event.preventDefault();
  if (quitCleanupStarted) return;
  quitCleanupStarted = true;
  void (async () => {
    try {
      const groupId = getGroupId();
      await requestGlobalAutomationStop(groupId);
      await stopAutomation();
      if (instanceHeartbeat) clearInterval(instanceHeartbeat);
      instanceHeartbeat = undefined;
      await removeInstanceMembership().catch(() => undefined);
      await cleanupSoloGroup(groupId).catch(() => undefined);
      stopSharedSync?.();
      if (browserConfigSync) clearInterval(browserConfigSync);
      browserConfigSync = undefined;
      await nordVpn.unregisterNordVpnAppInstanceAndDisconnectIfLast();
    } catch (error) {
      console.error('[nordvpn] disconnect on app exit failed', error);
    } finally {
      quitAfterVpnCleanup = true;
      app.quit();
    }
  })();
});

app.on('window-all-closed', () => {
  stopAutomation();
  if (process.platform !== 'darwin') app.quit();
});
