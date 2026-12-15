import { app } from 'electron';
import path from 'node:path';

/** Stable location shared by every copy/instance of this app for the current OS user. */
export function getSharedAppDataPath(...parts: string[]) {
  return path.join(app.getPath('appData'), 'twilio-automation', ...parts);
}
