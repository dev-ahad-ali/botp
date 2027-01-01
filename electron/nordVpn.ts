import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getSharedAppDataPath } from '../server/appDataPath';
import { DEFAULT_GROUP_ID } from '../server/config';

const execFileAsync = promisify(execFile);
const supported = process.platform === 'linux' || process.platform === 'win32';
const controlLockDir = getSharedAppDataPath('runtime', 'nordvpn-control-lock');
const instancesDir = getSharedAppDataPath('runtime', 'nordvpn-instances');
const defaultRotationStateFile = getSharedAppDataPath('runtime', 'nordvpn-rotation.json');
const groupRotationDir = getSharedAppDataPath('runtime', 'groups');
const safeGroupId = (groupId: string) => groupId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || DEFAULT_GROUP_ID;
const rotationStatePath = (groupId: string) => groupId === DEFAULT_GROUP_ID
  ? defaultRotationStateFile
  : path.join(groupRotationDir, safeGroupId(groupId), 'nordvpn-rotation.json');
const connectionStateFile = getSharedAppDataPath('runtime', 'nordvpn-connection.json');
let lockToken: string | undefined;
let instanceHeartbeat: NodeJS.Timeout | undefined;
let registeredInstance = false;
let heartbeatWrite = Promise.resolve();

export type NordVpnState = {
  supported: boolean; installed: boolean; signedIn: boolean; connected: boolean;
  server?: string; location?: string; countryCode?: string; message?: string;
};
export type NordCountry = { code: string; name: string };
export type NordRotationResult = {
  rotated: boolean; country?: string; from?: string; output?: string;
  successes: number; every: number; reason?: string;
};

const countryNames: Record<string, string> = {
  AL: 'Albania', AR: 'Argentina', AU: 'Australia', AT: 'Austria', BE: 'Belgium', BA: 'Bosnia and Herzegovina', BR: 'Brazil', BG: 'Bulgaria', CA: 'Canada', CL: 'Chile', CO: 'Colombia', CR: 'Costa Rica', HR: 'Croatia', CY: 'Cyprus', CZ: 'Czech Republic', DK: 'Denmark', EE: 'Estonia', FI: 'Finland', FR: 'France', GE: 'Georgia', DE: 'Germany', GR: 'Greece', HK: 'Hong Kong', HU: 'Hungary', IS: 'Iceland', IN: 'India', ID: 'Indonesia', IE: 'Ireland', IL: 'Israel', IT: 'Italy', JP: 'Japan', LV: 'Latvia', LT: 'Lithuania', LU: 'Luxembourg', MY: 'Malaysia', MX: 'Mexico', MD: 'Moldova', NL: 'Netherlands', NZ: 'New Zealand', MK: 'North Macedonia', NO: 'Norway', PL: 'Poland', PT: 'Portugal', RO: 'Romania', RS: 'Serbia', SG: 'Singapore', SK: 'Slovakia', SI: 'Slovenia', ZA: 'South Africa', KR: 'South Korea', ES: 'Spain', SE: 'Sweden', CH: 'Switzerland', TW: 'Taiwan', TH: 'Thailand', TR: 'Turkey', UA: 'Ukraine', AE: 'United Arab Emirates', GB: 'United Kingdom', UK: 'United Kingdom', US: 'United States', VN: 'Vietnam', BD: 'Bangladesh', PK: 'Pakistan', NG: 'Nigeria', KE: 'Kenya', EG: 'Egypt', MA: 'Morocco', PH: 'Philippines', QA: 'Qatar', SA: 'Saudi Arabia', UY: 'Uruguay', PE: 'Peru', PA: 'Panama', AM: 'Armenia', KZ: 'Kazakhstan', LK: 'Sri Lanka', TN: 'Tunisia', GH: 'Ghana', MU: 'Mauritius', ME: 'Montenegro', LI: 'Liechtenstein', MC: 'Monaco', AD: 'Andorra', MT: 'Malta', PR: 'Puerto Rico', BS: 'Bahamas', TT: 'Trinidad and Tobago', EC: 'Ecuador', PY: 'Paraguay', HN: 'Honduras', SV: 'El Salvador', NI: 'Nicaragua', BO: 'Bolivia', JM: 'Jamaica', ZW: 'Zimbabwe', UG: 'Uganda', RW: 'Rwanda', CW: 'Curacao', XK: 'Kosovo', PS: 'Palestine', MO: 'Macao'
};

