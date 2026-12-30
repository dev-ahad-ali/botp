import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react';
import { Badge, Button, Tabs } from './components/ui';
import { api, type AutomationEvent } from './lib/ipc';
import { useAppStore } from './store/appStore';
import AutomationTab from './tabs/AutomationTab';
import ConfigTab from './tabs/ConfigTab';
import FreeBrowserTab from './tabs/FreeBrowserTab';
import ServiceTab from './tabs/ServiceTab';
import TempMailSiteTab from './tabs/TempMailSiteTab';
import VpnTab from './tabs/VpnTab';

const themeStorageKey = 'otp-automation-theme';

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
  const [isDark, setIsDark] = useState(() => localStorage.getItem(themeStorageKey) !== 'light');

  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
  }, [isDark]);

  const toggleTheme = () => {
    const nextIsDark = !isDark;
    setIsDark(nextIsDark);
    localStorage.setItem(themeStorageKey, nextIsDark ? 'dark' : 'light');
  };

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
      <header className="flex shrink-0 items-start justify-between gap-2 border-b border-border bg-card px-3 py-2">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="mr-2 text-sm font-semibold">OTP Automation</h1>
          <Button className="px-3 py-1 text-xs" onClick={() => void api.automation.start()} disabled={running || resetting}>Start all</Button>
          <Button className="px-3 py-1 text-xs" variant="destructive" onClick={() => void api.automation.stop()} disabled={!running}>Stop all</Button>
          <Button className="px-3 py-1 text-xs" variant="outline" onClick={() => void resetBrowser()} disabled={resetting}>
            {resetting ? 'Resetting…' : 'Reset Browser'}
          </Button>
          <Badge tone={running ? 'green' : 'slate'}>{running ? 'running' : 'idle'}</Badge>
          {stage !== 'idle' && <Badge tone="amber">{stage}</Badge>}
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={isDark}
          className="group flex shrink-0 items-center gap-2 rounded-md px-2 py-1 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
          onClick={toggleTheme}
        >
          Dark mode
          <span aria-hidden="true" className="inline-flex h-5 w-9 items-center rounded-full border border-muted-foreground bg-muted p-0.5 group-aria-checked:border-primary group-aria-checked:bg-primary">
            <span className="size-3.5 rounded-full bg-muted-foreground motion-safe:transition-transform group-aria-checked:translate-x-4 group-aria-checked:bg-primary-foreground" />
          </span>
        </button>
      </header>
      <Tabs tabs={tabs} value={tab} onChange={setTab} />
      <main className="min-h-0 flex-1 overflow-hidden p-6">
        <Pane active={tab === 'config'}><ConfigTab onOpenSite={() => setTab('tempsite')} /></Pane>
        <Pane active={tab === 'automation'}><AutomationTab /></Pane>
        <Pane active={tab === 'service'}><ServiceTab active={tab === 'service'} /></Pane>
        <Pane active={tab === 'tempsite'}><TempMailSiteTab active={tab === 'tempsite'} /></Pane>
        <Pane active={tab === 'browser'}><FreeBrowserTab active={tab === 'browser'} /></Pane>
        <Pane active={tab === 'vpn'}><VpnTab /></Pane>
      </main>
    </div>
  );
}
