import { useEffect, useRef, useState } from "react";
import { Button, Card, Field, Input, Select } from "../components/ui";
import { countryFromPrefix } from "../lib/countries";
import { api, type Provider, type Range, type Service } from "../lib/ipc";
import { SERVICE_WAIT_DEFS, getWaitDefaultSec, waitSettingKey } from "../lib/waitSteps";

type Props = { onOpenSite?: () => void };

export default function ConfigTab({ onOpenSite }: Props) {
    const [draft, setDraft] = useState<Record<string, string>>({});
    const [providers, setProviders] = useState<Provider[]>([]);
    const [ranges, setRanges] = useState<Range[]>([]);
    const [services, setServices] = useState<Service[]>([]);
    const [newRange, setNewRange] = useState("");
    const [newCountry, setNewCountry] = useState("");
    const [rangeSearch, setRangeSearch] = useState("");
    const [activeRangeService, setActiveRangeService] = useState("");
    const [showSelectedOnly, setShowSelectedOnly] = useState(false);
    const [message, setMessage] = useState("");
    const dirty = useRef(false);
    const loadedSignature = useRef("");

    const signature = (config: Record<string, string>) => JSON.stringify(Object.entries(config).sort(([a], [b]) => a.localeCompare(b)));

    const load = async () => {
        const [config, p, r, s] = await Promise.all([
            api.config.get(),
            api.providers.list(),
            api.ranges.list(),
            api.services.list(),
        ]);
        loadedSignature.current = signature(config);
        dirty.current = false;
        setDraft(config);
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
    }, []);

    useEffect(() => {
        const timer = setInterval(() => {
            void Promise.all([api.providers.list(), api.ranges.list(), api.services.list()]).then(([p, r, s]) => {
                setProviders(p.filter((item) => item.url));
                setRanges(r.filter((item) => item.enabled));
                setServices(s);
            }).catch(() => undefined);
            if (!dirty.current) {
                void api.config.get().then((config) => {
                    const nextSignature = signature(config);
                    if (nextSignature !== loadedSignature.current) void load().catch(() => undefined);
                }).catch(() => undefined);
            }
        }, 2000);
        return () => clearInterval(timer);
    }, []);

    const set = (key: string, value: string) => {
        dirty.current = true;
        setDraft((d) => ({ ...d, [key]: value }));
    };
    const isOn = (key: string) =>
        ["1", "true", "yes", "on"].includes((draft[key] ?? "").trim().toLowerCase());
    const setOn = (key: string, enabled: boolean) => set(key, enabled ? "1" : "0");

    const envServicesRaw = (
        draft.browser_env_services ??
        draft.browser_proxy_services ??
        ""
    ).trim();
    const envServiceKeys =
        envServicesRaw && envServicesRaw !== "none"
            ? envServicesRaw
                  .split(",")
                  .map((s) => s.trim())
                  .filter(Boolean)
            : [];
    const envAllServices = !envServicesRaw; // empty = all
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
        if (envAllServices) {
            set("browser_env_services", "none");
        } else if (envNoServices) {
            set("browser_env_services", "");
        } else {
            const allSelected = all.every((k) => envServiceKeys.includes(k));
            set("browser_env_services", allSelected ? "none" : "");
        }
    };

    const serviceKeys = services.map((service) => service.key);
    const selectedServiceKeys = (draft.selected_services ?? draft.selected_service ?? "")
        .split(",")
        .map((value) => value.trim())
        .filter((key) => serviceKeys.includes(key));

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
    const parseRangeIds = (value?: string) =>
        (value ?? "")
            .split(",")
            .map((part) => Number(part.trim()))
            .filter((id) => Number.isFinite(id) && id > 0);

    const rangeIdsFor = (serviceKey: string) => {
        const explicit = draft[rangeSettingKey(serviceKey)];
        // A missing per-service key inherits the old global selection, matching the engine.
        const raw =
            explicit !== undefined
                ? explicit
                : (draft.selected_range_ids ?? draft.selected_range_id ?? "");
        return parseRangeIds(raw);
    };

    const setRangeIdsFor = (serviceKey: string, ids: number[]) => {
        set(rangeSettingKey(serviceKey), ids.join(","));
        // Keep the legacy single-service settings in sync for smoke tests and older installs.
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
    const activeServiceName =
        services.find((service) => service.key === activeRangeService)?.name ?? "this service";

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

    const save = async () => {
        try {
            const toSave: Record<string, string> = {
                ...draft,
                selected_services: selectedServiceKeys.join(","),
                selected_service: selectedServiceKeys[0] ?? "",
                selected_tempmail_ids: tempMailIds.join(","),
                selected_tempmail_id: tempMailIds[0] ? String(tempMailIds[0]) : "",
            };
            // Materialize inherited range selections so every service keeps its own assignment.
            for (const key of serviceKeys) {
                const settingKey = rangeSettingKey(key);
                if (toSave[settingKey] === undefined)
                    toSave[settingKey] = rangeIdsFor(key).join(",");
                toSave[serviceRoundsKey(key)] = (toSave[serviceRoundsKey(key)] ?? "5").trim() || "5";
                toSave[serviceResetEveryKey(key)] = (toSave[serviceResetEveryKey(key)] ?? "0").trim() || "0";
                if (key === "autodesk") {
                    toSave.service_rotate_numbers_autodesk = (toSave.service_rotate_numbers_autodesk ?? "5").trim() || "5";
                }
            }
            await api.config.setMany(toSave);
            loadedSignature.current = signature(toSave);
            dirty.current = false;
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
            const idsToSave = tempMailIds.length ? tempMailIds : [id];
            await api.config.setMany({ selected_tempmail_ids: idsToSave.join(","), selected_tempmail_id: String(id) });
            await api.providers.setEnabled(id, true);
            const config = await api.config.get();
            loadedSignature.current = signature(config);
            dirty.current = false;
            setDraft(config);
            setMessage("Opening temp-mail site inside the app");
            onOpenSite?.();
        } catch (e) {
            setMessage(String(e));
        }
    };

    const refreshRanges = async () => {
        const list = await api.ranges.list();
        setRanges(list.filter((x) => x.enabled));
    };

    const addRange = async () => {
        const display = newRange.trim().toUpperCase();
        if (!display) {
            setMessage("Enter a range first");
            return;
        }
        try {
            const range = await api.ranges.add({ display, country: newCountry.trim() });
            setNewRange("");
            setNewCountry("");
            await refreshRanges();
            setMessage(`Added range ${range.display}${range.country ? ` — ${range.country}` : ""}`);
        } catch (e) {
            setMessage(String(e));
        }
    };

    const deleteRange = async (range: Range) => {
        try {
            await api.ranges.delete(range.id);
            await refreshRanges();
            // Keep unsaved per-service assignments in the draft, just drop the deleted id.
            setDraft((current) => {
                const next = { ...current };
                for (const key of Object.keys(next)) {
                    if (key === "selected_range_ids" || key.startsWith("service_ranges_")) {
                        next[key] = parseRangeIds(next[key])
                            .filter((id) => id !== range.id)
                            .join(",");
                    }
                }
                if (Number(next.selected_range_id) === range.id) next.selected_range_id = "";
                return next;
            });
            setMessage(`Deleted range ${range.display}`);
        } catch (e) {
            setMessage(String(e));
        }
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
                <Card title="Target services">
                    <div className="mb-1 text-xs text-muted-foreground">Services to run</div>
                    <div className="space-y-1">
                        {services.length === 0 && (
                            <p className="text-xs text-muted-foreground">No services configured.</p>
                        )}
                        {services.map((service) => (
                            <label
                                key={service.key}
                                className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent/40"
                            >
                                <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={selectedServiceKeys.includes(service.key)}
                                    onChange={() => toggleService(service.key)}
                                />
                                <span className="font-medium">{service.name}</span>
                                {service.key === "facebook" && (
                                    <span className="ml-auto flex items-center gap-2 text-xs text-muted-foreground" onClick={(e) => e.stopPropagation()}>
                                        <span>Live console range</span>
                                        <input
                                            type="checkbox"
                                            className="h-4 w-4"
                                            checked={["1", "true", "yes", "on"].includes((draft.facebook_live_range_enabled || "").trim().toLowerCase())}
                                            onChange={(e) => set("facebook_live_range_enabled", e.target.checked ? "1" : "0")}
                                        />
                                    </span>
                                )}
                            </label>
                        ))}
                    </div>
                    <div className="mt-3 space-y-2 border-t border-border pt-3">
                        <div className="text-xs text-muted-foreground">
                            Per-service run settings (when multiple services selected).
                        </div>
                        {(selectedServiceKeys.length ? selectedServiceKeys : serviceKeys).map((key) => {
                            const name = services.find((s) => s.key === key)?.name ?? key;
                            const fbLive = ["1", "true", "yes", "on"].includes((draft.facebook_live_range_enabled || "").trim().toLowerCase());
                            return (
                                <div key={key} className="space-y-1">
                                    <div className="grid grid-cols-[1fr_90px_90px] items-center gap-2 text-xs">
                                        <span className="truncate font-medium">{name}</span>
                                        <label className="flex items-center gap-1">
                                            <span className="text-muted-foreground">Rounds</span>
                                            <input
                                                type="number"
                                                min={1}
                                                className="w-14 rounded border border-border bg-background px-1 py-0.5 text-xs"
                                                value={draft[serviceRoundsKey(key)] ?? "5"}
                                                onChange={(e) => set(serviceRoundsKey(key), e.target.value)}
                                            />
                                        </label>
                                        <label className="flex items-center gap-1">
                                            <span className="text-muted-foreground">Reset/</span>
                                            <input
                                                type="number"
                                                min={0}
                                                className="w-14 rounded border border-border bg-background px-1 py-0.5 text-xs"
                                                value={draft[serviceResetEveryKey(key)] ?? "0"}
                                                onChange={(e) => set(serviceResetEveryKey(key), e.target.value)}
                                                title="Reset browser after this many rounds (0 = only between services / service default)"
                                            />
                                        </label>
                                    </div>
                                    {key === "facebook" && (
                                        <label className="flex items-center gap-2 pl-1 text-xs text-muted-foreground">
                                            <input
                                                type="checkbox"
                                                className="h-4 w-4"
                                                checked={fbLive}
                                                onChange={(e) => set("facebook_live_range_enabled", e.target.checked ? "1" : "0")}
                                            />
                                            <span>Use live console range for each round</span>
                                        </label>
                                    )}
                                    {key === "autodesk" && (
                                        <label className="flex items-center gap-2 pl-1 text-xs text-muted-foreground">
                                            <span>Rotate range after</span>
                                            <input
                                                type="number"
                                                min={1}
                                                className="w-14 rounded border border-border bg-background px-1 py-0.5 text-xs text-foreground"
                                                value={draft.service_rotate_numbers_autodesk ?? "5"}
                                                onChange={(e) => set("service_rotate_numbers_autodesk", e.target.value)}
                                                title="Rotate to the next selected range after this many generated numbers"
                                            />
                                            <span>numbers</span>
                                        </label>
                                    )}
                                </div>
                            );
                        })}
                        <p className="text-[11px] text-muted-foreground">
                            Rounds = how many runs per cycle. Reset/ = browser reset after N rounds (0 disables mid-batch reset; services like Instagram always reset per round).
                        </p>
                    </div>
                </Card>

                <Card title="Temp mail websites">
                    <div className="mb-1 text-xs text-muted-foreground">Select one or more sites</div>
                    <div className="space-y-1">
                        {providers.length === 0 && (
                            <p className="text-xs text-muted-foreground">No temp-mail sites configured.</p>
                        )}
                        {providers.map((p) => (
                            <label key={p.id} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-accent/40">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={tempMailIds.includes(p.id)}
                                    onChange={() => toggleTempMail(p.id)}
                                />
                                <span className="font-medium">{p.name}</span>
                                <span className="truncate text-xs text-muted-foreground">{p.url}</span>
                            </label>
                        ))}
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">
                        Multi-select: each selected temp-mail site is used for 5 generated emails, then automation switches to the next. One selected: only that site is used.
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                        <Button onClick={() => void openSelectedProvider()}>Open site</Button>
                        <Button
                            variant="outline"
                            onClick={() =>
                                void api.tempSite
                                    .open(tempMailIds[0])
                                    .then((r) => setMessage(`Loaded ${r.service}: ${r.address}`))
                                    .catch((e) => setMessage(String(e)))
                            }
                        >
                            Load selected site
                        </Button>
                    </div>
                </Card>

                <Card title="Number API">
                    <Field label="URL">
                        <Input
                            value={draft.number_api_url ?? ""}
                            onChange={(e) => set("number_api_url", e.target.value)}
                        />
                    </Field>
                    <Field label='Auth header (required, e.g. mauthapi="token")'>
                        <Input
                            value={draft.number_api_header ?? ""}
                            onChange={(e) => set("number_api_header", e.target.value)}
                            placeholder='mauthapi="your-token"'
                        />
                        <p className="mt-1 text-xs text-muted-foreground">
                            The getnum API rejects requests without this header. Click Save settings
                            after changing it.
                        </p>
                    </Field>
                    <Field label="Facebook live console API URL">
                        <Input
                            value={draft.facebook_console_api_url ?? "https://api.2oo9.cloud/MXS47FLFX0U/tness/@public/api/console"}
                            onChange={(e) => set("facebook_console_api_url", e.target.value)}
                            placeholder="https://api.2oo9.cloud/MXS47FLFX0U/tness/@public/api/console"
                        />
                        <p className="mt-1 text-xs text-muted-foreground">
                            Used only when Facebook live range is enabled. It picks the latest Facebook hit range and calls the number API with that range.
                        </p>
                    </Field>
                </Card>

                <Card title="Range assignment">
                    <div className="mb-1 text-xs text-muted-foreground">Ranges per service</div>
                    <div className="mb-3 flex flex-wrap gap-1">
                        {services.map((service) => {
                            const count = rangeIdsFor(service.key).length;
                            const active = service.key === activeRangeService;
                            return (
                                <button
                                    key={service.key}
                                    type="button"
                                    onClick={() => setActiveRangeService(service.key)}
                                    className={`rounded-md border px-2 py-1 text-xs ${
                                        active
                                            ? "border-primary bg-accent text-foreground"
                                            : "border-border text-muted-foreground hover:bg-accent/40"
                                    }`}
                                >
                                    {service.name} {count ? `(${count})` : "(all)"}
                                </button>
                            );
                        })}
                        {services.length === 0 && (
                            <span className="text-xs text-muted-foreground">
                                No services configured.
                            </span>
                        )}
                    </div>
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-3">
                            <label className="flex items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={activeRangeIds.length === 0}
                                    disabled={!activeRangeService}
                                    onChange={() => {
                                        if (activeRangeService)
                                            setRangeIdsFor(activeRangeService, []);
                                    }}
                                />
                                Rotate all
                            </label>
                            <label className="flex items-center gap-2 text-sm">
                                <input
                                    type="checkbox"
                                    className="h-4 w-4"
                                    checked={showSelectedOnly}
                                    onChange={(e) => setShowSelectedOnly(e.target.checked)}
                                />
                                Show selected only
                            </label>
                        </div>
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
                            <p className="px-1 py-1 text-xs text-muted-foreground">
                                No ranges configured.
                            </p>
                        )}
                        {ranges.length > 0 && visibleRanges.length === 0 && (
                            <p className="px-1 py-1 text-xs text-muted-foreground">
                                {showSelectedOnly && activeRangeIds.length === 0 ? (
                                    <>
                                        No ranges selected for {activeServiceName}. Turn off “Show
                                        selected only” to pick ranges.
                                    </>
                                ) : query ? (
                                    <>No ranges match “{rangeSearch.trim()}”.</>
                                ) : (
                                    <>No ranges selected for {activeServiceName}.</>
                                )}
                            </p>
                        )}
                        {visibleRanges.map((r) => (
                            <div
                                key={r.id}
                                className="flex items-center gap-2 rounded px-1 py-0.5 text-sm hover:bg-accent/40"
                            >
                                <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2">
                                    <input
                                        type="checkbox"
                                        className="h-4 w-4"
                                        checked={activeRangeIds.includes(r.id)}
                                        disabled={!activeRangeService}
                                        onChange={() => {
                                            if (activeRangeService)
                                                toggleRange(activeRangeService, r.id);
                                        }}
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
                        Each service rotates only through the ranges checked for it. Leave all
                        unchecked to use every enabled range. Use “Show selected only” to hide the
                        rest while reviewing.
                    </p>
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
                            Add
                        </Button>
                    </div>
                    <p className="mt-1 text-xs text-muted-foreground">
                        Country is detected from the range prefix; type in the second field to
                        override it.
                    </p>
                </Card>

                <Card title="Automation wait times (seconds)" className="md:col-span-2">
                    <p className="mb-3 text-xs text-muted-foreground">
                        Set wait/delay for each step per service. Values are in seconds (example: <code>5</code> = 5 seconds).
                        <strong> Env ON</strong> is used when browser environment/proxy mode is enabled for that service.
                        <strong> Env OFF</strong> is used when it is disabled. Leave empty to use the default.
                    </p>
                    <div className="space-y-4">
                        {SERVICE_WAIT_DEFS.filter((def) => def.service === "__engine" || services.some((svc) => svc.key === def.service) || selectedServiceKeys.includes(def.service) || services.length === 0).map((def) => {
                            const visible = def.service === "__engine" || services.length === 0 || selectedServiceKeys.length === 0 || selectedServiceKeys.includes(def.service) || services.some((svc) => svc.key === def.service);
                            if (!visible) return null;
                            return (
                                <div key={def.service} className="rounded-md border border-border p-3">
                                    <div className="mb-2 text-sm font-medium">{def.label}</div>
                                    <div className="space-y-2">
                                        <div className="grid grid-cols-[minmax(0,1fr)_90px_90px] gap-2 px-1 text-[11px] text-muted-foreground">
                                            <span>Step</span>
                                            <span>Env ON (s)</span>
                                            <span>Env OFF (s)</span>
                                        </div>
                                        {def.steps.map((step) => {
                                            const envKey = waitSettingKey(def.service, step.key, "env");
                                            const noEnvKey = waitSettingKey(def.service, step.key, "noenv");
                                            const envDefault = getWaitDefaultSec(def.service, step.key, "env");
                                            const noEnvDefault = getWaitDefaultSec(def.service, step.key, "noenv");
                                            return (
                                                <div key={step.key} className="grid grid-cols-[minmax(0,1fr)_90px_90px] items-center gap-2">
                                                    <div className="min-w-0">
                                                        <div className="truncate text-xs font-medium" title={step.label}>{step.label}</div>
                                                        <div className="text-[11px] text-muted-foreground">default: {envDefault}s / {noEnvDefault}s</div>
                                                    </div>
                                                    <input
                                                        type="number"
                                                        min={0}
                                                        step="0.5"
                                                        className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
                                                        value={draft[envKey] ?? String(envDefault ?? 0)}
                                                        onChange={(e) => set(envKey, e.target.value)}
                                                        aria-label={`${def.label} ${step.label} env on seconds`}
                                                    />
                                                    <input
                                                        type="number"
                                                        min={0}
                                                        step="0.5"
                                                        className="w-full rounded border border-border bg-background px-2 py-1 text-xs"
                                                        value={draft[noEnvKey] ?? String(noEnvDefault ?? 0)}
                                                        onChange={(e) => set(noEnvKey, e.target.value)}
                                                        aria-label={`${def.label} ${step.label} env off seconds`}
                                                    />
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </Card>

                <Card title="Browser environment" className="md:col-span-2">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <div className="sm:col-span-2 rounded-md border border-border p-3">
                            <div className="mb-2 flex items-center justify-between">
                                <span className="text-xs font-medium">
                                    Apply browser environment for services
                                </span>
                                <button
                                    type="button"
                                    className="text-xs text-primary hover:underline"
                                    onClick={toggleAllEnvServices}
                                >
                                    {envAllServices ? "Deselect all" : "Select all"}
                                </button>
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-1">
                                {services.map((service) => (
                                    <label
                                        key={service.key}
                                        className="flex items-center gap-1.5 text-xs"
                                    >
                                        <input
                                            type="checkbox"
                                            className="h-3.5 w-3.5"
                                            checked={isEnvService(service.key)}
                                            onChange={(e) =>
                                                setEnvService(service.key, e.target.checked)
                                            }
                                        />
                                        {service.name}
                                    </label>
                                ))}
                            </div>
                            <p className="mt-1 text-xs text-muted-foreground">
                                {envNoServices
                                    ? "Browser environment disabled for all services."
                                    : envAllServices
                                      ? "Browser environment enabled for all services (default)."
                                      : `Browser environment enabled for: ${envServiceKeys.join(", ") || "none"}.`}{" "}
                                This controls timezone, locale, geolocation, WebRTC guard, and proxy
                                for selected services.
                            </p>
                        </div>
                        <label className="flex items-start gap-2 text-sm">
                            <input
                                type="checkbox"
                                className="mt-0.5 h-4 w-4"
                                checked={isOn("browser_timezone_enabled")}
                                onChange={(e) =>
                                    setOn("browser_timezone_enabled", e.target.checked)
                                }
                            />
                            <span>
                                <span className="font-medium">Timezone override</span>
                                <span className="block text-xs text-muted-foreground">
                                    Use the number country&apos;s default IANA timezone.
                                </span>
                            </span>
                        </label>
                        <label className="flex items-start gap-2 text-sm">
                            <input
                                type="checkbox"
                                className="mt-0.5 h-4 w-4"
                                checked={isOn("browser_locale_enabled")}
                                onChange={(e) => setOn("browser_locale_enabled", e.target.checked)}
                            />
                            <span>
                                <span className="font-medium">Locale override</span>
                                <span className="block text-xs text-muted-foreground">
                                    Match browser language and Accept-Language to the country.
                                </span>
                            </span>
                        </label>
                        <label className="flex items-start gap-2 text-sm">
                            <input
                                type="checkbox"
                                className="mt-0.5 h-4 w-4"
                                checked={isOn("browser_geolocation_enabled")}
                                onChange={(e) =>
                                    setOn("browser_geolocation_enabled", e.target.checked)
                                }
                            />
                            <span>
                                <span className="font-medium">Geolocation override</span>
                                <span className="block text-xs text-muted-foreground">
                                    Report a country-level default location to the pages.
                                </span>
                            </span>
                        </label>
                        <label className="flex items-start gap-2 text-sm">
                            <input
                                type="checkbox"
                                className="mt-0.5 h-4 w-4"
                                checked={isOn("browser_webrtc_guard_enabled")}
                                onChange={(e) =>
                                    setOn("browser_webrtc_guard_enabled", e.target.checked)
                                }
                            />
                            <span>
                                <span className="font-medium">WebRTC leak guard</span>
                                <span className="block text-xs text-muted-foreground">
                                    Block non-proxied UDP addresses from being exposed.
                                </span>
                            </span>
                        </label>
                        <label className="flex items-start gap-2 text-sm sm:col-span-2">
                            <input
                                type="checkbox"
                                className="mt-0.5 h-4 w-4"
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
                        <p className="mt-1 text-xs text-muted-foreground">
                            For Evomi sticky sessions use{" "}
                            <code>
                                http://core-residential.evomi.com:1000:user:pass_session-
                                {"{session}"}_lifetime-5
                            </code>
                            . <code>{"{session}"}</code> becomes a new 10-character ID each round.
                            Use <code>{"{countryCode}"}</code> for dynamic country or omit country
                            and the app appends <code>_country-XX</code> from the number.
                            Electron/Chromium cannot authenticate SOCKS5 proxies, so use an
                            HTTP/HTTPS port. Other placeholders: <code>{"{country}"}</code>,{" "}
                            <code>{"{dialCode}"}</code>, <code>{"{timezone}"}</code>.
                        </p>
                    </Field>
                    <p className="mt-2 text-xs text-muted-foreground">
                        All overrides apply to Service, Temp Mail, and Free Browser together, and
                        are reapplied after every browser reset. A timezone/locale/geolocation
                        override does not change the request IP; only a working proxy does that.
                    </p>
                </Card>

                <Card title="Smoke tests" className="md:col-span-2">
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
                        <span className="text-xs text-muted-foreground">
                            Save settings first. Test proxy opens an IP-check page in Free Browser
                            and reports configured rules.
                        </span>
                    </div>
                </Card>
            </div>
        </div>
    );
}