// Additional countries returned by the Linux CLI. Keep the same ISO alpha-2
// identifiers used by the rotation settings and the NordVPN connect command.
Object.assign(countryNames, {
  AF: 'Afghanistan', DZ: 'Algeria', AO: 'Angola', AG: 'Antigua and Barbuda', AZ: 'Azerbaijan', BH: 'Bahrain', BB: 'Barbados', BZ: 'Belize', BJ: 'Benin', BM: 'Bermuda', BT: 'Bhutan', BW: 'Botswana', BN: 'Brunei Darussalam', BF: 'Burkina Faso', KH: 'Cambodia', CV: 'Cape Verde', KY: 'Cayman Islands', TD: 'Chad', KM: 'Comoros', CU: 'Cuba', DM: 'Dominica', DO: 'Dominican Republic', SV: 'El Salvador', ET: 'Ethiopia', FJ: 'Fiji', GM: 'Gambia', GU: 'Guam', GT: 'Guatemala', GN: 'Guinea', GY: 'Guyana', HT: 'Haiti', HN: 'Honduras', IQ: 'Iraq', IM: 'Isle of Man', JM: 'Jamaica', JE: 'Jersey', JO: 'Jordan', KW: 'Kuwait', KG: 'Kyrgyzstan', LA: "Lao People's Democratic Republic", LB: 'Lebanon', LR: 'Liberia', LY: 'Libya', MG: 'Madagascar', MW: 'Malawi', MV: 'Maldives', MR: 'Mauritania', MD: 'Moldova', MN: 'Mongolia', MS: 'Montserrat', MZ: 'Mozambique', MM: 'Myanmar', NP: 'Nepal', NI: 'Nicaragua', PA: 'Panama', PG: 'Papua New Guinea', PR: 'Puerto Rico', LC: 'Saint Lucia', SN: 'Senegal', SC: 'Seychelles', SL: 'Sierra Leone', SO: 'Somalia', SR: 'Suriname', TJ: 'Tajikistan', TZ: 'Tanzania', TT: 'Trinidad and Tobago', TN: 'Tunisia', AE: 'United Arab Emirates', UZ: 'Uzbekistan', VE: 'Venezuela', YE: 'Yemen', ZM: 'Zambia', MK: 'North Macedonia', KR: 'South Korea', HK: 'Hong Kong', CZ: 'Czech Republic', BA: 'Bosnia and Herzegovina', CD: 'Congo, The Democratic Republic of the', CG: 'Congo', CI: "Cote d'Ivoire", VA: 'Vatican City', PS: 'Palestine', XK: 'Kosovo', MO: 'Macao', SA: 'Saudi Arabia', UG: 'Uganda', ZW: 'Zimbabwe', RW: 'Rwanda', CW: 'Curacao'
} satisfies Record<string, string>);

function isSupportedPlatform() { return supported; }
function windowsExeCandidates() {
  const programFiles = process.env.ProgramW6432 || process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';
  return [path.join(programFiles, 'NordVPN', 'NordVPN.exe'), path.join(programFiles, 'NordVPN', 'nordvpn.exe'), path.join(programFilesX86, 'NordVPN', 'NordVPN.exe'), path.join(programFilesX86, 'NordVPN', 'nordvpn.exe')];
}
async function resolveCli(): Promise<{ command: string; cwd?: string }> {
  if (process.platform === 'linux') return { command: 'nordvpn' };
  if (process.platform === 'win32') {
    for (const candidate of windowsExeCandidates()) {
      try { await fs.access(candidate); return { command: candidate, cwd: path.dirname(candidate) }; } catch { /* continue */ }
    }
    return { command: 'nordvpn.exe' };
  }
  throw new Error('NordVPN integration supports Windows and Linux.');
}

