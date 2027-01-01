import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getSharedAppDataPath } from '../server/appDataPath';
import { DEFAULT_GROUP_ID } from '../server/config';
import type { AutomationEvent } from '../server/automation/types';

export { DEFAULT_GROUP_ID };

type SharedControl = { generation: string; action: 'start' | 'stop'; requestedAt: number; requestedBy: number };
type SharedEvent = { pid: number; generation: string; event: AutomationEvent };
export type InstanceMembership = { groupId: string; syncEnabled: boolean; heartbeat: number };
type InstanceMap = Record<string, InstanceMembership>;

const runtimeDir = getSharedAppDataPath('runtime');
const groupsDir = path.join(runtimeDir, 'groups');
const instancesPath = path.join(runtimeDir, 'instances.json');
const stateLock = path.join(runtimeDir, 'automation-control-lock');
const instanceToken = randomUUID();
const eventOffsets = new Map<string, number>();
const readyEventsDirs = new Set<string>();
let currentGeneration: string | undefined;
let lastAction: SharedControl['action'] | undefined;
let pollGroupId: string | undefined;
let pollTimer: NodeJS.Timeout | undefined;
let polling = false;

export const safeGroupId = (groupId: string) => groupId.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || DEFAULT_GROUP_ID;
export const soloGroupId = (pid: number = process.pid) => `solo-${pid}`;

function pathsForGroup(groupId: string) {
  if (groupId === DEFAULT_GROUP_ID) {
    return {
      control: path.join(runtimeDir, 'automation-control.json'),
      events: path.join(runtimeDir, 'automation-events.jsonl'),
    };
  }
  const dir = path.join(groupsDir, safeGroupId(groupId));
  return {
    control: path.join(dir, 'automation-control.json'),
    events: path.join(dir, 'automation-events.jsonl'),
  };
}

async function readJson<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T; } catch { return undefined; }
}

async function writeAtomic(file: string, content: string) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = `${file}.${process.pid}.${instanceToken}.tmp`;
  await fs.writeFile(temp, content, { mode: 0o600 });
  await fs.rename(temp, file);
}

