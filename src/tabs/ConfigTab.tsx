import { useEffect, useMemo, useRef, useState } from "react";
import { Badge, Button, Card, Field, Input, Select, cn } from "../components/ui";
import { countryFromPrefix } from "../lib/countries";
import { api, type Provider, type Range, type Service, type SyncState } from "../lib/ipc";
import { SERVICE_WAIT_DEFS, getWaitDefaultSec, waitSettingKey } from "../lib/waitSteps";

type Props = {
    onOpenSite?: () => void;
    onOpenService?: (info: { service: string; url: string; key: string }) => void;
};
type ConfigSection = "services" | "ranges" | "waits" | "browser" | "smoke";
type RangeMode = "all" | "country" | "custom";
type RotationStyle = "serial_start" | "serial_end" | "random";

const SECTIONS: { id: ConfigSection; label: string; hint: string }[] = [
    { id: "services", label: "Services & API", hint: "Number API, temp-mail, and service run rules" },
    { id: "ranges", label: "Ranges & Rotation", hint: "Country categories, rotation styles, and range list" },
    { id: "waits", label: "Wait Times", hint: "Per-service step delays (Env ON / OFF)" },
    { id: "browser", label: "Browser & Proxy", hint: "Timezone, locale, geolocation, WebRTC, and proxy" },
    { id: "smoke", label: "Diagnostics", hint: "Quick smoke tests for site, getnum, and proxy" },
];

const ROTATION_STYLES: { value: RotationStyle; label: string; desc: string }[] = [
    { value: "serial_start", label: "Serial from start", desc: "First range to last in order" },
    { value: "serial_end", label: "Serial from end", desc: "Last range to first in reverse" },
    { value: "random", label: "Random", desc: "Random range on each rotation" },
];

