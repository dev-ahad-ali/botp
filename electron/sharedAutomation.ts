import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { getSharedAppDataPath } from '../server/appDataPath';
import type { AutomationEvent } from '../server/automation/types';

type SharedControl = { generation: string; action: 'start' | 'stop'; requestedAt: number; requestedBy: number };
type SharedEvent = { pid: number; generation: string; event: AutomationEvent };
type SharedVpnClaim = { generation: string; pid: number; token: string; phase: 'prepare' | 'rotate'; action: string; updatedAt: number; roundId?: string };

const runtimeDir = getSharedAppDataPath('runtime');
const vpnClaimPath = path.join(runtimeDir, 'vpn-claim.json');
const controlPath = path.join(runtimeDir, 'automation-control.json');
const stateLock = path.join(runtimeDir, 'automation-control-lock');
const eventsPath = path.join(runtimeDir, 'automation-events.jsonl');
const instanceToken = randomUUID();
let currentGeneration: string | undefined;
let eventOffset = 0;
let lastAction: SharedControl['action'] | undefined;
let pollTimer: NodeJS.Timeout | undefined;
let polling = false;

async function readJson<T>(file: string): Promise<T | undefined> {
  try { return JSON.parse(await fs.readFile(file, 'utf8')) as T; } catch { return undefined; }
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

async function changeControl(update: (current?: SharedControl) => SharedControl | undefined) {
  await acquireStateLock();
  try {
    const current = await readJson<SharedControl>(controlPath);
    const next = update(current);
    if (next) {
      if (next.action === 'start' && next.generation !== current?.generation) await fs.writeFile(eventsPath, '', { mode: 0o600 });
      const tempPath = `${controlPath}.${process.pid}.${instanceToken}.tmp`;
      await fs.writeFile(tempPath, JSON.stringify(next), { mode: 0o600 });
      await fs.rename(tempPath, controlPath);
    }
    return next;
  } finally { await releaseStateLock(); }
}

export async function requestGlobalAutomationStart() {
  const control = await changeControl((current) => current?.action === 'start' ? current : {
    generation: randomUUID(), action: 'start', requestedAt: Date.now(), requestedBy: process.pid,
  });
  if (control?.action === 'start') return control.generation;
  throw new Error('Could not start the shared automation run.');
}

export async function requestGlobalAutomationStop() {
  return changeControl((current) => !current || current.action === 'stop' ? current : {
    ...current, action: 'stop', requestedAt: Date.now(), requestedBy: process.pid,
  });
}

export async function getSharedAutomationState() {
  const control = await readJson<SharedControl>(controlPath);
  return { running: control?.action === 'start', generation: control?.generation, requestedBy: control?.requestedBy };
}

export async function publishAutomationEvent(generation: string, event: AutomationEvent) {
  if (event.type === 'status') return;
  await fs.appendFile(eventsPath, `${JSON.stringify({ pid: process.pid, generation, event } satisfies SharedEvent)}\n`);
}

async function emitSharedEvents(onEvent: (event: AutomationEvent) => void) {
  const bytes = await fs.readFile(eventsPath).catch(() => Buffer.alloc(0));
  if (bytes.length < eventOffset) eventOffset = 0;
  const remaining = bytes.subarray(eventOffset);
  const newline = remaining.lastIndexOf(10);
  if (newline < 0) return;
  const complete = remaining.subarray(0, newline + 1);
  eventOffset += complete.length;
  for (const line of complete.toString('utf8').split('\n')) {
    if (!line) continue;
    try {
      const shared = JSON.parse(line) as SharedEvent;
      if (shared.pid !== process.pid) onEvent(shared.event);
    } catch { /* ignore malformed records */ }
  }
}

export function startSharedAutomationSync(options: {
  onStart: (generation: string) => void;
  onStop: () => void;
  onEvent: (event: AutomationEvent) => void;
}) {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = setInterval(() => {
    if (polling) return;
    polling = true;
    void (async () => {
      const control = await readJson<SharedControl>(controlPath);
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
      // Do NOT mirror other instances' detailed logs/stage/run events into this UI.
      // Each instance runs its own automation; mirroring makes steps/logs look mixed.
      // Still drain the shared events file so it doesn't grow forever.
      eventOffset = (await fs.readFile(eventsPath).catch(() => Buffer.alloc(0))).length;
    })().catch((error) => console.error('[automation-sync] poll failed', error)).finally(() => { polling = false; });
  }, 300);
  pollTimer.unref();
  return () => {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = undefined;
  };
}

export const currentAutomationGeneration = () => currentGeneration;


