import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Paths { db: string; vault: string; backups: string; key: string }

/** The key is kept in its own folder, so a copy of the data folder alone cannot open the bank logins. */
export function pathsIn(data: string, key: string): Paths {
  return { db: join(data, 'budget.db'), vault: join(data, 'private.json'), backups: join(data, 'backups'), key: join(key, 'vault.key') };
}

const folder = (setting: string | undefined, name: string) =>
  setting ? resolve(setting) : fileURLToPath(new URL(`../${name}`, import.meta.url));

export const PATHS = pathsIn(
  folder(process.env.BUDGET_DATA_DIR, 'data'), folder(process.env.BUDGET_KEY_DIR, 'key'));