export default function ConfigTab({ onOpenSite, onOpenService }: Props) {
    const [draft, setDraft] = useState<Record<string, string>>({});
    const [providers, setProviders] = useState<Provider[]>([]);
    const [ranges, setRanges] = useState<Range[]>([]);
    const [services, setServices] = useState<Service[]>([]);
    const [newRange, setNewRange] = useState("");
    const [newCountry, setNewCountry] = useState("");
    const [countrySearch, setCountrySearch] = useState("");
    const [rangeSearch, setRangeSearch] = useState("");
    const [activeRangeService, setActiveRangeService] = useState("");
    const [activeWaitService, setActiveWaitService] = useState("__engine");
    const [section, setSection] = useState<ConfigSection>("services");
    const [showSelectedOnly, setShowSelectedOnly] = useState(false);
    const [showSelectedCountriesOnly, setShowSelectedCountriesOnly] = useState(false);
    const [message, setMessage] = useState("");
    const [hasUnsaved, setHasUnsaved] = useState(false);
    const [syncState, setSyncState] = useState<SyncState | null>(null);
    const dirty = useRef(false);
    const loadedSignature = useRef("");
    const loadedGroupId = useRef("");

    const signature = (config: Record<string, string>) =>
        JSON.stringify(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)));

    const load = async () => {
        const [config, state, p, r, s] = await Promise.all([
            api.config.get(),
            api.sync.getState(),
            api.providers.list(),
            api.ranges.list(),
            api.services.list(),
        ]);
        loadedSignature.current = signature(config);
        loadedGroupId.current = state.groupId;
        dirty.current = false;
        setHasUnsaved(false);
        setDraft(config);
        setSyncState(state);
        setProviders(p.filter((x) => x.url));
        setRanges(r.filter((x) => x.enabled));
        setServices(s);
        setActiveRangeService((prev) => {
            if (prev && s.some((service) => service.key === prev)) return prev;
            const selected = (config.selected_services ?? config.selected_service ?? "")
                .split(",")
                .map((value) => value.trim())
                .filter((key) => s.some((service) => service.key === key));
            return selected[0] || s[0]?.key || "";
        });
    };

    useEffect(() => {
        void load().catch((e) => setMessage(String(e)));
        const off = api.sync.onChange((state) => {
            if (state.groupId !== loadedGroupId.current) void load().catch(() => undefined);
        });
        return off;
    }, []);

    useEffect(() => {
        const timer = setInterval(() => {
            void Promise.all([api.providers.list(), api.ranges.list(), api.services.list(), api.sync.getState()])
                .then(([p, r, s, state]) => {
                    setProviders(p.filter((item) => item.url));
                    setRanges(r.filter((item) => item.enabled));
                    setServices(s);
                    if (state.groupId !== loadedGroupId.current) {
                        void load().catch(() => undefined);
                        return;
                    }
                    if (!dirty.current) {
                        void api.config
                            .get()
                            .then((config) => {
                                const nextSignature = signature(config);
                                if (nextSignature !== loadedSignature.current) void load().catch(() => undefined);
                            })
                            .catch(() => undefined);
                    }
                })
                .catch(() => undefined);
        }, 2000);
        return () => clearInterval(timer);
    }, []);

    const set = (key: string, value: string) => {
        dirty.current = true;
        setHasUnsaved(true);
        setDraft((d) => ({ ...d, [key]: value }));
    };
    const isOn = (key: string) =>
        ["1", "true", "yes", "on"].includes((draft[key] ?? "").trim().toLowerCase());
    const setOn = (key: string, enabled: boolean) => set(key, enabled ? "1" : "0");

    const serviceKeys = services.map((service) => service.key);
    const selectedServiceKeys = (draft.selected_services ?? draft.selected_service ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((key) => serviceKeys.includes(key));

    const envServicesRaw = (draft.browser_env_services ?? draft.browser_proxy_services ?? "").trim();
    const envServiceKeys =
        envServicesRaw && envServicesRaw !== "none"
            ? envServicesRaw.split(",").map((s) => s.trim()).filter(Boolean)
            : [];
    const envAllServices = !envServicesRaw;
    const envNoServices = envServicesRaw === "none";
    const isEnvService = (key: string) => envAllServices || envServiceKeys.includes(key);
    const setEnvService = (key: string, enabled: boolean) => {
        const all = serviceKeys.length ? serviceKeys : services.map((s) => s.key);
        const current = envAllServices ? [...all] : envNoServices ? [] : [...envServiceKeys];
        const next = enabled
            ? current.includes(key)
                ? current
                : [...current, key]
            : current.filter((k) => k !== key);
        const normalized =
            next.length === 0
                ? "none"
                : all.length > 0 && all.every((k) => next.includes(k))
                  ? ""
                  : next.join(",");
        set("browser_env_services", normalized);
    };
    const toggleAllEnvServices = () => {
        const all = serviceKeys.length ? serviceKeys : services.map((s) => s.key);
        if (envAllServices) set("browser_env_services", "none");
        else if (envNoServices) set("browser_env_services", "");
        else {
            const allSelected = all.every((k) => envServiceKeys.includes(k));
            set("browser_env_services", allSelected ? "none" : "");
        }
    };

    const parsedTempMailIds = (draft.selected_tempmail_ids ?? draft.selected_tempmail_id ?? "")
        .split(",")
        .map((v) => Number(v.trim()))
        .filter((id) => Number.isFinite(id) && id > 0);
    const tempMailIds =
        draft.selected_tempmail_ids === undefined && !draft.selected_tempmail_id && providers[0]
            ? [providers[0].id]
            : parsedTempMailIds;
    const setTempMailIds = (ids: number[]) => {
        const unique = [...new Set(ids.filter((id) => providers.some((p) => p.id === id)))];
        set("selected_tempmail_ids", unique.join(","));
        set("selected_tempmail_id", unique[0] ? String(unique[0]) : "");
    };
    const toggleTempMail = (id: number) => {
        setTempMailIds(tempMailIds.includes(id) ? tempMailIds.filter((x) => x !== id) : [...tempMailIds, id]);
    };

    const rangeSettingKey = (serviceKey: string) => `service_ranges_${serviceKey}`;
    const rangeModeKey = (serviceKey: string) => `service_range_mode_${serviceKey}`;
    const rangeCountriesKey = (serviceKey: string) => `service_range_countries_${serviceKey}`;
    const rotationStyleKey = (serviceKey: string) => `service_rotation_style_${serviceKey}`;

    const parseRangeIds = (value?: string) =>
        (value ?? "")
            .split(",")
            .map((part) => Number(part.trim()))
            .filter((id) => Number.isFinite(id) && id > 0);

    const rangeIdsFor = (serviceKey: string) => {
        const explicit = draft[rangeSettingKey(serviceKey)];
        const raw =
            explicit !== undefined
                ? explicit
                : (draft.selected_range_ids ?? draft.selected_range_id ?? "");
        const enabledIds = new Set(ranges.map((range) => range.id));
        return parseRangeIds(raw).filter((id) => enabledIds.has(id));
    };

    const rangeModeFor = (serviceKey: string): RangeMode => {
        const raw = (draft[rangeModeKey(serviceKey)] ?? "").trim().toLowerCase();
        if (raw === "all" || raw === "country" || raw === "custom") return raw;
        return rangeIdsFor(serviceKey).length > 0 ? "custom" : "all";
    };

    const setRangeModeFor = (serviceKey: string, mode: RangeMode) => {
        set(rangeModeKey(serviceKey), mode);
        if (mode === "all") {
            set(rangeSettingKey(serviceKey), "");
            if (serviceKey === selectedServiceKeys[0]) {
                set("selected_range_ids", "");
                set("selected_range_id", "");
            }
        }
    };

    const rangeCountriesFor = (serviceKey: string): string[] =>
        (draft[rangeCountriesKey(serviceKey)] ?? "")
            .split(",")
            .map((c) => c.trim())
            .filter(Boolean);

    const toggleRangeCountryFor = (serviceKey: string, country: string) => {
        const current = rangeCountriesFor(serviceKey);
        const exists = current.some((c) => c.toLowerCase() === country.toLowerCase());
        const next = exists
            ? current.filter((c) => c.toLowerCase() !== country.toLowerCase())
            : [...current, country];
        set(rangeCountriesKey(serviceKey), next.join(","));
        set(rangeModeKey(serviceKey), "country");
    };

    const rotationStyleFor = (serviceKey: string): RotationStyle => {
        const raw = (draft[rotationStyleKey(serviceKey)] ?? "").trim().toLowerCase();
        if (raw === "serial_end" || raw === "random") return raw;
        return "serial_start";
    };

    const setRangeIdsFor = (serviceKey: string, ids: number[]) => {
        set(rangeSettingKey(serviceKey), ids.join(","));
        set(rangeModeKey(serviceKey), ids.length > 0 ? "custom" : "all");
        if (serviceKey === selectedServiceKeys[0]) {
            set("selected_range_ids", ids.join(","));
            set("selected_range_id", ids[0] ? String(ids[0]) : "");
        }
    };

    const toggleRange = (serviceKey: string, id: number) => {
        const ids = rangeIdsFor(serviceKey);
        setRangeIdsFor(
            serviceKey,
            ids.includes(id) ? ids.filter((selected) => selected !== id) : [...ids, id],
        );
    };

    const toggleService = (key: string) => {
        const next = selectedServiceKeys.includes(key)
            ? selectedServiceKeys.filter((selected) => selected !== key)
            : [...selectedServiceKeys, key];
        set("selected_services", next.join(","));
        set("selected_service", next[0] ?? "");
        if (!next.includes(activeRangeService)) {
            setActiveRangeService(next[0] ?? services[0]?.key ?? "");
        }
    };

    const activeRangeIds = activeRangeService ? rangeIdsFor(activeRangeService) : [];
    const activeRangeMode: RangeMode = activeRangeService ? rangeModeFor(activeRangeService) : "all";
    const activeRangeCountries = activeRangeService ? rangeCountriesFor(activeRangeService) : [];
    const activeRotationStyle: RotationStyle = activeRangeService ? rotationStyleFor(activeRangeService) : "serial_start";
    const activeServiceName =
        services.find((service) => service.key === activeRangeService)?.name ?? "this service";

    // Group saved ranges by country for the country category selector.
    const countryGroups = useMemo(() => {
        const groups = new Map<string, { name: string; ranges: Range[] }>();
        for (const range of ranges) {
            const label = range.country.trim();
            if (!label) continue;
            const key = label.toLowerCase();
            const group = groups.get(key);
            if (group) group.ranges.push(range);
            else groups.set(key, { name: label, ranges: [range] });
        }
        return Array.from(groups.values()).sort((a, b) => a.name.localeCompare(b.name));
    }, [ranges]);
    const countryQuery = countrySearch.trim().toLowerCase();
    const visibleCountries = countryGroups.filter((group) => {
        if (showSelectedCountriesOnly && !activeRangeCountries.some((c) => c.toLowerCase() === group.name.toLowerCase())) return false;
        if (!countryQuery) return true;
        return group.name.toLowerCase().includes(countryQuery) || group.ranges.some((r) => r.display.toLowerCase().includes(countryQuery));
    });

    const query = rangeSearch.trim().toLowerCase();
    const scopedRanges = showSelectedOnly
        ? ranges.filter((range) => activeRangeIds.includes(range.id))
        : ranges;
    const visibleRanges = query
        ? scopedRanges.filter(
              (range) =>
                  range.display.toLowerCase().includes(query) ||
                  (range.country || "").toLowerCase().includes(query),
          )
        : scopedRanges;

    const serviceRoundsKey = (serviceKey: string) => `service_rounds_${serviceKey}`;
    const serviceResetEveryKey = (serviceKey: string) => `service_reset_every_${serviceKey}`;
    const serviceRotateNumbersKey = (serviceKey: string) => `service_rotate_numbers_${serviceKey}`;
    const serviceResendTriesKey = (serviceKey: string) => `service_resend_tries_${serviceKey}`;

    const save = async () => {
        try {
            const toSave: Record<string, string> = {
                ...draft,
                selected_services: selectedServiceKeys.join(","),
                selected_service: selectedServiceKeys[0] ?? "",
                selected_tempmail_ids: tempMailIds.join(","),
                selected_tempmail_id: tempMailIds[0] ? String(tempMailIds[0]) : "",
            };
            for (const key of serviceKeys) {
                const settingKey = rangeSettingKey(key);
                if (toSave[settingKey] === undefined) toSave[settingKey] = rangeIdsFor(key).join(",");
                if (!toSave[rangeModeKey(key)]) toSave[rangeModeKey(key)] = rangeModeFor(key);
                if (!toSave[rotationStyleKey(key)]) toSave[rotationStyleKey(key)] = rotationStyleFor(key);
                toSave[serviceRoundsKey(key)] = (toSave[serviceRoundsKey(key)] ?? "5").trim() || "5";
                toSave[serviceResetEveryKey(key)] = (toSave[serviceResetEveryKey(key)] ?? "0").trim() || "0";
                if (key === "autodesk" || key === "bumrungrad") {
                    toSave[serviceRotateNumbersKey(key)] =
                        (toSave[serviceRotateNumbersKey(key)] ?? "5").trim() || "5";
                }
                if (key === "bumrungrad") {
                    toSave[serviceResendTriesKey(key)] =
                        (toSave[serviceResendTriesKey(key)] ?? "4").trim() || "4";
                }
            }
            await api.config.setMany(toSave);
            loadedSignature.current = signature(toSave);
            dirty.current = false;
            setHasUnsaved(false);
            setDraft(toSave);
            setMessage("Settings saved");
        } catch (e) {
            setMessage(String(e));
        }
    };

    const openSelectedProvider = async () => {
        const id = Number(tempMailIds[0] || draft.selected_tempmail_id || providers[0]?.id || 0);
        if (!id) {
            setMessage("No temp-mail websites configured");
            return;
        }
        try {
            await api.config.set("selected_tempmail_id", String(id));
            await api.providers.setEnabled(id, true);
            await api.tempSite.open();
            onOpenSite?.();
        } catch (e) {
            setMessage(String(e));
        }
    };

    const openServiceSite = async (key?: string) => {
        try {
            const info = await api.serviceSite.open(key);
            onOpenService?.(info);
        } catch (e) {
            setMessage(String(e));
        }
    };

    const addRange = async () => {
        try {
            const added = await api.ranges.add({ display: newRange, country: newCountry || undefined });
            setNewRange("");
            setNewCountry("");
            setRanges(await api.ranges.list());
            setMessage(`Added ${added.display}${added.country ? ` (${added.country})` : ""}`);
        } catch (e) {
            setMessage(String(e));
        }
    };

    const deleteRange = async (range: Range) => {
        try {
            await api.ranges.delete(range.id);
            setRanges((current) => current.filter((item) => item.id !== range.id));
            setDraft((current) => {
                const next = { ...current };
                for (const key of Object.keys(next)) {
                    if (key === "selected_range_ids" || key.startsWith("service_ranges_")) {
                        next[key] = parseRangeIds(next[key])
                            .filter((id) => id !== range.id)
                            .join(",");
                    } else if (key === "selected_range_id" && Number(next[key]) === range.id) {
                        next[key] = "";
                    }
                }
                return next;
            });
            setMessage(`Deleted ${range.display}`);
        } catch (e) {
            setMessage(String(e));
        }
    };

    const rangeSummaryLabel = (key: string) => {
        const mode = rangeModeFor(key);
        if (mode === "country") {
            const countries = rangeCountriesFor(key);
            if (!countries.length) return "Country (none)";
            return countries.length === 1 ? countries[0] : `${countries.length} countries`;
        }
        if (mode === "all") return "All";
        const count = rangeIdsFor(key).length;
        return count ? `${count} custom` : "All";
    };

    const waitDefs = SERVICE_WAIT_DEFS.filter(
        (def) =>
            def.service === "__engine" ||
            services.some((svc) => svc.key === def.service) ||
            selectedServiceKeys.includes(def.service) ||
            services.length === 0,
    );
    const currentWaitDef = waitDefs.find((d) => d.service === activeWaitService) ?? waitDefs[0];

    return (
        <div className="mx-auto flex max-w-6xl flex-col gap-4 pb-6">
            {/* Top sticky action bar */}
            <div className="sticky top-0 z-10 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/95 px-4 py-3 shadow-sm backdrop-blur-xs">
                <div className="flex flex-wrap items-center gap-2">
                    <h1 className="text-base font-semibold tracking-tight">Configuration</h1>
                    {syncState && (
                        <span title={syncState.syncEnabled
                            ? "API, service, range, wait, and temp-mail settings are shared with synced instances"
                            : "API, service, range, wait, and temp-mail settings apply only to this instance"}
                        >
                            <Badge tone={syncState.syncEnabled ? "slate" : "amber"}>
                                {syncState.syncEnabled
                                    ? (syncState.forcedGroup ? `Editing: ${syncState.groupId}` : "Editing: Shared group")
                                    : "Editing: This instance only"}
                            </Badge>
                        </span>
                    )}
                    {hasUnsaved && <Badge tone="amber">Unsaved changes</Badge>}
                    {message && (
                        <span className="rounded-md bg-muted px-2.5 py-1 text-xs text-foreground">
                            {message}
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-2">
                    <Button variant="outline" className="py-1.5 text-xs" onClick={() => void load()}>
                        Reload
                    </Button>
                    <Button className="py-1.5 text-xs" onClick={() => void save()}>
                        Save settings
                    </Button>
                </div>
            </div>

            {/* Section navigation */}
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
                {SECTIONS.map((item) => {
                    const active = section === item.id;
                    return (
                        <button
                            key={item.id}
                            type="button"
                            onClick={() => setSection(item.id)}
                            className={cn(
                                "cursor-pointer rounded-xl border p-3 text-left transition-all",
                                active
                                    ? "border-primary bg-primary/8 shadow-xs"
                                    : "border-border bg-card hover:border-primary/40 hover:bg-accent/40",
                            )}
                        >
                            <div className={cn("text-xs font-semibold", active ? "text-primary" : "text-foreground")}>
                                {item.label}
                            </div>
                            <div className="mt-0.5 line-clamp-1 text-2xs text-muted-foreground">
                                {item.hint}
                            </div>
                        </button>
                    );
                })}
            </div>

            {/* Section 1: Services & API */}
            {section === "services" && (
                <div className="grid gap-4 lg:grid-cols-2">
                    <Card title="Number API" description="Endpoint and authentication header for fetching phone numbers.">
                        <div className="space-y-3">
                            <Field label="getnum API URL">
                                <Input
                                    value={draft.number_api_url ?? ""}
                                    onChange={(e) => set("number_api_url", e.target.value)}
                                />
                            </Field>
                            <Field label="getnum API header" hint='Example: mauthapi="token"'>
                                <Input
                                    value={draft.number_api_header ?? ""}
                                    onChange={(e) => set("number_api_header", e.target.value)}
                                />
                            </Field>
                        </div>
                    </Card>

                    <Card
                        title="Temp-mail websites"
                        description="Rotated automatically every 5 generated emails during runs."
                        actions={
                            <Button variant="outline" className="py-1.5 text-xs" onClick={() => void openSelectedProvider()}>
                                Open site
                            </Button>
                        }
                    >
                        <div className="space-y-1.5 rounded-lg border border-border bg-background p-2.5">
                            {providers.map((p) => (
                                <label
                                    key={p.id}
                                    className="flex cursor-pointer items-center gap-2.5 rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent/50"
                                >
                                    <input
                                        type="checkbox"
                                        className="h-4 w-4 accent-primary"
                                        checked={tempMailIds.includes(p.id)}
                                        onChange={() => toggleTempMail(p.id)}
                                    />
                                    <span className="font-medium">{p.name}</span>
                                    <span className="ml-auto truncate text-xs text-muted-foreground">{p.domain}</span>
                                </label>
                            ))}
                            {providers.length === 0 && (
                                <p className="px-1 py-1 text-xs text-muted-foreground">No temp-mail sites available.</p>
                            )}
                        </div>
                    </Card>

                    <Card
                        title="Active services"
                        description="Select one or more services to run in sequence."
                        className="lg:col-span-2"
                        actions={
                            <Button
                                variant="outline"
                                className="py-1.5 text-xs"
                                onClick={() => void openServiceSite(selectedServiceKeys[0])}
                            >
                                Open site
                            </Button>
                        }
                    >
                        <div className="grid gap-3 md:grid-cols-2">
                            <div className="space-y-1.5 rounded-lg border border-border bg-background p-3">
                                <div className="mb-1 text-xs font-medium text-muted-foreground">Enabled services</div>
                                {services.map((s) => (
                                    <div
                                        key={s.key}
                                        className="flex items-center justify-between rounded-md px-2 py-1.5 text-sm transition-colors hover:bg-accent/50"
                                    >
                                        <label className="flex flex-1 cursor-pointer items-center gap-2.5">
                                            <input
                                                type="checkbox"
                                                className="h-4 w-4 accent-primary"
                                                checked={selectedServiceKeys.includes(s.key)}
                                                onChange={() => toggleService(s.key)}
                                            />
                                            <span className="font-medium">{s.name}</span>
                                        </label>
                                        <div className="flex items-center gap-1.5">
                                            <Badge>{rangeSummaryLabel(s.key)}</Badge>
                                            <Button
                                                variant="ghost"
                                                className="px-1.5 py-0.5 text-2xs"
                                                title={`Open ${s.name} site`}
                                                onClick={() => void openServiceSite(s.key)}
                                            >
                                                Open site
                                            </Button>
                                        </div>
                                    </div>
                                ))}
                            </div>

                            <div className="space-y-2.5 rounded-lg border border-border bg-background p-3">
                                <div className="text-xs font-medium text-muted-foreground">
                                    Per-service run settings
                                </div>
                                {(selectedServiceKeys.length ? selectedServiceKeys : serviceKeys).map((key) => {
                                    const name = services.find((s) => s.key === key)?.name ?? key;
                                    const fbLive = ["1", "true", "yes", "on"].includes(
                                        (draft.facebook_live_range_enabled || "").trim().toLowerCase(),
                                    );
                                    return (
                                        <div key={key} className="space-y-1.5 rounded-lg border border-border/70 bg-card p-2.5">
                                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                                                <span className="font-semibold">{name}</span>
                                                <div className="flex items-center gap-3">
                                                    <label className="flex items-center gap-1.5">
                                                        <span className="text-muted-foreground">Rounds</span>
                                                        <input
                                                            type="number"
                                                            min={1}
                                                            className="w-14 rounded-md border border-input bg-background px-1.5 py-0.5 text-xs"
                                                            value={draft[serviceRoundsKey(key)] ?? "5"}
                                                            onChange={(e) => set(serviceRoundsKey(key), e.target.value)}
                                                        />
                                                    </label>
                                                    <label className="flex items-center gap-1.5">
                                                        <span className="text-muted-foreground">Reset/</span>
                                                        <input
                                                            type="number"
                                                            min={0}
                                                            className="w-14 rounded-md border border-input bg-background px-1.5 py-0.5 text-xs"
                                                            value={draft[serviceResetEveryKey(key)] ?? "0"}
                                                            onChange={(e) => set(serviceResetEveryKey(key), e.target.value)}
                                                            title="Reset browser after this many rounds (0 = disabled)"
                                                        />
                                                    </label>
                                                </div>
                                            </div>
                                            {key === "facebook" && (
                                                <label className="flex items-center gap-2 pt-1 text-xs text-muted-foreground">
                                                    <input
                                                        type="checkbox"
                                                        className="h-3.5 w-3.5 accent-primary"
                                                        checked={fbLive}
                                                        onChange={(e) =>
                                                            set("facebook_live_range_enabled", e.target.checked ? "1" : "0")
                                                        }
                                                    />
                                                    <span>Use live console range for each round</span>
                                                </label>
                                            )}
                                            {(key === "autodesk" || key === "bumrungrad") && (
                                                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1 text-xs text-muted-foreground">
                                                    <label className="flex items-center gap-2">
                                                        <span>Rotate range after</span>
                                                        <input
                                                            type="number"
                                                            min={1}
                                                            className="w-14 rounded-md border border-input bg-background px-1.5 py-0.5 text-xs text-foreground"
                                                            value={draft[serviceRotateNumbersKey(key)] ?? "5"}
                                                            onChange={(e) =>
                                                                set(serviceRotateNumbersKey(key), e.target.value)
                                                            }
                                                            title="Rotate to the next selected range after this many generated numbers"
                                                        />
                                                        <span>numbers</span>
                                                    </label>
                                                    {key === "bumrungrad" && (
                                                        <label className="flex items-center gap-2">
                                                            <span>Resend tries</span>
                                                            <input
                                                                type="number"
                                                                min={0}
                                                                className="w-14 rounded-md border border-input bg-background px-1.5 py-0.5 text-xs text-foreground"
                                                                value={draft[serviceResendTriesKey(key)] ?? "4"}
                                                                onChange={(e) =>
                                                                    set(serviceResendTriesKey(key), e.target.value)
                                                                }
                                                                title="How many times Resend code is clicked per round (0 = none)"
                                                            />
                                                        </label>
                                                    )}
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="mt-4">
                            <Field
                                label="Facebook live console API URL"
                                hint="Used when Facebook live range is enabled."
                            >
                                <Input
                                    value={
                                        draft.facebook_console_api_url ??
                                        "https://api.2oo9.cloud/MXS47FLFX0U/tness/@public/api/console"
                                    }
                                    onChange={(e) => set("facebook_console_api_url", e.target.value)}
                                />
                            </Field>
                        </div>
                    </Card>
                </div>
            )}

            {/* Section 2: Ranges & Rotation */}
            {section === "ranges" && (
                <div className="space-y-4">
                    <Card
                        title="Ranges per service"
                        description="Choose a service to configure its range pool, country categories, and rotation style."
                    >
                        <div className="mb-4 flex flex-wrap gap-1.5">
                            {services.map((service) => {
                                const active = service.key === activeRangeService;
                                return (
                                    <button
                                        key={service.key}
                                        type="button"
                                        onClick={() => setActiveRangeService(service.key)}
                                        className={cn(
                                            "cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                                            active
                                                ? "border-primary bg-primary text-primary-foreground shadow-2xs"
                                                : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                                        )}
                                    >
                                        {service.name}{" "}
                                        <span className={active ? "opacity-80" : "text-muted-foreground"}>
                                            ({rangeSummaryLabel(service.key)})
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        {/* Mode + Rotation style */}
                        <div className="grid gap-4 lg:grid-cols-2">
                            <div className="rounded-lg border border-border bg-background p-3.5">
                                <div className="mb-2 text-xs font-semibold text-foreground">
                                    Range selection mode for {activeServiceName}
                                </div>
                                <div className="grid grid-cols-3 gap-2">
                                    {(
                                        [
                                            { id: "all", label: "Rotate all", sub: `${ranges.length} saved` },
                                            { id: "country", label: "By country", sub: `${countryGroups.length} countries` },
                                            { id: "custom", label: "Custom", sub: `${activeRangeIds.length} picked` },
                                        ] as const
                                    ).map((m) => {
                                        const selected = activeRangeMode === m.id;
                                        return (
                                            <button
                                                key={m.id}
                                                type="button"
                                                disabled={!activeRangeService}
                                                onClick={() => activeRangeService && setRangeModeFor(activeRangeService, m.id)}
                                                className={cn(
                                                    "cursor-pointer rounded-lg border p-2.5 text-left transition-all",
                                                    selected
                                                        ? "border-primary bg-primary/10 text-foreground"
                                                        : "border-border bg-card text-muted-foreground hover:bg-accent/40",
                                                )}
                                            >
                                                <div className={cn("text-xs font-semibold", selected && "text-primary")}>
                                                    {m.label}
                                                </div>
                                                <div className="mt-0.5 text-2xs text-muted-foreground">{m.sub}</div>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>

                            <div className="rounded-lg border border-border bg-background p-3.5">
                                <div className="mb-2 text-xs font-semibold text-foreground">
                                    Auto-rotation style
                                </div>
                                <div className="grid grid-cols-3 gap-2">
                                    {ROTATION_STYLES.map((style) => {
                                        const selected = activeRotationStyle === style.value;
                                        return (
                                            <button
                                                key={style.value}
                                                type="button"
                                                disabled={!activeRangeService}
                                                onClick={() =>
                                                    activeRangeService && set(rotationStyleKey(activeRangeService), style.value)
                                                }
                                                className={cn(
                                                    "cursor-pointer rounded-lg border p-2.5 text-left transition-all",
                                                    selected
                                                        ? "border-primary bg-primary/10 text-foreground"
                                                        : "border-border bg-card text-muted-foreground hover:bg-accent/40",
                                                )}
                                            >
                                                <div className={cn("text-xs font-semibold", selected && "text-primary")}>
                                                    {style.label}
                                                </div>
                                                <div className="mt-0.5 text-2xs text-muted-foreground">{style.desc}</div>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        </div>

                        {/* Country category selector when By country mode is active */}
                        {activeRangeMode === "country" && (
                            <div className="mt-4 rounded-lg border border-border bg-background p-3.5">
                                <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                                    <div>
                                        <div className="text-xs font-semibold text-foreground">
                                            Country categories for {activeServiceName}
                                        </div>
                                        <p className="text-2xs text-muted-foreground">
                                            Select one or more countries to auto-rotate across all saved ranges in those countries.
                                        </p>
                                    </div>
                                    {activeRangeCountries.length > 0 && (
                                        <Button
                                            type="button"
                                            variant="ghost"
                                            className="px-2 py-1 text-xs"
                                            onClick={() =>
                                                activeRangeService && set(rangeCountriesKey(activeRangeService), "")
                                            }
                                        >
                                            Clear countries
                                        </Button>
                                    )}
                                </div>
                                {countryGroups.length > 0 && (
                                    <div className="mb-2 flex flex-wrap items-center gap-2">
                                        <Input
                                            type="search"
                                            aria-label="Search countries"
                                            placeholder="Search countries"
                                            className="min-w-48 flex-1"
                                            value={countrySearch}
                                            onChange={(event) => setCountrySearch(event.target.value)}
                                        />
                                        <label className="flex items-center gap-2 text-xs text-muted-foreground">
                                            <input
                                                type="checkbox"
                                                className="h-4 w-4 accent-primary"
                                                checked={showSelectedCountriesOnly}
                                                onChange={(e) => setShowSelectedCountriesOnly(e.target.checked)}
                                            />
                                            Show selected only
                                        </label>
                                    </div>
                                )}
                                {countryGroups.length === 0 && (
                                    <p className="py-2 text-xs text-muted-foreground">
                                        No ranges have a country assigned yet. Add ranges with a country below.
                                    </p>
                                )}
                                {countryGroups.length > 0 && visibleCountries.length === 0 && (
                                    <p role="status" className="py-2 text-xs text-muted-foreground">
                                        {showSelectedCountriesOnly && activeRangeCountries.length === 0
                                            ? `No countries selected for ${activeServiceName}.`
                                            : showSelectedCountriesOnly && !countrySearch.trim()
                                              ? `No selected countries for ${activeServiceName}.`
                                              : `No countries match “${countrySearch.trim()}”.`}
                                    </p>
                                )}
                                {visibleCountries.length > 0 && (
                                    <div className="grid max-h-64 gap-2 overflow-y-auto p-1">
                                        {visibleCountries.map((group) => {
                                            const checked = activeRangeCountries.some(
                                                (c) => c.toLowerCase() === group.name.toLowerCase(),
                                            );
                                            return (
                                                <div
                                                    key={group.name}
                                                    className={cn(
                                                        "flex items-start gap-2 rounded-lg border px-3 text-xs",
                                                        checked
                                                            ? "border-primary bg-primary/10 text-foreground"
                                                            : "border-border bg-card",
                                                    )}
                                                >
                                                    <input
                                                        type="checkbox"
                                                        aria-label={`Include ${group.name} in rotation`}
                                                        className="mt-3.5 size-3.5 shrink-0 cursor-pointer accent-primary"
                                                        checked={checked}
                                                        onChange={() =>
                                                            activeRangeService &&
                                                            toggleRangeCountryFor(activeRangeService, group.name)
                                                        }
                                                    />
                                                    <details className="group min-w-0 flex-1">
                                                        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-md py-2.5 font-medium hover:text-accent-foreground">
                                                            <span className="flex-1">{group.name}</span>
                                                            <Badge className="shrink-0">
                                                                {group.ranges.length} {group.ranges.length === 1 ? "range" : "ranges"}
                                                            </Badge>
                                                            <svg
                                                                aria-hidden="true"
                                                                className="size-3.5 shrink-0 transition-transform group-open:rotate-180"
                                                                viewBox="0 0 16 16"
                                                                fill="none"
                                                                stroke="currentColor"
                                                            >
                                                                <path d="m4 6 4 4 4-4" />
                                                            </svg>
                                                        </summary>
                                                        <ul className="grid grid-cols-[repeat(auto-fill,minmax(8rem,1fr))] gap-2 border-t py-2 font-mono">
                                                            {group.ranges.map((range) => (
                                                                <li className="rounded-md bg-muted px-2 py-1" key={range.id}>
                                                                    {range.display}
                                                                </li>
                                                            ))}
                                                        </ul>
                                                    </details>
                                                </div>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        )}
                    </Card>

                    {/* Saved ranges list + Add/Delete */}
                    <Card
                        title="Saved ranges"
                        description="Check individual ranges for Custom mode, or add/remove ranges in the database."
                    >
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                            <label className="flex items-center gap-2 text-xs text-muted-foreground">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4 accent-primary"
                                    checked={showSelectedOnly}
                                    onChange={(e) => setShowSelectedOnly(e.target.checked)}
                                />
                                Show selected only
                            </label>
                            <Input
                                type="search"
                                value={rangeSearch}
                                onChange={(e) => setRangeSearch(e.target.value)}
                                placeholder="Search range or country"
                                aria-label="Search ranges"
                                className="w-full sm:w-64"
                            />
                        </div>

                        <div className="max-h-64 space-y-1 overflow-y-auto rounded-lg border border-border bg-background p-2">
                            {ranges.length === 0 && (
                                <p className="px-2 py-2 text-xs text-muted-foreground">No ranges configured.</p>
                            )}
                            {ranges.length > 0 && visibleRanges.length === 0 && (
                                <p className="px-2 py-2 text-xs text-muted-foreground">
                                    {showSelectedOnly && activeRangeIds.length === 0
                                        ? `No custom ranges selected for ${activeServiceName}.`
                                        : query
                                          ? `No ranges match "${rangeSearch.trim()}".`
                                          : `No ranges found.`}
                                </p>
                            )}
                            {visibleRanges.map((r) => (
                                <div
                                    key={r.id}
                                    className="flex items-center gap-2 rounded-md px-2 py-1 text-sm transition-colors hover:bg-accent/40"
                                >
                                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                                        <input
                                            type="checkbox"
                                            className="h-4 w-4 accent-primary"
                                            checked={activeRangeIds.includes(r.id)}
                                            disabled={!activeRangeService}
                                            onChange={() => {
                                                if (activeRangeService) toggleRange(activeRangeService, r.id);
                                            }}
                                        />
                                        <span className="font-mono text-xs font-medium">{r.display}</span>
                                        {r.country && <Badge>{r.country}</Badge>}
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

                        <div className="mt-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] gap-2">
                            <Input
                                value={newRange}
                                onChange={(e) => setNewRange(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") void addRange();
                                }}
                                placeholder="99277XXX"
                                aria-label="New range"
                            />
                            <Input
                                value={newCountry}
                                onChange={(e) => setNewCountry(e.target.value)}
                                onKeyDown={(e) => {
                                    if (e.key === "Enter") void addRange();
                                }}
                                placeholder={countryFromPrefix(newRange) || "Country (optional)"}
                                aria-label="Country for new range"
                            />
                            <Button variant="outline" onClick={() => void addRange()}>
                                Add range
                            </Button>
                        </div>
                        <p className="mt-1.5 text-2xs text-muted-foreground">
                            Country is auto-detected from the prefix; type in the second field to override it.
                        </p>
                    </Card>
                </div>
            )}

            {/* Section 3: Wait Times */}
            {section === "waits" && (
                <Card
                    title="Automation wait times (seconds)"
                    description="Env ON applies when browser environment/proxy is enabled for that service; Env OFF applies when disabled."
                >
                    <div className="mb-4 flex flex-wrap gap-1.5">
                        {waitDefs.map((def) => {
                            const active = currentWaitDef?.service === def.service;
                            return (
                                <button
                                    key={def.service}
                                    type="button"
                                    onClick={() => setActiveWaitService(def.service)}
                                    className={cn(
                                        "cursor-pointer rounded-lg border px-3 py-1.5 text-xs font-medium transition-colors",
                                        active
                                            ? "border-primary bg-primary text-primary-foreground shadow-2xs"
                                            : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-foreground",
                                    )}
                                >
                                    {def.label}
                                </button>
                            );
                        })}
                    </div>

                    {currentWaitDef && (
                        <div className="rounded-lg border border-border bg-background p-3.5">
                            <div className="mb-2 grid grid-cols-[minmax(0,1fr)_100px_100px] gap-2 px-1 text-2xs font-medium text-muted-foreground">
                                <span>Step</span>
                                <span>Env ON (s)</span>
                                <span>Env OFF (s)</span>
                            </div>
                            <div className="divide-y divide-border/60">
                                {currentWaitDef.steps.map((step) => {
                                    const envKey = waitSettingKey(currentWaitDef.service, step.key, "env");
                                    const noEnvKey = waitSettingKey(currentWaitDef.service, step.key, "noenv");
                                    const envDefault = getWaitDefaultSec(currentWaitDef.service, step.key, "env");
                                    const noEnvDefault = getWaitDefaultSec(currentWaitDef.service, step.key, "noenv");
                                    return (
                                        <div
                                            key={step.key}
                                            className="grid grid-cols-[minmax(0,1fr)_100px_100px] items-center gap-2 py-2"
                                        >
                                            <div className="min-w-0">
                                                <div className="truncate text-xs font-medium" title={step.label}>
                                                    {step.label}
                                                </div>
                                                <div className="text-2xs text-muted-foreground">
                                                    default: {envDefault}s / {noEnvDefault}s
                                                </div>
                                            </div>
                                            <input
                                                type="number"
                                                min={0}
                                                step="0.5"
                                                className="w-full rounded-md border border-input bg-card px-2 py-1 text-xs"
                                                value={draft[envKey] ?? String(envDefault ?? 0)}
                                                onChange={(e) => set(envKey, e.target.value)}
                                                aria-label={`${currentWaitDef.label} ${step.label} env on seconds`}
                                            />
                                            <input
                                                type="number"
                                                min={0}
                                                step="0.5"
                                                className="w-full rounded-md border border-input bg-card px-2 py-1 text-xs"
                                                value={draft[noEnvKey] ?? String(noEnvDefault ?? 0)}
                                                onChange={(e) => set(noEnvKey, e.target.value)}
                                                aria-label={`${currentWaitDef.label} ${step.label} env off seconds`}
                                            />
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </Card>
            )}

            {/* Section 4: Browser & Proxy */}
            {section === "browser" && (
                <Card
                    title="Browser environment & proxy"
                    description="Controls timezone, locale, geolocation, WebRTC guard, and proxy for selected services."
                >
                    <div className="space-y-4">
                        <div className="rounded-lg border border-border bg-background p-3.5">
                            <div className="mb-2 flex items-center justify-between">
                                <span className="text-xs font-semibold">Apply browser environment for services</span>
                                <button
                                    type="button"
                                    className="cursor-pointer text-xs font-medium text-primary hover:underline"
                                    onClick={toggleAllEnvServices}
                                >
                                    {envAllServices ? "Deselect all" : "Select all"}
                                </button>
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-2">
                                {services.map((service) => (
                                    <label key={service.key} className="flex cursor-pointer items-center gap-1.5 text-xs">
                                        <input
                                            type="checkbox"
                                            className="h-3.5 w-3.5 accent-primary"
                                            checked={isEnvService(service.key)}
                                            onChange={(e) => setEnvService(service.key, e.target.checked)}
                                        />
                                        {service.name}
                                    </label>
                                ))}
                            </div>
                            <p className="mt-2 text-2xs text-muted-foreground">
                                {envNoServices
                                    ? "Disabled for all services."
                                    : envAllServices
                                      ? "Enabled for all services (default)."
                                      : `Enabled for: ${envServiceKeys.join(", ") || "none"}.`}
                            </p>
                        </div>

                        <div className="grid gap-3 sm:grid-cols-2">
                            {[
                                {
                                    key: "browser_timezone_enabled",
                                    title: "Timezone override",
                                    desc: "Use the number country's default IANA timezone.",
                                },
                                {
                                    key: "browser_locale_enabled",
                                    title: "Locale override",
                                    desc: "Match browser language and Accept-Language to the country.",
                                },
                                {
                                    key: "browser_geolocation_enabled",
                                    title: "Geolocation override",
                                    desc: "Report a country-level default location to pages.",
                                },
                                {
                                    key: "browser_webrtc_guard_enabled",
                                    title: "WebRTC leak guard",
                                    desc: "Block non-proxied UDP addresses from being exposed.",
                                },
                            ].map((opt) => (
                                <label
                                    key={opt.key}
                                    className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background p-3 text-sm transition-colors hover:bg-accent/30"
                                >
                                    <input
                                        type="checkbox"
                                        className="mt-0.5 h-4 w-4 accent-primary"
                                        checked={isOn(opt.key)}
                                        onChange={(e) => setOn(opt.key, e.target.checked)}
                                    />
                                    <span>
                                        <span className="font-medium">{opt.title}</span>
                                        <span className="block text-xs text-muted-foreground">{opt.desc}</span>
                                    </span>
                                </label>
                            ))}

                            <label className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-border bg-background p-3 text-sm transition-colors hover:bg-accent/30 sm:col-span-2">
                                <input
                                    type="checkbox"
                                    className="mt-0.5 h-4 w-4 accent-primary"
                                    checked={isOn("browser_proxy_enabled")}
                                    onChange={(e) => setOn("browser_proxy_enabled", e.target.checked)}
                                />
                                <span>
                                    <span className="font-medium">Proxy (optional)</span>
                                    <span className="block text-xs text-muted-foreground">
                                        Apply the rules below to the shared embedded-browser session.
                                    </span>
                                </span>
                            </label>
                        </div>

                        <Field label="Proxy rules">
                            <Input
                                value={draft.browser_proxy_rules ?? ""}
                                onChange={(e) => set("browser_proxy_rules", e.target.value)}
                                placeholder="http://user:pass@host:port or http://host:port:user:pass"
                            />
                            <p className="mt-1.5 text-xs text-muted-foreground">
                                For Evomi sticky sessions use{" "}
                                <code>
                                    http://core-residential.evomi.com:1000:user:pass_session-{"{session}"}_lifetime-5
                                </code>
                                . Use HTTP/HTTPS ports (Chromium cannot authenticate SOCKS5 proxies). Placeholders:{" "}
                                <code>{"{countryCode}"}</code>, <code>{"{country}"}</code>,{" "}
                                <code>{"{dialCode}"}</code>, <code>{"{timezone}"}</code>.
                            </p>
                        </Field>
                    </div>
                </Card>
            )}

            {/* Section 5: Diagnostics */}
            {section === "smoke" && (
                <Card
                    title="Smoke tests"
                    description="Save settings first before running diagnostics."
                >
                    <div className="flex flex-wrap items-center gap-3">
                        <Button
                            variant="outline"
                            onClick={() =>
                                void api.tempSite
                                    .open()
                                    .then((r) => setMessage(`Loaded ${r.service}: ${r.address}`))
                                    .catch((e) => setMessage(String(e)))
                            }
                        >
                            Load selected site
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() =>
                                void api.smoke
                                    .number({
                                        url: draft.number_api_url,
                                        header: draft.number_api_header,
                                        rangeId: draft.selected_range_id,
                                    })
                                    .then((r) => setMessage(`Number: ${r.phone} (${r.range})`))
                                    .catch((e) => setMessage(String(e)))
                            }
                        >
                            Test getnum
                        </Button>
                        <Button
                            variant="outline"
                            onClick={() =>
                                void api.browser
                                    .testProxy()
                                    .then((r) =>
                                        setMessage(
                                            r.proxyConfigured
                                                ? `Proxy test opened in Free Browser (${r.url}). Rules: ${r.proxyRules}${r.resolvedProxy ? ` Resolved: ${r.resolvedProxy}` : ""}`
                                                : `Proxy not configured; opened ${r.url} directly`,
                                        ),
                                    )
                                    .catch((e) => setMessage(String(e)))
                            }
                        >
                            Test proxy in Free Browser
                        </Button>
                    </div>
                </Card>
            )}
        </div>
    );
}
