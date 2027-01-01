import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Select, Tabs } from './components/ui';
import TitleBar from './components/TitleBar';
import { api, type AutomationEvent, type SyncState } from './lib/ipc';
import { useAppStore } from './store/appStore';
import AutomationTab from './tabs/AutomationTab';
import ConfigTab from './tabs/ConfigTab';
import FreeBrowserTab from './tabs/FreeBrowserTab';
import ServiceTab from './tabs/ServiceTab';
import TempMailSiteTab from './tabs/TempMailSiteTab';
import VpnTab from './tabs/VpnTab';

const themeStorageKey = 'otp-automation-theme';
type ThemePreference = 'system' | 'light' | 'dark';

const tabs = [
  { id: 'config', label: 'Configuration' },
  { id: 'automation', label: 'Automation' },
  { id: 'service', label: 'Service' },
  { id: 'tempsite', label: 'Temp Mail Site' },
  { id: 'browser', label: 'Free Browser' },
  { id: 'vpn', label: 'NordVPN' },
];

function Pane({ active, children }: { active: boolean; children: ReactNode }) {
  return <div className="h-full overflow-auto" hidden={!active}>{children}</div>;
}

export default function App() {
  const tab = useAppStore((s) => s.tab);
  const setTab = useAppStore((s) => s.setTab);
  const running = useAppStore((s) => s.running);
  const stage = useAppStore((s) => s.stage);
  const [resetting, setResetting] = useState(false);
  const [syncState, setSyncState] = useState<SyncState | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const [theme, setTheme] = useState<ThemePreference>(() => {
    const saved = localStorage.getItem(themeStorageKey);
    return saved === 'light' || saved === 'dark' ? saved : 'system';
  });

  useEffect(() => {
    void api.config.get().then((cfg) => {
      const raw = (cfg.system_notifications_enabled ?? '1').trim().toLowerCase();
      setNotificationsEnabled(!['0', 'false', 'no', 'off'].includes(raw));
    }).catch(() => undefined);
    void api.sync.getState().then(setSyncState).catch(() => undefined);
    return api.sync.onChange(setSyncState);
  }, []);

  useLayoutEffect(() => {
    const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
    const applyTheme = () => {
      document.documentElement.classList.toggle('dark', theme === 'dark' || (theme === 'system' && systemTheme.matches));
    };
    applyTheme();
    if (theme === 'system') {
      systemTheme.addEventListener('change', applyTheme);
      return () => systemTheme.removeEventListener('change', applyTheme);
    }
  }, [theme]);

  const resetBrowser = async () => {
    setResetting(true);
    try {
      await api.browser.reset();
      useAppStore.getState().resetFlow();
    } finally {
      setResetting(false);
    }
  };

  useEffect(() => {
    const off = api.automation.onEvent((e: AutomationEvent) => {
      const s = useAppStore.getState();
      if (e.type === 'status') {
        s.setRunning(e.running);
        if (e.running) s.resetFlow();
        else { s.resetFlow(); s.setStage('idle'); }
      }
      if (e.type === 'stage') s.setStage(e.stage);
      if (e.type === 'focus') s.setTab(e.tab);
      if (e.type === 'temp:address') s.setEmail(e.address);
      if (e.type === 'temp:code') s.setCode(e.code);
      if (e.type === 'run:info') {
        if (e.phone) s.setPhone(e.phone);
        if (e.email) s.setEmail(e.email);
      }
    });
    void api.automation.status().then(({ running: isRunning }) => useAppStore.getState().setRunning(isRunning));
    return off;
  }, []);

  return (
    <div className="flex h-full flex-col bg-background text-foreground">
      <TitleBar />
      <header className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-b border-border bg-card px-5 py-2.5">
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <Button className="px-3 py-1.5 text-xs" onClick={() => void api.automation.start()} disabled={running || resetting}>
              {(syncState?.syncEnabled ?? true) ? 'Start all' : 'Start'}
            </Button>
            <Button className="px-3 py-1.5 text-xs" variant="destructive" onClick={() => void api.automation.stop()} disabled={!running}>
              {(syncState?.syncEnabled ?? true) ? 'Stop all' : 'Stop'}
            </Button>
            <Button className="px-3 py-1.5 text-xs" variant="outline" onClick={() => void resetBrowser()} disabled={resetting}>
              {resetting ? 'Resetting…' : 'Reset Browser'}
            </Button>
          </div>
          <div className="flex items-center gap-1.5">
            <Badge tone={running ? 'green' : 'slate'}>
              <span className={`size-1.5 rounded-full ${running ? 'animate-pulse bg-emerald-500' : 'bg-muted-foreground/60'}`} />
              {running ? 'Running' : 'Idle'}
            </Badge>
            {stage !== 'idle' && <Badge tone="amber">{stage}</Badge>}
            {syncState && (
              <Badge tone={syncState.syncEnabled ? 'slate' : 'amber'}>
                {syncState.syncEnabled
                  ? (syncState.forcedGroup ? `Sync: ${syncState.groupId}` : 'Synced')
                  : 'Independent'}
              </Badge>
            )}
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-4">
          <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground" title="Run in sync with other instances that have Sync enabled">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={syncState?.syncEnabled ?? true}
              disabled={syncBusy || syncState === null}
              onChange={(e) => {
                const next = e.target.checked;
                setSyncBusy(true);
                void api.sync.set(next).then(setSyncState).catch(() => undefined).finally(() => setSyncBusy(false));
              }}
            />
            <span>Sync</span>
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground" title="Desktop notifications for automation failures">
            <input
              type="checkbox"
              className="h-4 w-4 accent-primary"
              checked={notificationsEnabled}
              onChange={(e) => {
                const next = e.target.checked;
                setNotificationsEnabled(next);
                void api.config.set('system_notifications_enabled', next ? '1' : '0').catch(() => undefined);
              }}
            />
            <span>Notifications</span>
          </label>
          <label className="flex items-center gap-2 text-xs font-medium text-muted-foreground">
            Theme
            <Select
              className="w-auto cursor-pointer appearance-none text-xs"
              value={theme}
              options={[
                { value: 'system', label: 'System' },
                { value: 'light', label: 'Light' },
                { value: 'dark', label: 'Dark' },
              ]}
              onChange={(event) => {
                const preference = event.target.value as ThemePreference;
                setTheme(preference);
                localStorage.setItem(themeStorageKey, preference);
              }}
            />
          </label>
        </div>
      </header>
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <main className="min-h-0 flex-1 overflow-hidden p-5">
        <Pane active={tab === 'config'}>
          <ConfigTab
            onOpenSite={() => setTab('tempsite')}
            onOpenService={(info) => {
              const s = useAppStore.getState();
              s.setService(info.service);
              s.setServiceUrl(info.url);
              s.setTab('service');
            }}
          />
        </Pane>
        <Pane active={tab === 'automation'}><AutomationTab /></Pane>
        <Pane active={tab === 'service'}><ServiceTab active={tab === 'service'} /></Pane>
        <Pane active={tab === 'tempsite'}><TempMailSiteTab active={tab === 'tempsite'} /></Pane>
        <Pane active={tab === 'browser'}><FreeBrowserTab active={tab === 'browser'} /></Pane>
        <Pane active={tab === 'vpn'}><VpnTab /></Pane>
      </main>
    </div>
  );
}
