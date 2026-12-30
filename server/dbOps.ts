import { countryFromPrefix } from '../src/lib/countries';
import { prisma } from './db';

const stripX = (display: string) => display.replace(/X+$/, '');

const parseIds = (value?: string) =>
  (value ?? '')
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((id) => Number.isFinite(id) && id > 0);

const BUILTIN_TEMPMAIL_SITES = [
  {
    name: 'Temp Mail',
    domain: 'temp-mail.org',
    url: 'https://temp-mail.org/en/',
    adapterKey: 'generic',
    enabled: true,
    isBuiltin: true,
    sortOrder: 0,
  },
  {
    name: 'Temp Mail IO',
    domain: 'temp-mail.io',
    url: 'https://temp-mail.io/en',
    adapterKey: 'generic',
    enabled: true,
    isBuiltin: true,
    sortOrder: 1,
  },
];

async function ensureBuiltinTempMailProviders() {
  for (const site of BUILTIN_TEMPMAIL_SITES) {
    await prisma.tempMailProvider.upsert({
      where: { domain: site.domain },
      create: site,
      update: { name: site.name, url: site.url, adapterKey: site.adapterKey, isBuiltin: true, sortOrder: site.sortOrder },
    });
  }
}

export const listProviders = async () => {
  await ensureBuiltinTempMailProviders();
  return prisma.tempMailProvider.findMany({ orderBy: [{ enabled: 'desc' }, { sortOrder: 'asc' }] });
};

export const getProvider = (id: number) => prisma.tempMailProvider.findUnique({ where: { id } });

const domainFromUrl = (url?: string) => {
  try { return new URL(url ?? '').hostname.replace(/^www\./, ''); } catch { return ''; }
};

export const addProvider = (p: { url: string; name?: string; domain?: string; adapterKey?: string }) => {
  const domain = p.domain || domainFromUrl(p.url);
  if (!domain) throw new Error('Enter a valid temp-mail URL');
  return prisma.tempMailProvider.create({
    data: {
      name: p.name || domain.split('.')[0],
      domain,
      url: p.url,
      adapterKey: p.adapterKey ?? 'generic',
      isBuiltin: false,
    },
  });
};

export const setProviderEnabled = (id: number, enabled: boolean) =>
  prisma.tempMailProvider.update({ where: { id }, data: { enabled } });

export const listRanges = async () => {
  const ranges = await prisma.range.findMany({ orderBy: [{ enabled: 'desc' }, { sortOrder: 'asc' }] });
  return ranges.map((range) => ({
    ...range,
    // Older ranges have no stored country; derive it from the calling-code prefix.
    country: range.country || countryFromPrefix(range.prefix),
  }));
};

export const addRange = async (r: { display: string; country?: string }) => {
  const display = r.display.trim().toUpperCase();
  if (!/^\d+X+$/i.test(display)) throw new Error('Enter a range like 99277XXX');
  const prefix = stripX(display);
  const country = r.country?.trim() || countryFromPrefix(prefix);

  // Displays are unique, so re-adding a previously removed/disabled range should restore it
  // instead of failing with a database constraint error.
  const existing = await prisma.range.findUnique({ where: { display } });
  if (existing) {
    return prisma.range.update({
      where: { id: existing.id },
      data: {
        enabled: true,
        prefix,
        country: r.country?.trim() || existing.country || country,
      },
    });
  }

  const max = await prisma.range.aggregate({ _max: { sortOrder: true } });
  return prisma.range.create({
    data: { display, prefix, country, enabled: true, sortOrder: (max._max.sortOrder ?? -1) + 1 },
  });
};

export const setRangeEnabled = (id: number, enabled: boolean) =>
  prisma.range.update({ where: { id }, data: { enabled } });

export const deleteRange = async (id: number) => {
  await prisma.$transaction(async (tx) => {
    await tx.range.deleteMany({ where: { id } });

    // Keep saved selections valid so the engine never rotates over a deleted id.
    const settings = await tx.setting.findMany({
      where: {
        OR: [
          { key: { in: ['selected_range_ids', 'selected_range_id'] } },
          { key: { startsWith: 'service_ranges_' } },
        ],
      },
    });
    for (const setting of settings) {
      if (setting.key === 'selected_range_ids' || setting.key.startsWith('service_ranges_')) {
        const remaining = parseIds(setting.value).filter((selected) => selected !== id);
        await tx.setting.update({ where: { key: setting.key }, data: { value: remaining.join(',') } });
      } else if (Number(setting.value) === id) {
        await tx.setting.update({ where: { key: setting.key }, data: { value: '' } });
      }
    }
  });
};

import { SERVICES } from './automation/registry';

let serviceSyncInFlight: Promise<void> | null = null;

const syncServices = () => {
  if (!serviceSyncInFlight) {
    serviceSyncInFlight = (async () => {
      for (const svc of Object.values(SERVICES)) {
        await prisma.service.upsert({
          where: { key: svc.key },
          create: { key: svc.key, name: svc.name, enabled: true },
          update: { name: svc.name },
        });
      }
    })().finally(() => {
      serviceSyncInFlight = null;
    });
  }
  return serviceSyncInFlight;
};

export const listServices = async () => {
  // Ensure newly added registry services exist in existing DBs (no manual seed required).
  await syncServices();

  const services = await prisma.service.findMany({ where: { enabled: true }, orderBy: { id: 'asc' } });
  return services.filter((service) => service.key in SERVICES);
};

export const listRuns = (limit = 20) =>
  prisma.run.findMany({
    take: limit,
    orderBy: { id: 'desc' },
    include: { logs: { orderBy: { id: 'asc' }, take: 5 } },
  });
