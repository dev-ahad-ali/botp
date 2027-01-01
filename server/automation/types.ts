import type { NumberInfo } from '../numbers/client';

export type TempMailEvent =
  | { type: 'temp:open'; service: string; url: string }
  | { type: 'temp:address'; address: string }
  | { type: 'temp:code'; code: string };

export type AutomationEvent =
  | { type: 'status'; running: boolean }
  | { type: 'stage'; stage: 'idle' | 'signup' | 'email-code' | 'phone' | 'done' }
  | { type: 'focus'; tab: 'service' | 'tempsite' }
  | { type: 'log'; runId: number; message: string; data?: unknown }
  | { type: 'run:start'; runId: number; service: string; range: string; pkg: string }
  | { type: 'run:info'; runId: number; phone?: string; email?: string; range?: string }
  | { type: 'run:done'; runId: number; status: 'success' | 'failed' | 'stopped'; error?: string }
  | { type: 'run:notify-failed'; runId: number; service: string; error: string }
  | TempMailEvent;

/** Minimal view contract so service adapters do not depend on Playwright or Electron directly. */
export type ServiceView = {
  goto: (url: string) => Promise<void>;
  /** Force-reloads a URL even when the view already reports it as current. */
  reload?: (url: string) => Promise<void>;
  evaluate: <T>(fn: string, arg?: unknown) => Promise<T>;
  url: () => string;
};

/** Stoppable pause between meaningful automation actions. */
export type StepPause = (ms?: number) => Promise<void>;

export type RunContext = {
  view: ServiceView;
  /** True only when a proxy rule is enabled. */
  proxyEnabled: boolean;
  /** Stoppable sleep helper (milliseconds). */
  stepPause: StepPause;
  /** Resolve a configured wait for this service in milliseconds. `stepKey` matches Config tab wait settings. */
  waitMs: (stepKey: string) => number;
  email: string;
  password: string;
  firstName: string;
  lastName: string;
  number: NumberInfo;
  rangeDisplay: string;
  /** Fetches another number from the same range, for services that retry phone submissions. */
  getNumber: () => Promise<NumberInfo>;
  /** Alias for getNumber (newer services). */
  getNextNumber: () => Promise<NumberInfo>;
  /** Returns the currently active range display (may change after getNextNumber rotates). */
  getCurrentRange?: () => string;
  getCode: () => Promise<string>;
  registration: { firstName: string; lastName: string; password: string };
  tempMail?: {
    address: string;
    waitForCode: (timeoutMs?: number) => Promise<{ code: string; message?: { subject?: string; preview?: string; body?: string } } | string>;
    waitForTwilioCode: (timeoutMs?: number) => Promise<{ code: string; message?: { subject?: string; preview?: string; body?: string } }>;
    waitForAgodaCode: (timeoutMs?: number) => Promise<{ code: string; message?: { subject?: string; preview?: string; body?: string } }>;
    waitForStripeCode: (timeoutMs?: number) => Promise<{ code: string; message?: { subject?: string; preview?: string; body?: string } }>;
    waitForStripeVerifyLink: (timeoutMs?: number) => Promise<{ url: string; message?: { subject?: string; preview?: string; body?: string } }>;
  };
  log: (msg: string, data?: unknown) => Promise<void>;
  stop: () => boolean;
  /** Read a raw config value for service-specific settings. */
  getConfig?: (key: string) => string | undefined;
  waitForStart?: (stage?: string) => Promise<void>;
};

export interface AutomationService {
  key: string;
  name: string;
  startUrl: string;
  /** Services that need a temporary email/code. Defaults to true for existing adapters. */
  usesTempMail?: boolean;
  /** Recreate the browser session between every round instead of only reloading the URL. */
  resetBrowserPerRound?: boolean;
  /** Keep the current browser session and page intact (no reload on start/stop/retry and no browser reset). */
  preserveSession?: boolean;
  /** Never reload/reset the browser on round failure; recover by rotating range / getting a new number instead. */
  noResetOnFailure?: boolean;
  /** Rotate to the next range after this many generated numbers (across rounds and retries). */
  rotateRangeEveryNumbers?: number;
  /** Optional hook used after a reset to confirm the form is ready before the next run. */
  waitForStart?(view: ServiceView, stop: () => boolean, timeoutMs?: number, proxyEnabled?: boolean, waitMs?: (stepKey: string) => number): Promise<void>;
  run(ctx: RunContext): Promise<void | string>;
}