async function runCli(args: string[]) {
  const { command, cwd } = await resolveCli();
  try { return (await execFileAsync(command, args, { cwd, timeout: 120_000, maxBuffer: 2 * 1024 * 1024, windowsHide: true })).stdout.trim(); }
  catch (error) {
    const e = error as { message?: string; stderr?: string };
    throw new Error((e.stderr || e.message || 'NordVPN command failed').trim());
  }
}

async function withControlLock<T>(action: () => Promise<T>): Promise<T> {
  await fs.mkdir(path.dirname(controlLockDir), { recursive: true });
  const token = `${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const deadline = Date.now() + 120_000;
  while (true) {
    try {
      await fs.mkdir(controlLockDir);
      await fs.writeFile(path.join(controlLockDir, 'owner.json'), JSON.stringify({ pid: process.pid, token }));
      lockToken = token;
      break;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      let lockOwner: { pid?: number } | undefined;
      try { lockOwner = JSON.parse(await fs.readFile(path.join(controlLockDir, 'owner.json'), 'utf8')); } catch { /* lock creator may still be writing */ }
      if (lockOwner?.pid) {
        try { process.kill(lockOwner.pid, 0); }
        catch (aliveError) {
          if ((aliveError as NodeJS.ErrnoException).code !== 'EPERM') await fs.rm(controlLockDir, { recursive: true, force: true });
        }
      } else {
        const lockInfo = await fs.stat(controlLockDir).catch(() => undefined);
        if (lockInfo && Date.now() - lockInfo.mtimeMs > 10_000) await fs.rm(controlLockDir, { recursive: true, force: true });
      }
      if (Date.now() >= deadline) throw new Error('Timed out waiting for another NordVPN command to finish.');
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  try { return await action(); }
  finally {
    const held = await fs.readFile(path.join(controlLockDir, 'owner.json'), 'utf8').then((raw) => JSON.parse(raw).token === token).catch(() => false);
    if (held && lockToken === token) await fs.rm(controlLockDir, { recursive: true, force: true });
    lockToken = undefined;
  }
}

async function cachedConnection(): Promise<{ connected?: boolean; countryCode?: string; server?: string }> {
  try { return JSON.parse(await fs.readFile(connectionStateFile, 'utf8')); } catch { return {}; }
}
async function saveConnection(value: { connected: boolean; countryCode?: string; server?: string }) {
  await fs.mkdir(path.dirname(connectionStateFile), { recursive: true });
  const temp = `${connectionStateFile}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify({ ...value, updatedAt: Date.now() }), { mode: 0o600 });
  await fs.rename(temp, connectionStateFile);
}

