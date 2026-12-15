import { app } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { getSharedAppDataPath } from './appDataPath';

const dataDir = getSharedAppDataPath();
const databasePath = path.join(dataDir, 'app.db');
fs.mkdirSync(dataDir, { recursive: true });

// Keep existing installations' configured services, ranges and history on first launch.
if (!fs.existsSync(databasePath)) {
  const candidates = [
    path.join(app.getAppPath(), 'prisma', 'data', 'app.db'),
    path.resolve(process.cwd(), 'prisma', 'data', 'app.db'),
  ];
  const existingDatabase = candidates.find((candidate) => fs.existsSync(candidate));
  if (existingDatabase && path.resolve(existingDatabase) !== path.resolve(databasePath)) {
    try { fs.copyFileSync(existingDatabase, databasePath, fs.constants.COPYFILE_EXCL); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  }
}

// Prisma expects a SQLite `file:` URL. Keep the absolute Windows path in
// Prisma's native form (`file:C:/...`) instead of a WHATWG file URL, which
// percent-encodes spaces in Windows profile names and can make SQLite fail to
// open the database on some packaged Windows builds.
const databaseUrl = process.platform === 'win32'
  ? `file:${databasePath.replace(/\\/g, '/')}`
  : `file:${databasePath}`;

export const prisma = new PrismaClient({ datasourceUrl: databaseUrl });
