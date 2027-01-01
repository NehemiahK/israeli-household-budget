import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { israelDay, openDb, readDb } from '../db.ts';
import type { Paths } from '../paths.ts';
import { loadReport } from '../report.ts';

const KEEP = 30;
const DAILY = /^budget-\d{4}-\d{2}-\d{2}\.db$/;
const SHOWN = /^(budget|before-(restore|removal))-[\dTZ-]+\.db$/;
const TABLES = new Set(['accounts', 'sync_runs', 'transactions', 'balances', 'logins', 'shop_categories']);

export interface Backup { name: string; at: Date; bytes: number }
type Files = Pick<Paths, 'db' | 'backups'>;

/** Newest first. */
export function listBackups({ backups }: Files): Backup[] {
  if (!existsSync(backups)) return [];
  return readdirSync(backups).filter(name => SHOWN.test(name)).map(name => {
    const { mtime, size } = statSync(join(backups, name));
    return { name, at: mtime, bytes: size };
  }).sort((a, b) => b.at.getTime() - a.at.getTime());
}

function isSound(db: DatabaseSync): boolean {
  return db.prepare('PRAGMA integrity_check').get()!.integrity_check === 'ok';
}

/** Saves a checked copy under this name. Bank logins are in another file, so they are not in it. */
function copyTo({ db, backups }: Files, name: string): void {
  mkdirSync(backups, { recursive: true, mode: 0o700 });
  const temporary = join(backups, `.${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, '', { flag: 'wx', mode: 0o600 });
    const source = readDb(db);
    try { source.prepare('VACUUM INTO ?').run(temporary); } finally { source.close(); }
    const copy = new DatabaseSync(temporary, { readOnly: true });
    try { if (!isSound(copy)) throw new Error('The backup copy is damaged'); } finally { copy.close(); }
    renameSync(temporary, join(backups, name));
  } finally {
    rmSync(temporary, { force: true });
  }
}

/** One copy per day; a later one the same day replaces it. Keeps the last 30 days it ran. */
export function dailyBackup(files: Files, now = new Date()): void {
  copyTo(files, `budget-${israelDay(now)}.db`);
  readdirSync(files.backups).filter(name => DAILY.test(name)).sort().reverse().slice(KEEP)
    .forEach(name => rmSync(join(files.backups, name)));
}

const stamp = (now: Date) => now.toISOString().replace(/[:.]/g, '-');
export const backupBefore = (files: Files, what: 'restore' | 'removal', now = new Date()) =>
  copyTo(files, `before-${what}-${stamp(now)}.db`);

export function readBackup(files: Files, name: string): Buffer | null {
  const known = listBackups(files).some(backup => backup.name === name);
  return known ? readFileSync(join(files.backups, name)) : null;
}

/**
 * Checks a database file and puts it in place of the current one, which is saved first.
 * `beforeSwap` runs once the file is known to be good.
 */
export function restore(files: Files, content: Buffer, beforeSwap: () => void, now = new Date()): void {
  const folder = dirname(files.db);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temporary = join(folder, `.restore-${randomUUID()}.db`);
  try {
    writeFileSync(temporary, content, { flag: 'wx', mode: 0o600 });
    checkIsBudget(temporary);
    if (existsSync(files.db)) backupBefore(files, 'restore', now);
    beforeSwap();
    renameSync(temporary, files.db);
  } finally {
    for (const name of readdirSync(folder)) {
      if (name.startsWith(basename(temporary))) rmSync(join(folder, name), { force: true });
    }
  }
}

function checkIsBudget(path: string): void {
  try {
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      const parts = db.prepare("SELECT type, name FROM sqlite_schema WHERE name NOT LIKE 'sqlite_%'").all();
      // Only plain tables and indexes: a view or trigger could change what the app does.
      const known = parts.every(part => part.type === 'index' || (part.type === 'table' && TABLES.has(String(part.name))));
      if (!known || !['accounts', 'transactions'].every(name => parts.some(part => part.name === name)) || !isSound(db)) throw new Error('not a budget');
    } finally {
      db.close();
    }
    const current = openDb(path);
    try {
      loadReport(current);
      if (current.prepare('PRAGMA foreign_key_check').all().length > 0) throw new Error('rows without an account');
    } finally {
      current.close();
    }
  } catch (cause) {
    throw new Error('That file is not a working budget backup. Nothing was changed.', { cause });
  }
}
