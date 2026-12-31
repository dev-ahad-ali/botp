import { useEffect, useMemo, useRef, useState } from 'react';
import { Badge, Button, Card, Field, Input, Select } from '../components/ui';
import { api, type NordCountry, type NordVpnState } from '../lib/ipc';

const truthy = (value?: string) => ['1', 'true', 'yes', 'on'].includes((value || '').trim().toLowerCase());
const parseCodes = (value: string) => [...new Set(value.split(/[\s,;]+/).map((part) => part.trim().toUpperCase()).filter((part) => /^[A-Z]{2}$/.test(part)))];

export default function VpnTab() {
  const [status, setStatus] = useState<NordVpnState>({ supported: true, installed: false, signedIn: false, connected: false });
  const [countries, setCountries] = useState<NordCountry[]>([]);
  const [configLoaded, setConfigLoaded] = useState(false);
  const [rotationEnabled, setRotationEnabled] = useState(false);
  const [countryCodes, setCountryCodes] = useState('');
  const [connectCode, setConnectCode] = useState('');
  const [rotateAfter, setRotateAfter] = useState('1');
  const [rotationMode, setRotationMode] = useState<'cycle' | 'random'>('cycle');
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const rotationDirty = useRef(false);
  const rotationSignature = useRef('');

  const applyRotationConfig = (cfg: Record<string, string>) => {
    rotationSignature.current = JSON.stringify([cfg.vpn_rotation_enabled || '0', cfg.vpn_rotation_countries || '', cfg.vpn_rotation_after || '1', cfg.vpn_rotation_mode || 'cycle']);
    setRotationEnabled(truthy(cfg.vpn_rotation_enabled));
    setCountryCodes(cfg.vpn_rotation_countries || '');
    setRotateAfter(cfg.vpn_rotation_after || '1');
    setRotationMode(cfg.vpn_rotation_mode === 'random' ? 'random' : 'cycle');
  };

  const selectedCodes = useMemo(() => parseCodes(countryCodes), [countryCodes]);
  const filteredCountries = useMemo(() => {
    const term = search.trim().toLowerCase();
    return countries.filter((country) => !term || country.name.toLowerCase().includes(term) || country.code.toLowerCase().includes(term));
  }, [countries, search]);

  const refreshStatus = async () => setStatus(await api.nordVpn.status());
  const refreshCountries = async () => {
    setBusy(true);
    setMessage('');
    try {
      const found = await api.nordVpn.countries();
      setCountries(found);
      setMessage(`Loaded ${found.length} countries from NordVPN.`);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally { setBusy(false); }
  };

  useEffect(() => {
    void api.nordVpn.countries().then(setCountries).catch((error) => {
      setMessage(error instanceof Error ? error.message : String(error));
    });
    void Promise.all([api.nordVpn.status(), api.config.get()]).then(([nextStatus, cfg]) => {
      setStatus(nextStatus);
      if (nextStatus.connected && nextStatus.countryCode) setConnectCode(nextStatus.countryCode);
      applyRotationConfig(cfg);
      setConfigLoaded(true);
    }).catch((error) => setMessage(error instanceof Error ? error.message : String(error)));
  }, []);

  // The automation rotates the country in the main process; mirror its live status here
  // so the badge, server and selected country reflect the switch immediately.
  useEffect(() => api.nordVpn.onStatus((nextStatus) => {
    setStatus(nextStatus);
    if (nextStatus.connected && nextStatus.countryCode) setConnectCode(nextStatus.countryCode);
  }), []);

  useEffect(() => {
    const timer = setInterval(() => {
      void api.nordVpn.status().then(setStatus).catch(() => undefined);
      if (!rotationDirty.current) {
        void api.config.get().then((cfg) => {
          const signature = JSON.stringify([cfg.vpn_rotation_enabled || '0', cfg.vpn_rotation_countries || '', cfg.vpn_rotation_after || '1', cfg.vpn_rotation_mode || 'cycle']);
          if (signature !== rotationSignature.current) applyRotationConfig(cfg);
        }).catch(() => undefined);
      }
    }, 5000);
    return () => clearInterval(timer);
  }, []);

  const withBusy = async (action: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : String(error)); }
    finally { setBusy(false); }
  };

  const openNordApp = () => withBusy(async () => {
    const result = await api.nordVpn.openApp();
    setMessage(result);
  });

  const toggleConnection = () => withBusy(async () => {
    if (status.connected) setMessage(await api.nordVpn.disconnect());
    else {
      const code = connectCode.trim().toUpperCase();
      if (!/^[A-Z]{2}$/.test(code)) throw new Error('Enter a valid two-letter country code.');
      setMessage(await api.nordVpn.connect(code));
    }
    await refreshStatus();
  });

  const saveRotation = () => withBusy(async () => {
    if (!Number.isInteger(Number(rotateAfter)) || Number(rotateAfter) < 1) throw new Error('Rotate after must be a whole number of successful rounds.');
    if (rotationEnabled && selectedCodes.length === 0) throw new Error('Select at least one country before enabling rotation.');
    await api.config.setMany({
      vpn_rotation_enabled: rotationEnabled ? '1' : '0',
      vpn_rotation_countries: selectedCodes.join(','),
      vpn_rotation_after: String(Math.floor(Number(rotateAfter))),
      vpn_rotation_mode: rotationMode,
    });
    rotationDirty.current = false;
    rotationSignature.current = JSON.stringify([rotationEnabled ? '1' : '0', selectedCodes.join(','), String(Math.floor(Number(rotateAfter))), rotationMode]);
    setCountryCodes(selectedCodes.join(', '));
    setRotateAfter(String(Math.floor(Number(rotateAfter))));
    setMessage('VPN rotation settings saved.');
  });

  const toggleCountry = (code: string) => {
    const next = selectedCodes.includes(code) ? selectedCodes.filter((item) => item !== code) : [...selectedCodes, code];
    rotationDirty.current = true;
    setCountryCodes(next.join(', '));
    if (!connectCode && next[0]) setConnectCode(next[0]);
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 pb-6">
      <Card
        title="NordVPN"
        description="System-wide VPN control shared across all open app instances."
        actions={
          <div className="flex items-center gap-2">
            <Badge tone={!status.supported ? 'red' : status.connected ? 'green' : 'slate'}>
              {!status.supported ? 'Unsupported platform' : status.connected ? `Connected${status.location ? ` · ${status.location}` : ''}` : 'Disconnected'}
            </Badge>
            <Button variant="outline" className="py-1.5 text-xs" disabled={busy} onClick={() => void withBusy(refreshStatus)}>
              Refresh
            </Button>
          </div>
        }
      >

        {!status.supported ? <p className="text-sm text-destructive">NordVPN control is available on Windows and Linux.</p> : (
          <div className="grid gap-4 lg:grid-cols-2">
            <div className="space-y-3">
              <p className="text-sm text-muted-foreground">
                Install and sign in to the NordVPN desktop app. This app uses NordVPN&apos;s official command-line controls. The system-wide VPN connection is shared by every instance.
              </p>
              <Button variant="outline" disabled={busy || !status.installed} onClick={() => void openNordApp()}>Open NordVPN app</Button>
              <div className="flex items-end gap-2">
                {countries.length ? (
                  <Field label="Connect to country"><Select options={countries.map((country) => ({ value: country.code, label: `${country.name} (${country.code})` }))} value={connectCode} onChange={(event) => setConnectCode(event.target.value)} /></Field>
                ) : (
                  <Field label="Country code"><Input value={connectCode} onChange={(event) => setConnectCode(event.target.value.toUpperCase())} placeholder="US" maxLength={2} /></Field>
                )}
                <Button disabled={busy || !status.signedIn || (!status.connected && !/^[A-Z]{2}$/.test(connectCode.trim().toUpperCase()))} onClick={() => void toggleConnection()}>
                  {status.connected ? 'Disconnect VPN' : 'Connect VPN'}
                </Button>
              </div>
              <Button variant="outline" disabled={busy || !status.supported} onClick={() => void refreshCountries()}>Refresh country list</Button>
            </div>
        <div className="space-y-2 rounded-md border border-border p-3 text-sm">
              <div><span className="text-muted-foreground">NordVPN app detected:</span> {status.installed ? 'Yes' : 'No'}</div>
              <div><span className="text-muted-foreground">NordVPN app:</span> {status.signedIn ? 'Ready' : 'Not ready'}</div>
              <div><span className="text-muted-foreground">Current server:</span> {status.server || '—'}</div>
              {status.message && <p className="text-destructive">{status.message}</p>}
            </div>
          </div>
        )}
        {message && <p className="mt-3 text-sm text-muted-foreground">{message}</p>}
      </Card>

      <Card title="Rotate country after successful rounds">
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">The NordVPN connection is system-wide. All app instances share one automation run, one rotation counter, and one VPN connection.</p>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={rotationEnabled} onChange={(event) => { rotationDirty.current = true; setRotationEnabled(event.target.checked); }} />
            Enable automatic NordVPN country rotation
          </label>
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Switch after this many successful rounds"><Input type="number" min={1} step={1} value={rotateAfter} onChange={(event) => { rotationDirty.current = true; setRotateAfter(event.target.value); }} /></Field>
            <Field label="Country selection"><Select options={[{ value: 'cycle', label: 'Cycle in selected order' }, { value: 'random', label: 'Choose randomly' }]} value={rotationMode} onChange={(event) => { rotationDirty.current = true; setRotationMode(event.target.value as 'cycle' | 'random'); }} /></Field>
            <Field label="Selected country codes"><Input value={countryCodes} onChange={(event) => { rotationDirty.current = true; setCountryCodes(event.target.value.toUpperCase()); }} placeholder="US, GB, DE" /></Field>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Input className="max-w-xs" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Filter countries" />
            <span className="text-xs text-muted-foreground">Select from the available countries below, or enter two-letter codes separated by commas.</span>
          </div>
          {countries.length > 0 && <div className="max-h-48 overflow-auto rounded-md border border-border p-2">
            <div className="grid gap-1 sm:grid-cols-2 lg:grid-cols-3">
              {filteredCountries.map((country) => (
                <label key={country.code} className="flex items-center gap-2 rounded px-2 py-1 text-sm hover:bg-accent">
                  <input type="checkbox" checked={selectedCodes.includes(country.code)} onChange={() => toggleCountry(country.code)} />
                  <span>{country.name}</span><span className="ml-auto text-xs text-muted-foreground">{country.code}</span>
                </label>
              ))}
            </div>
          </div>}
          <div className="flex items-center gap-3">
            <Button disabled={busy || !configLoaded} onClick={() => void saveRotation()}>Save rotation settings</Button>
            {rotationEnabled && <span className="text-xs text-muted-foreground">Starting automation keeps a connection that is already on a selected country; otherwise it connects to the first selection.</span>}
          </div>
        </div>
      </Card>
    </div>
  );
}