async function acquireStateLock() {
  await fs.mkdir(runtimeDir, { recursive: true });
  const deadline = Date.now() + 15_000;
  while (true) {
    try {
      await fs.mkdir(stateLock);
      await fs.writeFile(path.join(stateLock, 'owner.json'), JSON.stringify({ pid: process.pid, token: instanceToken }));
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const owner = await readJson<{ pid: number }>(path.join(stateLock, 'owner.json'));
      if (owner?.pid) {
        try { process.kill(owner.pid, 0); }
        catch (aliveError) {
          if ((aliveError as NodeJS.ErrnoException).code !== 'EPERM') await fs.rm(stateLock, { recursive: true, force: true });
        }
      } else {
        const info = await fs.stat(stateLock).catch(() => undefined);
        if (info && Date.now() - info.mtimeMs > 10_000) await fs.rm(stateLock, { recursive: true, force: true });
      }
      if (Date.now() >= deadline) throw new Error('Timed out waiting for shared automation control.');
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
}

async function releaseStateLock() {
  const owner = await readJson<{ pid: number; token: string }>(path.join(stateLock, 'owner.json'));
  if (owner?.pid === process.pid && owner.token === instanceToken) await fs.rm(stateLock, { recursive: true, force: true });
}

async function changeControl(groupId: string, update: (current?: SharedControl) => SharedControl | undefined) {
  const { control, events } = pathsForGroup(groupId);
  await acquireStateLock();
  try {
    const current = await readJson<SharedControl>(control);
    const next = update(current);
    if (next) {
      if (next.action === 'start' && next.generation !== current?.generation) await writeAtomic(events, '');
      await writeAtomic(control, JSON.stringify(next));
    }
    return next;
  } finally { await releaseStateLock(); }
}

export async function requestGlobalAutomationStart(groupId: string = DEFAULT_GROUP_ID) {
  const control = await changeControl(groupId, (current) => current?.action === 'start' ? current : {
    generation: randomUUID(), action: 'start', requestedAt: Date.now(), requestedBy: process.pid,
  });
  if (control?.action === 'start') return control.generation;
  throw new Error('Could not start the shared automation run.');
}

export async function requestGlobalAutomationStop(groupId: string = DEFAULT_GROUP_ID) {
  return changeControl(groupId, (current) => !current || current.action === 'stop' ? current : {
    ...current, action: 'stop', requestedAt: Date.now(), requestedBy: process.pid,
  });
}

export async function getSharedAutomationState(groupId: string = DEFAULT_GROUP_ID) {
  const control = await readJson<SharedControl>(pathsForGroup(groupId).control);
  return { running: control?.action === 'start', generation: control?.generation, requestedBy: control?.requestedBy };
}

export async function publishAutomationEvent(groupId: string, generation: string, event: AutomationEvent) {
  if (event.type === 'status') return;
  const eventsPath = pathsForGroup(groupId).events;
  const dir = path.dirname(eventsPath);
  if (!readyEventsDirs.has(dir)) {
    await fs.mkdir(dir, { recursive: true });
    readyEventsDirs.add(dir);
  }
  await fs.appendFile(eventsPath, `${JSON.stringify({ pid: process.pid, generation, event } satisfies SharedEvent)}\n`);
}

async function drainSharedEvents(groupId: string) {
  // Do NOT mirror other instances' detailed logs/stage/run events into this UI.
  // Each instance runs its own automation; mirroring makes steps/logs look mixed.
  // Still drain the group's events file so it doesn't grow forever.
  const bytes = await fs.readFile(pathsForGroup(groupId).events).catch(() => Buffer.alloc(0));
  eventOffsets.set(groupId, bytes.length);
}

async function liveProcess(pid: number) {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === 'EPERM'; }
}

async function readInstances(): Promise<InstanceMap> {
  const map = await readJson<InstanceMap>(instancesPath) ?? {};
  const now = Date.now();
  for (const [key, value] of Object.entries(map)) {
    const pid = Number(key);
    if (!Number.isInteger(pid) || pid <= 0 || now - value.heartbeat > 120_000 || !(await liveProcess(pid))) delete map[key];
  }
  return map;
}

async function changeInstances(update: (current: InstanceMap) => InstanceMap) {
  await acquireStateLock();
  try {
    const next = update(await readInstances());
    await writeAtomic(instancesPath, JSON.stringify(next));
    return next;
  } finally { await releaseStateLock(); }
}

export async function getInstanceMembership(pid: number = process.pid): Promise<InstanceMembership | undefined> {
  const map = await readInstances();
  return map[String(pid)];
}

export async function setInstanceMembership(groupId: string, syncEnabled: boolean) {
  return changeInstances((current) => ({
    ...current,
    [String(process.pid)]: { groupId, syncEnabled, heartbeat: Date.now() },
  }));
}

export async function removeInstanceMembership() {
  return changeInstances((current) => {
    delete current[String(process.pid)];
    return current;
  });
}

export async function cleanupSoloGroup(groupId: string) {
  if (!groupId.startsWith('solo-')) return;
  await fs.rm(path.join(groupsDir, safeGroupId(groupId)), { recursive: true, force: true });
  eventOffsets.delete(groupId);
}

/** Clears this process's poll state so a group switch is evaluated fresh. */
export function resetLocalSyncState() {
  currentGeneration = undefined;
  lastAction = undefined;
  pollGroupId = undefined;
}

export function startSharedAutomationSync(options: {
  getGroupId: () => string;
  onStart: (generation: string) => void;
  onStop: () => void;
  onEvent: (event: AutomationEvent) => void;
}) {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (polling) return;
    polling = true;
    void (async () => {
      const groupId = options.getGroupId();
      if (groupId !== pollGroupId) {
        pollGroupId = groupId;
        currentGeneration = undefined;
        lastAction = undefined;
        const bytes = await fs.readFile(pathsForGroup(groupId).events).catch(() => Buffer.alloc(0));
        eventOffsets.set(groupId, bytes.length);
      }
      const control = await readJson<SharedControl>(pathsForGroup(groupId).control);
      const action = control?.action;
      const generation = control?.generation;
      if (action === 'start' && generation && (generation !== currentGeneration || lastAction !== 'start')) {
        currentGeneration = generation;
        lastAction = 'start';
        options.onEvent({ type: 'status', running: true });
        options.onStart(generation);
      } else if (action === 'stop' && (generation !== currentGeneration || lastAction !== 'stop')) {
        currentGeneration = generation;
        lastAction = 'stop';
        options.onEvent({ type: 'status', running: false });
        options.onEvent({ type: 'stage', stage: 'idle' });
        options.onStop();
      }
      await drainSharedEvents(groupId);
    })().catch((error) => console.error('[automation-sync] poll failed', error)).finally(() => { polling = false; });
  }, 300);
  pollTimer.unref();
  return () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = undefined;
  };
}

export const currentAutomationGeneration = () => currentGeneration;
