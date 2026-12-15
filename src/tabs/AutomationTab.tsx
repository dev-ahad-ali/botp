import { useCallback, useEffect, useState } from 'react';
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

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <Button onClick={() => void api.automation.start()} disabled={running}>Start all</Button>
        <Button variant="destructive" onClick={() => void api.automation.stop()} disabled={!running}>Stop all</Button>
        <Badge tone={running ? 'green' : 'slate'}>{running ? 'running' : 'idle'}</Badge>
        <span className="text-sm text-muted-foreground">Attempt: {attempt}</span>
        <span className="ml-auto text-sm text-muted-foreground">Running with: {tempMail}</span>
      </div>

      <p className="text-sm text-muted-foreground">Start and Stop apply to every open app instance. Instances launched during a run join it, and all instances use the same saved configuration.</p>

      <div className="grid gap-4 lg:grid-cols-[320px_1fr]">
        <Card title="Current run">
          <dl className="space-y-2 text-sm">
            <div><dt className="text-muted-foreground">Service</dt><dd>{current?.service ?? '—'}</dd></div>
            <div><dt className="text-muted-foreground">Range</dt><dd>{current?.range ?? '—'}</dd></div>
            <div><dt className="text-muted-foreground">Adapter</dt><dd>{current?.pkg ?? '—'}</dd></div>
            <div><dt className="text-muted-foreground">Phone</dt><dd>{current?.phone ?? '—'}</dd></div>
            <div><dt className="text-muted-foreground">Email</dt><dd className="break-all">{current?.email ?? '—'}</dd></div>
          </dl>
        </Card>

        <Card title="Live log" className="min-h-80">
          <div className="h-80 overflow-auto rounded-md bg-background p-3 font-mono text-xs leading-6 text-foreground">
            {logs.length === 0 ? <p className="text-muted-foreground">No events yet.</p> : logs.map((line, i) => <div key={i}>{line}</div>)}
          </div>
        </Card>
      </div>

      <Card title="Recent runs">
        <table className="w-full text-left text-sm">
          <thead className="text-xs uppercase text-muted-foreground">
            <tr><th className="py-2">#</th><th>Range</th><th>Service</th><th>Status</th><th>Started</th><th>Last log</th></tr>
          </thead>
          <tbody>
            {runs.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="py-2">{r.id}</td>
                <td>{r.rangeId ? rangeLabels[r.rangeId] ?? r.rangeId : '—'}</td>
                <td>{r.serviceKey}</td>
                <td>{r.status}</td>
                <td>{new Date(r.startedAt).toLocaleString()}</td>
                <td className="text-muted-foreground">{r.logs.at(-1)?.message ?? r.error ?? '—'}</td>
              </tr>
            ))}
            {runs.length === 0 && <tr><td colSpan={6} className="py-3 text-muted-foreground">No runs yet.</td></tr>}
          </tbody>
        </table>
      </Card>
    </div>
  );
}