async function statusUnlocked(): Promise<NordVpnState> {
  if (!supported) return { supported: false, installed: false, signedIn: false, connected: false, message: 'NordVPN supports Windows and Linux in this app.' };
  if (process.platform === 'win32') {
    const cached = await cachedConnection();
    let installed = false;
    for (const candidate of windowsExeCandidates()) {
      try { await fs.access(candidate); installed = true; break; } catch { /* check the next install location */ }
    }
    if (!installed) {
      try { await execFileAsync('where.exe', ['nordvpn.exe'], { timeout: 8_000, windowsHide: true }); installed = true; }
      catch { /* NordVPN is not installed or its command is not on PATH. */ }
    }
    let adapterConnected: boolean | undefined;
    try {
      const script = "$a = Get-NetAdapter -IncludeHidden | Where-Object { $_.Name -match 'NordLynx|NordVPN|TAP' -or $_.InterfaceDescription -match 'NordLynx|NordVPN|TAP-NordVPN' } | Select-Object -First 1; if ($a) { $a.Status }";
      const result = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 8_000, windowsHide: true });
      if (result.stdout.trim()) adapterConnected = result.stdout.trim().toLowerCase() === 'up';
    } catch { /* Windows PowerShell may not be available in restricted environments. */ }
    const connected = adapterConnected ?? cached.connected ?? false;
    if (cached.connected !== connected) await saveConnection({ connected, countryCode: cached.countryCode, server: cached.server });
    return {
      supported: true, installed, signedIn: installed, connected,
      countryCode: cached.countryCode, server: cached.server,
      location: cached.countryCode ? countryNames[cached.countryCode] : undefined,
      message: installed ? undefined : 'NordVPN was not found. Install and sign in to the NordVPN Windows app first.',
    };
  }
  try {
    const output = await runCli(['status']);
    const lower = output.toLowerCase();
    const server = output.match(/(?:server|connected to)\s*:?\s*([^\n]+)/i)?.[1]?.trim();
    const countryCode = server?.match(/\b([A-Z]{2})(?:#|\b)/)?.[1] || server?.match(/^([a-z]{2})\d+/i)?.[1]?.toUpperCase();
    const location = output.match(/(?:country|location)\s*:\s*([^\n]+)/i)?.[1]?.trim() || server;
    const connected = /connected|protected/.test(lower) && !/disconnected|not connected|unprotected/.test(lower);
    const signedIn = !/not logged in|not signed in|unauthenticated|log in to your account/.test(lower);
    await saveConnection({ connected, countryCode, server });
    return { supported: true, installed: true, signedIn, connected, server, location, countryCode };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const cached = await cachedConnection();
    const missing = /enoent|not recognized|not found|no such file/i.test(message);
    return { supported: true, installed: !missing, signedIn: false, connected: cached.connected ?? false, countryCode: cached.countryCode, server: cached.server, message };
  }
}

async function connectUnlocked(countryCode: string) {
  const code = countryCode.trim().toUpperCase();
  if (!/^[A-Z]{2}$/.test(code)) throw new Error(`Unsupported NordVPN country code: ${countryCode}`);
  let name = countryNames[code];
  if (process.platform === 'win32') {
    if (!name) throw new Error(`NordVPN did not list a country for code ${code}.`);
  }
  const output = process.platform === 'win32'
    ? await runCli(['-c', '-g', name])
    : await runCli(['connect', code.toLowerCase()]);
  await saveConnection({ connected: true, countryCode: code, server: output });
  return output;
}
async function disconnectUnlocked() {
  const output = await runCli(process.platform === 'win32' ? ['-d'] : ['disconnect']);
  await saveConnection({ connected: false });
  return output;
}

async function waitForCountry(expected: string, previous?: string) {
  const deadline = Date.now() + 25_000;
  let last = await statusUnlocked();
  while (Date.now() < deadline) {
    if (last.connected && (last.countryCode === expected || !last.countryCode || (previous && last.countryCode !== previous))) return last;
    if (process.platform === 'win32' && (await cachedConnection()).countryCode === expected) return last;
    await new Promise((resolve) => setTimeout(resolve, 700));
    last = await statusUnlocked();
  }
  throw new Error(`NordVPN did not switch to ${expected} (current: ${last.countryCode || last.server || 'unknown'})`);
}

export const normalizeCountryCodes = (value: string) => [...new Set(value.split(/[\s,;]+/).map((part) => part.trim().toUpperCase()).filter((part) => /^[A-Z]{2}$/.test(part)))];
function parseCountryList(output: string): NordCountry[] {
  const found = new Map<string, string>();
  const plainOutput = output.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r/g, '');
  const codeByName = new Map(Object.entries(countryNames).map(([code, name]) => [name.toLowerCase(), code]));
  codeByName.set('libyan arab jamahiriya', 'LY');
  codeByName.set('lao peoples democratic republic', 'LA');
  codeByName.set('cape verde', 'CV');
  // `nordvpn countries` on Linux emits one country name per line, usually
  // with underscores in multiword names (it does not include ISO codes).
  for (const line of plainOutput.split('\n')) {
    const cleaned = line.trim().replace(/[│|]+/g, ' ').replace(/\s+/g, ' ');
    if (!cleaned) continue;
    const trailingCode = cleaned.match(/^(.+?)\s+\(?([A-Z]{2})\)?$/);
    const leadingCode = cleaned.match(/^([A-Z]{2})\s+(.+)$/);
    const match = trailingCode
      ? { code: trailingCode[2], name: trailingCode[1].trim() }
      : leadingCode
        ? { code: leadingCode[1], name: leadingCode[2].trim() }
        : undefined;
    if (match) {
      found.set(match.code, match.name.replace(/^[-:–]\s*/, ''));
      continue;
    }
    const name = cleaned.replace(/_/g, ' ');
    const code = codeByName.get(name.toLowerCase().replace(/[']/g, ''));
    if (code) found.set(code, name);
  }
  return [...found].map(([code, name]) => ({ code, name }));
}
export function chooseNextCountry(countries: string[], current: string | undefined, mode: 'cycle' | 'random') {
  if (!countries.length) return undefined;
  if (mode === 'random') {
    const options = countries.length > 1 ? countries.filter((country) => country !== current) : countries;
    return options[Math.floor(Math.random() * options.length)];
  }
  const index = current ? countries.indexOf(current) : -1;
  return countries[(index + 1) % countries.length];
}

export const getNordVpnStatus = () => withControlLock(statusUnlocked);
export const connectNordCountry = (country: string) => withControlLock(async () => {
  const previous = (await statusUnlocked()).countryCode;
  const output = await connectUnlocked(country);
  await waitForCountry(country.trim().toUpperCase(), previous);
  return output;
});
export const disconnectNordVpn = () => withControlLock(disconnectUnlocked);

export async function listNordCountries(): Promise<NordCountry[]> {
  if (!supported) throw new Error('NordVPN integration supports Windows and Linux.');
  if (process.platform === 'win32') {
    const seenNames = new Set<string>();
    return Object.entries(countryNames)
      .filter(([code, name]) => {
        if (code === 'GB' && name === 'United Kingdom') return false;
        if (seenNames.has(name)) return false;
        seenNames.add(name);
        return true;
      })
      .map(([code, name]) => ({ code, name }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }
  return withControlLock(async () => {
    const output = await runCli(['countries']);
    return parseCountryList(output);
  });
}

export async function ensureNordVpnConnected(country: string, keepIfIn: string[] = []) {
  return withControlLock(async () => {
    const status = await statusUnlocked();
    if (!status.installed) throw new Error(status.message || 'Install the NordVPN app before starting automation.');
    if (!status.signedIn) throw new Error(status.message || 'Sign in to the NordVPN app before starting automation.');
    const current = status.countryCode || (await cachedConnection()).countryCode;
    const wanted = country.trim().toUpperCase();
    if (status.connected && current && (current === wanted || keepIfIn.includes(current))) return { switched: false, country: current };
    const output = await connectUnlocked(wanted);
    await waitForCountry(wanted, current);
    return { switched: true, country: wanted, from: current, output };
  });
}

async function readRotationState(rotationStateFile: string): Promise<{ signature?: string; successes?: number; lastCountryCode?: string }> {
  try { return JSON.parse(await fs.readFile(rotationStateFile, 'utf8')); } catch { return {}; }
}
async function writeRotationState(rotationStateFile: string, value: object) {
  await fs.mkdir(path.dirname(rotationStateFile), { recursive: true });
  const temp = `${rotationStateFile}.${process.pid}.tmp`;
  await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await fs.rename(temp, rotationStateFile);
}

export async function rotateAfterSuccessfulRound(config: { enabled: boolean; countries: string[]; every: number; mode: 'cycle' | 'random'; groupId?: string }): Promise<NordRotationResult> {
  const rotationStateFile = rotationStatePath(config.groupId ?? DEFAULT_GROUP_ID);
  return withControlLock(async () => {
    let countries = normalizeCountryCodes(config.countries.join(','));
    const available = process.platform === 'win32'
      ? new Set(Object.keys(countryNames))
      : new Set(parseCountryList(await runCli(['countries'])).map((country) => country.code));
    countries = countries.filter((country) => available.has(country));
    if (!config.enabled || !countries.length) { await writeRotationState(rotationStateFile, { signature: '', successes: 0 }); return { rotated: false, successes: 0, every: 0, reason: 'rotation-disabled' }; }
    const every = Math.max(1, Math.floor(config.every));
    const signature = JSON.stringify([countries, every, config.mode]);
    const state = await readRotationState(rotationStateFile);
    const successes = (state.signature === signature ? Number(state.successes) || 0 : 0) + 1;
    if (successes < every) { await writeRotationState(rotationStateFile, { signature, successes, lastCountryCode: state.lastCountryCode }); return { rotated: false, successes, every, reason: 'waiting' }; }
    const status = await statusUnlocked();
    if (!status.connected) { await writeRotationState(rotationStateFile, { signature, successes, lastCountryCode: state.lastCountryCode }); throw new Error(status.message || 'NordVPN is disconnected; rotation was skipped.'); }
    const current = status.countryCode || state.lastCountryCode || (await cachedConnection()).countryCode;
    const next = chooseNextCountry(countries, current, config.mode);
    if (!next) throw new Error('No valid country is selected for NordVPN rotation.');
    if (countries.length === 1 || next === current) {
      await writeRotationState(rotationStateFile, { signature, successes: 0, lastCountryCode: current });
      return { rotated: false, from: current, successes: every, every, reason: 'single-country' };
    }
    const output = await connectUnlocked(next);
    await waitForCountry(next, current);
    await writeRotationState(rotationStateFile, { signature, successes: 0, lastCountryCode: next });
    return { rotated: true, country: next, from: current, output, successes: every, every };
  });
}

async function liveProcess(pid: number) {
  try { process.kill(pid, 0); return true; } catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

export async function registerNordVpnAppInstance() {
  if (!supported) return;
  await withControlLock(async () => {
    await fs.mkdir(instancesDir, { recursive: true });
    await fs.writeFile(path.join(instancesDir, String(process.pid)), String(Date.now()), { mode: 0o600 });
  });
  registeredInstance = true;
  instanceHeartbeat = setInterval(() => {
    heartbeatWrite = heartbeatWrite.then(() => fs.writeFile(path.join(instancesDir, String(process.pid)), String(Date.now()))).catch(() => undefined);
  }, 5_000);
  instanceHeartbeat.unref();
}

export async function unregisterNordVpnAppInstanceAndDisconnectIfLast() {
  if (!supported) return;
  if (instanceHeartbeat) clearInterval(instanceHeartbeat);
  instanceHeartbeat = undefined;
  if (!registeredInstance) return;
  await heartbeatWrite;
  await withControlLock(async () => {
    await fs.rm(path.join(instancesDir, String(process.pid)), { force: true });
    const entries = await fs.readdir(instancesDir).catch(() => []);
    let anotherInstance = false;
    for (const entry of entries) {
      const pid = Number(entry);
      if (!Number.isInteger(pid) || pid <= 0 || !(await liveProcess(pid))) await fs.rm(path.join(instancesDir, entry), { force: true });
      else anotherInstance = true;
    }
    if (!anotherInstance) {
      const state = await statusUnlocked();
      if (state.connected) await disconnectUnlocked();
    }
  });
  registeredInstance = false;
}

export function openNordVpnApp(): Promise<string> {
  if (!supported) return Promise.reject(new Error('NordVPN integration supports Windows and Linux.'));
  if (process.platform === 'linux') return new Promise((resolve, reject) => {
    const child = spawn('nordvpn', ['login'], { detached: true, stdio: 'ignore' });
    child.once('error', (error) => reject(new Error(`Could not start NordVPN login: ${error.message}`)));
    child.once('spawn', () => { child.unref(); resolve('NordVPN login opened. Complete sign-in in the browser, then refresh status.'); });
  });
  return resolveCli().then(({ command }) => new Promise((resolve, reject) => {
    const child = spawn(command, [], { detached: true, stdio: 'ignore', windowsHide: false });
    child.once('error', (error) => reject(new Error(`Could not open NordVPN: ${error.message}`)));
    child.once('spawn', () => { child.unref(); resolve('Opened NordVPN. Sign in there, then refresh status.'); });
  }));
}
