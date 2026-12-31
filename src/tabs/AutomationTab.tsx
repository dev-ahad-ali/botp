import { useCallback, useEffect, useRef, useState } from 'react';
import { Badge, Button, Card } from '../components/ui';
import { api, type AutomationEvent, type RunRow } from '../lib/ipc';
import { useAppStore } from '../store/appStore';

type Current = { service?: string; range?: string; pkg?: string; phone?: string; email?: string };

export default function AutomationTab() {
  const running = useAppStore((s) => s.running);
  const [logs, setLogs] = useState<string[]>([]);
  const [current, setCurrent] = useState<Current | null>(null);
  const [runs, setRuns] = useState<RunRow[]>([]);
  const [attempt, setAttempt] = useState(0);
  const [tempMail, setTempMail] = useState('Selected temp-mail site');
  const [rangeLabels, setRangeLabels] = useState<Record<number, string>>({});
  const logBoxRef = useRef<HTMLDivElement>(null);

  const refreshRuns = useCallback(() => {
    void api.runs.list(20).then(setRuns).catch(() => undefined);
  }, []);

  useEffect(() => {
    refreshRuns();
    void Promise.all([api.config.get(), api.providers.list(), api.ranges.list()]).then(([cfg, providers, ranges]) => {
      const found = providers.find((p) => String(p.id) === cfg.selected_tempmail_id);
      setTempMail(found?.name ?? 'First enabled site');
      setRangeLabels(Object.fromEntries(ranges.map((r) => [r.id, r.display])));
    }).catch(() => undefined);

    const off = api.automation.onEvent((e: AutomationEvent) => {
      if (e.type === 'log') setLogs((l) => [...l.slice(-199), e.message]);
      if (e.type === 'run:start') {
        setCurrent({ service: e.service, range: e.range, pkg: e.pkg });
        setAttempt((n) => n + 1);
      }
      if (e.type === 'run:info') {
        setCurrent((c) => ({ ...c, phone: e.phone ?? c?.phone, email: e.email ?? c?.email, range: e.range ?? c?.range }));
      }
      if (e.type === 'run:done') {
        setCurrent(null);
        refreshRuns();
      }
      if (e.type === 'temp:open') setTempMail(e.service);
      if (e.type === 'temp:address') setCurrent((c) => ({ ...c, email: e.address }));
    });
    return off;
  }, [refreshRuns]);

  useEffect(() => {
    if (logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [logs]);

  const statusTone = (status: string): 'green' | 'red' | 'amber' | 'slate' => {
    if (status === 'success') return 'green';
    if (status === 'failed') return 'red';
    if (status === 'running') return 'amber';
    return 'slate';
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-6">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2.5">
            <Button onClick={() => void api.automation.start()} disabled={running}>Start all</Button>
            <Button variant="destructive" onClick={() => void api.automation.stop()} disabled={!running}>Stop all</Button>
            <Badge tone={running ? 'green' : 'slate'}>
              <span className={`size-1.5 rounded-full ${running ? 'animate-pulse bg-emerald-500' : 'bg-muted-foreground/60'}`} />
              {running ? 'Running' : 'Idle'}
            </Badge>
          </div>
          <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
            <span>Attempt <strong className="text-foreground">{attempt}</strong></span>
            <span>Temp-mail <strong className="text-foreground">{tempMail}</strong></span>
          </div>
        </div>
        <p className="mt-3 text-xs text-muted-foreground">
          Start and Stop apply to every open app instance. Instances launched during a run join it and share the same saved configuration.
        </p>
      </Card>

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Card title="Current run">
          <dl className="space-y-2.5 text-sm">
            {[
              { label: 'Service', value: current?.service },
              { label: 'Range', value: current?.range, mono: true },
              { label: 'Adapter', value: current?.pkg },
              { label: 'Phone', value: current?.phone, mono: true },
              { label: 'Email', value: current?.email, breakAll: true },
            ].map((item) => (
              <div key={item.label} className="rounded-lg border border-border/70 bg-background px-3 py-2">
                <dt className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{item.label}</dt>
                <dd className={`mt-0.5 text-sm font-medium ${item.mono ? 'font-mono' : ''} ${item.breakAll ? 'break-all' : ''}`}>
                  {item.value ?? '—'}
                </dd>
              </div>
            ))}
          </dl>
        </Card>

        <Card
          title="Live log"
          actions={
            logs.length > 0 ? (
              <Button variant="ghost" className="px-2 py-1 text-xs" onClick={() => setLogs([])}>
                Clear
              </Button>
            ) : undefined
          }
        >
          <div
            ref={logBoxRef}
            className="h-80 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs leading-6 text-foreground"
          >
            {logs.length === 0 ? (
              <p className="text-muted-foreground">No events yet.</p>
            ) : (
              logs.map((line, i) => (
                <div key={i} className="border-b border-border/30 py-0.5 last:border-b-0">
                  {line}
                </div>
              ))
            )}
          </div>
        </Card>
      </div>

      <Card title="Recent runs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-border text-[11px] uppercase tracking-wider text-muted-foreground">
              <tr>
                <th className="py-2 pr-3">#</th>
                <th className="py-2 pr-3">Range</th>
                <th className="py-2 pr-3">Service</th>
                <th className="py-2 pr-3">Status</th>
                <th className="py-2 pr-3">Started</th>
                <th className="py-2">Last log</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border/60">
              {runs.map((r) => (
                <tr key={r.id} className="hover:bg-accent/30">
                  <td className="py-2 pr-3 font-mono text-xs text-muted-foreground">{r.id}</td>
                  <td className="py-2 pr-3 font-mono text-xs">{r.rangeId ? rangeLabels[r.rangeId] ?? r.rangeId : '—'}</td>
                  <td className="py-2 pr-3 font-medium capitalize">{r.serviceKey}</td>
                  <td className="py-2 pr-3"><Badge tone={statusTone(r.status)}>{r.status}</Badge></td>
                  <td className="py-2 pr-3 text-xs text-muted-foreground">{new Date(r.startedAt).toLocaleString()}</td>
                  <td className="max-w-xs truncate py-2 text-xs text-muted-foreground">{r.logs.at(-1)?.message ?? r.error ?? '—'}</td>
                </tr>
              ))}
              {runs.length === 0 && (
                <tr>
                  <td colSpan={6} className="py-4 text-center text-xs text-muted-foreground">No runs yet.</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}
