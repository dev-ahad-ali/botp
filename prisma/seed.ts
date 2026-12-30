import { readFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

// Keep the prototype range list in one place: the implementation spec.
const spec = readFileSync(path.resolve('setps.md'), 'utf8');
const seedArray = (name: string) => {
  const block = spec.match(new RegExp(`const ${name} = \\[([\\s\\S]*?)\\];`))?.[1];
  if (!block) throw new Error(`Missing ${name} in setps.md`);
  return [...block.matchAll(/'([^']+)'/g)].map((m) => m[1]);
};

async function main() {
  // Remove deprecated services.
  await prisma.service.deleteMany({ where: { key: 'topgolf' } });
  const settings = [
    { key: 'number_api_url', value: 'https://api.2oo9.cloud/MXS47FLFX0U/tness/@public/api/getnum' },
    { key: 'number_api_header', value: '' },
    { key: 'selected_range_id', value: '' },
    { key: 'selected_tempmail_id', value: '' },
    { key: 'selected_service', value: 'twilio' },
    { key: 'selected_services', value: 'twilio' },
    { key: 'browser_timezone_enabled', value: '0' },
    { key: 'browser_locale_enabled', value: '0' },
    { key: 'browser_geolocation_enabled', value: '0' },
    { key: 'browser_webrtc_guard_enabled', value: '0' },
    { key: 'browser_proxy_enabled', value: '0' },
    { key: 'browser_proxy_rules', value: '' },
  ];
  await Promise.all(settings.map((data) => prisma.setting.upsert({ where: { key: data.key }, create: data, update: data })));

  await Promise.all([
    prisma.service.upsert({
      where: { key: 'twilio' },
      create: { key: 'twilio', name: 'Twilio', enabled: true },
      update: { name: 'Twilio', enabled: true },
    }),
    prisma.service.upsert({
      where: { key: 'openai' },
      create: { key: 'openai', name: 'OpenAI', enabled: true },
      update: { name: 'OpenAI', enabled: true },
    }),
    prisma.service.upsert({
      where: { key: 'bumrungrad' },
      create: { key: 'bumrungrad', name: 'Bumrungrad', enabled: true },
      update: { name: 'Bumrungrad', enabled: true },
    }),
    prisma.service.upsert({
      where: { key: 'facebook' },
      create: { key: 'facebook', name: 'Facebook', enabled: true },
      update: { name: 'Facebook', enabled: true },
    }),
    prisma.service.upsert({
      where: { key: 'instagram' },
      create: { key: 'instagram', name: 'Instagram', enabled: true },
      update: { name: 'Instagram', enabled: true },
    }),
    prisma.service.upsert({
      where: { key: 'agoda' },
      create: { key: 'agoda', name: 'Agoda', enabled: true },
      update: { name: 'Agoda', enabled: true },
    }),
    prisma.service.upsert({
      where: { key: 'stripe' },
      create: { key: 'stripe', name: 'Stripe', enabled: true },
      update: { name: 'Stripe', enabled: true },
    }),
    prisma.service.upsert({
      where: { key: 'autodesk' },
      create: { key: 'autodesk', name: 'Autodesk', enabled: true },
      update: { name: 'Autodesk', enabled: true },
    }),
  ]);

  const sites = [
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

  // Keep built-in temp-mail sites; user-added rows are untouched.
  await prisma.tempMailProvider.deleteMany({
    where: { isBuiltin: true, domain: { notIn: sites.map((s) => s.domain) } },
  });
  await prisma.tempMailProvider.updateMany({ where: { url: '' }, data: { enabled: false } });
  for (const site of sites) {
    await prisma.tempMailProvider.upsert({
      where: { domain: site.domain },
      create: site,
      update: site,
    });
  }

  // A previously selected built-in may have been removed above.
  const selected = await prisma.setting.findUnique({ where: { key: 'selected_tempmail_id' } });
  if (selected?.value) {
    const exists = await prisma.tempMailProvider.findUnique({ where: { id: Number(selected.value) } });
    if (!exists) {
      await prisma.setting.update({ where: { key: 'selected_tempmail_id' }, data: { value: '' } });
    }
  }

  const ranges = seedArray('RANGE_SEED');
  await Promise.all(ranges.map((display, i) => {
    const data = { display, prefix: display.replace(/X+$/, ''), sortOrder: i };
    return prisma.range.upsert({ where: { display }, create: data, update: data });
  }));

  console.log(`Seeded 1 mail site and ${ranges.length} ranges`);
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
