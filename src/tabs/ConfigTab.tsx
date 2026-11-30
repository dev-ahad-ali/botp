import { useEffect, useState } from 'react';
import { Button, Card, Field, Input, Select } from '../components/ui';
import { countryFromPrefix } from '../lib/countries';
import { api, type Provider, type Range, type Service } from '../lib/ipc';

type Props = { onOpenSite?: () => void };

export default function ConfigTab({ onOpenSite }: Props) {
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [providers, setProviders] = useState<Provider[]>([]);
  const [ranges, setRanges] = useState<Range[]>([]);
  const [services, setServices] = useState<Service[]>([]);
  const [newRange, setNewRange] = useState('');
  const [newCountry, setNewCountry] = useState('');
  const [rangeSearch, setRangeSearch] = useState('');
  const [message, setMessage] = useState('');

  const load = async () => {
    const [config, p, r, s] = await Promise.all([
      api.config.get(), api.providers.list(), api.ranges.list(), api.services.list(),
    ]);
    setDraft(config);
    setProviders(p.filter((x) => x.url));
    setRanges(r.filter((x) => x.enabled));
    setServices(s);
  };

  useEffect(() => { void load().catch((e) => setMessage(String(e))); }, []);

  const set = (key: string, value: string) => setDraft((d) => ({ ...d, [key]: value }));
  const isOn = (key: string) => ['1', 'true', 'yes', 'on'].includes((draft[key] ?? '').trim().toLowerCase());
  const setOn = (key: string, enabled: boolean) => set(key, enabled ? '1' : '0');

  const selectedRangeIds = (draft.selected_range_ids ?? draft.selected_range_id ?? '')
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((id) => Number.isFinite(id) && id > 0);

  const setSelectedRangeIds = (ids: number[]) => {
    set('selected_range_ids', ids.join(','));
    // Keep the legacy single-range setting in sync for smoke tests and older installs.
    set('selected_range_id', ids[0] ? String(ids[0]) : '');
  };

  const toggleRange = (id: number) => {
    const next = selectedRangeIds.includes(id)
      ? selectedRangeIds.filter((selected) => selected !== id)
      : [...selectedRangeIds, id];
    setSelectedRangeIds(next);
  };

  const query = rangeSearch.trim().toLowerCase();
  const visibleRanges = query
    ? ranges.filter((range) =>
      range.display.toLowerCase().includes(query)
      || (range.country || '').toLowerCase().includes(query))
    : ranges;

  const save = async () => {
    try {
      await Promise.all(Object.entries(draft).map(([key, value]) => api.config.set(key, value)));
      setMessage('Settings saved');
    } catch (e) { setMessage(String(e)); }
  };

  const openSelectedProvider = async () => {
    const id = Number(draft.selected_tempmail_id || providers[0]?.id || 0);
    if (!id) { setMessage('No temp-mail websites configured'); return; }
    try {
      await api.config.set('selected_tempmail_id', String(id));
      await api.providers.setEnabled(id, true);
      set('selected_tempmail_id', String(id));
      setMessage('Opening temp-mail site inside the app');
      await load();
      onOpenSite?.();
    } catch (e) { setMessage(String(e)); }
  };

  const addRange = async () => {
    const display = newRange.trim().toUpperCase();
    if (!display) { setMessage('Enter a range first'); return; }
    try {
      const range = await api.ranges.add({ display, country: newCountry.trim() });
      setNewRange('');
      setNewCountry('');
      await load();
      setMessage(`Added range ${range.display}${range.country ? ` — ${range.country}` : ''}`);
    } catch (e) { setMessage(String(e)); }
  };

  const deleteRange = async (range: Range) => {
    try {
      await api.ranges.delete(range.id);
      await load();
      setMessage(`Deleted range ${range.display}`);
    } catch (e) { setMessage(String(e)); }
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold">Configuration</h1>
        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">{message}</span>
          <Button onClick={() => void save()}>Save settings</Button>
        </div>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <Card title="Target service">
          <Field label="Service">
            <Select
              value={draft.selected_service ?? 'twilio'}
              onChange={(e) => set('selected_service', e.target.value)}
              options={services.map((s) => ({ value: s.key, label: s.name }))}
            />
          </Field>
        </Card>

        <Card title="Temp mail website">
          <Field label="Selected site">
            <Select
              value={draft.selected_tempmail_id ?? ''}
              onChange={(e) => set('selected_tempmail_id', e.target.value)}
              options={[
                { value: '', label: 'First configured site' },
                ...providers.map((p) => ({ value: String(p.id), label: `${p.name} — ${p.url}` })),
              ]}
            />
          </Field>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button onClick={() => void openSelectedProvider()}>Open site</Button>
            <Button variant="outline" onClick={() => void api.tempSite.open()
              .then((r) => setMessage(`Loaded ${r.service}: ${r.address}`))
              .catch((e) => setMessage(String(e)))}>
              Load selected site
            </Button>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Only the built-in temp-mail.org site is configured. <strong>Open site</strong> switches to the embedded tab.
          </p>
        </Card>

        <Card title="Number API">
          <Field label="URL">
            <Input value={draft.number_api_url ?? ''} onChange={(e) => set('number_api_url', e.target.value)} />
          </Field>
          <Field label="Auth header (required, e.g. mauthapi=&quot;token&quot;)">
            <Input
              value={draft.number_api_header ?? ''}
              onChange={(e) => set('number_api_header', e.target.value)}
              placeholder='mauthapi="your-token"'
            />
            <p className="mt-1 text-xs text-muted-foreground">The getnum API rejects requests without this header. Click Save settings after changing it.</p>
          </Field>
        </Card>

        <Card title="Range">
          <div className="mb-1 text-xs text-muted-foreground">Ranges to rotate</div>
          <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="h-4 w-4"
                checked={selectedRangeIds.length === 0}
                onChange={() => setSelectedRangeIds([])}
              />
              Rotate all
            </label>
            <Input
              type="search"
              value={rangeSearch}
              onChange={(e) => setRangeSearch(e.target.value)}
              placeholder="Search range or country"
              aria-label="Search ranges"
              className="w-full sm:w-48"
            />
          </div>
          <div className="max-h-56 space-y-0.5 overflow-y-auto rounded-md border border-border bg-background p-2">
            {ranges.length === 0 && (
              <p className="px-1 py-1 text-xs text-muted-foreground">No ranges configured.</p>
            )}
            {ranges.length > 0 && visibleRanges.length === 0 && (
              <p className="px-1 py-1 text-xs text-muted-foreground">No ranges match “{rangeSearch.trim()}”.</p>
            )}
            {visibleRanges.map((r) => (
              <div key={r.id} className="flex items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-accent/40">
                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                  <input
                    type="checkbox"
                    className="h-4 w-4"
                    checked={selectedRangeIds.includes(r.id)}
                    onChange={() => toggleRange(r.id)}
                  />
                  <span className="font-medium">{r.display}</span>
                  {r.country && (
                    <span className="truncate rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">
                      {r.country}
                    </span>
                  )}
                </label>
                <Button
                  type="button"
                  variant="ghost"
                  className="h-6 w-6 px-0 text-base leading-none"
                  title={`Delete ${r.display}`}
                  aria-label={`Delete ${r.display}`}
                  onClick={() => void deleteRange(r)}
                >
                  ×
                </Button>
              </div>
            ))}
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Select several ranges to loop through only those. Leave none selected to rotate through all.
          </p>
          <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
            <Input
              value={newRange}
              onChange={(e) => setNewRange(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void addRange(); }}
              placeholder="99277XXX"
              aria-label="New range"
            />
            <Input
              value={newCountry}
              onChange={(e) => setNewCountry(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') void addRange(); }}
              placeholder={countryFromPrefix(newRange) || 'Country (optional)'}
              aria-label="Country for new range"
            />
            <Button variant="outline" onClick={() => void addRange()}>Add</Button>
          </div>
          <p className="mt-1 text-xs text-muted-foreground">
            Country is detected from the range prefix; type in the second field to override it.
          </p>
        </Card>

        <Card title="Browser environment" className="md:col-span-2">
          <div className="grid gap-3 sm:grid-cols-2">
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4"
                checked={isOn('browser_timezone_enabled')}
                onChange={(e) => setOn('browser_timezone_enabled', e.target.checked)}
              />
              <span>
                <span className="font-medium">Timezone override</span>
                <span className="block text-xs text-muted-foreground">Use the number country&apos;s default IANA timezone.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4"
                checked={isOn('browser_locale_enabled')}
                onChange={(e) => setOn('browser_locale_enabled', e.target.checked)}
              />
              <span>
                <span className="font-medium">Locale override</span>
                <span className="block text-xs text-muted-foreground">Match browser language and Accept-Language to the country.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4"
                checked={isOn('browser_geolocation_enabled')}
                onChange={(e) => setOn('browser_geolocation_enabled', e.target.checked)}
              />
              <span>
                <span className="font-medium">Geolocation override</span>
                <span className="block text-xs text-muted-foreground">Report a country-level default location to the pages.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4"
                checked={isOn('browser_webrtc_guard_enabled')}
                onChange={(e) => setOn('browser_webrtc_guard_enabled', e.target.checked)}
              />
              <span>
                <span className="font-medium">WebRTC leak guard</span>
                <span className="block text-xs text-muted-foreground">Block non-proxied UDP addresses from being exposed.</span>
              </span>
            </label>
            <label className="flex items-start gap-2 text-sm sm:col-span-2">
              <input
                type="checkbox"
                className="mt-0.5 h-4 w-4"
                checked={isOn('browser_proxy_enabled')}
                onChange={(e) => setOn('browser_proxy_enabled', e.target.checked)}
              />
              <span>
                <span className="font-medium">Proxy (optional)</span>
                <span className="block text-xs text-muted-foreground">Apply the rules below to the shared embedded-browser session.</span>
              </span>
            </label>
          </div>
          <Field label="Proxy rules">
            <Input
              value={draft.browser_proxy_rules ?? ''}
              onChange={(e) => set('browser_proxy_rules', e.target.value)}
              placeholder="http=user:pass@host:port; https=host:port"
            />
            <p className="mt-1 text-xs text-muted-foreground">
              Plain URLs such as <code>socks5://host:port</code> are accepted too. Placeholders:{' '}
              <code>{'{countryCode}'}</code>, <code>{'{country}'}</code>, <code>{'{dialCode}'}</code>, <code>{'{timezone}'}</code>.
              Leave blank for a direct connection.
            </p>
          </Field>
          <p className="mt-2 text-xs text-muted-foreground">
            All overrides apply to Service, Temp Mail, and Free Browser together, and are reapplied after every browser reset. A timezone/locale/geolocation override does not change the request IP; only a working proxy does that.
          </p>
        </Card>

        <Card title="Smoke tests" className="md:col-span-2">
          <div className="flex flex-wrap items-center gap-3">
            <Button variant="outline" onClick={() => void api.tempSite.open()
              .then((r) => setMessage(`Loaded ${r.service}: ${r.address}`))
              .catch((e) => setMessage(String(e)))}>
              Load selected site
            </Button>
            <Button variant="outline" onClick={() => void api.smoke.number({
              url: draft.number_api_url,
              header: draft.number_api_header,
              rangeId: draft.selected_range_id,
            }).then((r) => setMessage(`Number: ${r.phone} (${r.range})`)).catch((e) => setMessage(String(e)))}>
              Test getnum
            </Button>
            <span className="text-xs text-muted-foreground">Test getnum uses the values currently in the form — no need to save first.</span>
          </div>
        </Card>
      </div>
    </div>
  );
}
