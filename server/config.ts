import { prisma } from './db';

export const DEFAULT_GROUP_ID = 'default';

/** Keys that apply to the whole machine, regardless of sync group. */
const GLOBAL_ONLY_KEYS = new Set([
  'system_notifications_enabled',
  'browser_proxy_enabled',
  'browser_proxy_rules',
  'browser_timezone_enabled',
  'browser_locale_enabled',
  'browser_geolocation_enabled',
  'browser_webrtc_guard_enabled',
]);
const GLOBAL_ONLY_PREFIXES = ['vpn_'];

export const isGroupOverridableKey = (key: string) =>
  !GLOBAL_ONLY_KEYS.has(key) && !GLOBAL_ONLY_PREFIXES.some((prefix) => key.startsWith(prefix));

export async function getConfig() {
  const rows = await prisma.setting.findMany();
  return Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, string>;
}

export async function setConfig(key: string, value: string) {
  return prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } });
}

export async function setConfigMany(values: Record<string, string>) {
  const writes = Object.entries(values).map(([key, value]) =>
    prisma.setting.upsert({ where: { key }, create: { key, value }, update: { value } }),
  );
  return prisma.$transaction(writes);
}

// Runtime databases created before group sync was introduced do not have the
// GroupSetting table yet; the app does not run migrations automatically.
let ensureTable: Promise<void> | undefined;
function ensureGroupSettingTable() {
  if (!ensureTable) {
    ensureTable = prisma.$executeRawUnsafe(
      'CREATE TABLE IF NOT EXISTS "GroupSetting" ("groupId" TEXT NOT NULL, "key" TEXT NOT NULL, "value" TEXT NOT NULL, CONSTRAINT "GroupSetting_pkey" PRIMARY KEY ("groupId", "key"))',
    ).then(() => undefined).catch((error) => { ensureTable = undefined; throw error; });
  }
  return ensureTable;
}

export async function getGroupOverrides(groupId: string) {
  if (groupId === DEFAULT_GROUP_ID) return {} as Record<string, string>;
  await ensureGroupSettingTable();
  const rows = await prisma.groupSetting.findMany({ where: { groupId } });
  return Object.fromEntries(rows.map((r) => [r.key, r.value])) as Record<string, string>;
}

/** Global base config with the group's run-selection overrides layered on top. */
export async function getEffectiveConfig(groupId: string = DEFAULT_GROUP_ID) {
  const [base, overrides] = await Promise.all([getConfig(), getGroupOverrides(groupId)]);
  return { ...base, ...overrides };
}

export async function setGroupSettingsMany(groupId: string, values: Record<string, string>) {
  if (groupId === DEFAULT_GROUP_ID) return setConfigMany(values);
  await ensureGroupSettingTable();
  const writes = Object.entries(values)
    .filter(([key]) => isGroupOverridableKey(key))
    .map(([key, value]) =>
      prisma.groupSetting.upsert({
        where: { groupId_key: { groupId, key } },
        create: { groupId, key, value },
        update: { value },
      }),
    );
  return writes.length ? prisma.$transaction(writes) : [];
}

export async function setEffectiveConfig(groupId: string, key: string, value: string) {
  if (groupId === DEFAULT_GROUP_ID || !isGroupOverridableKey(key)) return setConfig(key, value);
  return setGroupSettingsMany(groupId, { [key]: value });
}

export async function setEffectiveConfigMany(groupId: string, values: Record<string, string>) {
  if (groupId === DEFAULT_GROUP_ID) return setConfigMany(values);
  const globalValues = Object.fromEntries(Object.entries(values).filter(([key]) => !isGroupOverridableKey(key)));
  // Avoid overwriting shared machine-wide settings when saving a group's run selection.
  const base = Object.keys(globalValues).length ? await getConfig() : {};
  const changedGlobal = Object.fromEntries(Object.entries(globalValues).filter(([key, value]) => base[key] !== value));
  const overrides = Object.fromEntries(Object.entries(values).filter(([key]) => isGroupOverridableKey(key)));
  await Promise.all([
    Object.keys(changedGlobal).length ? setConfigMany(changedGlobal) : Promise.resolve(),
    setGroupSettingsMany(groupId, overrides),
  ]);
}
