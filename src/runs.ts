import type { DatabaseSync } from 'node:sqlite';
import { israelDay, transaction } from './db.ts';
import type { Login } from './logins.ts';

const DAY_MS = 86_400_000;
const FIRST_SYNC_DAYS = 180;
const OVERLAP_DAYS = 30;
const STALE_RUN_MS = 15 * 60_000;
/** Repeated bad logins can lock a bank account, so the daily job stops itself. */
export const MAX_FAILURES = 2;

const history = (db: DatabaseSync, id: number) => db.prepare(
  'SELECT status, started_at, error FROM sync_runs WHERE login_id = ? ORDER BY id DESC').all(id);

export interface Run { status: 'running' | 'ok' | 'failed'; startedAt: string; error: string | null }
export function latestRun(db: DatabaseSync, id: number): Run | null {
  const [run] = history(db, id);
  return run ? { status: run.status, startedAt: run.started_at, error: run.error } as Run : null;
}

/** A run that never finished may also have been a rejected login: count it. */
export function failuresInARow(db: DatabaseSync, id: number): number {
  const runs = history(db, id);
  const lastOk = runs.findIndex(run => run.status === 'ok');
  return lastOk === -1 ? runs.length : lastOk;
}

export type Start = { runId: number; from: Date } | { skip: string; blocked: boolean };

/** Decides whether to log in now and, if so, records the run. */
export function startRun(
  db: DatabaseSync, { id, name }: Pick<Login, 'id' | 'name'>, force: boolean, now = new Date(),
): Start {
  return transaction(db, (): Start => {
    const runs = history(db, id);
    const latest = runs[0];
    if (latest?.status === 'running' &&
        now.getTime() - Date.parse(String(latest.started_at)) < STALE_RUN_MS) {
      return { skip: 'another sync is already running', blocked: false };
    }
    const lastOk = runs.find(run => run.status === 'ok');
    const lastOkAt = lastOk && new Date(String(lastOk.started_at));
    const failures = failuresInARow(db, id);
    if (!force && failures >= MAX_FAILURES) {
      return { skip: `stopped after ${failures} failed syncs; check the login on the bank's website, then run: npm run sync -- ${/^[\w-]+$/.test(name) ? name : JSON.stringify(name)} --force`, blocked: true };
    }
    if (!force && lastOkAt && israelDay(lastOkAt) === israelDay(now)) {
      return { skip: 'already synced today', blocked: false };
    }
    // Cal and Max send a category with each purchase. Those saved before the app kept it are fetched once more.
    const backfill = db.prepare(`SELECT 1 FROM transactions t JOIN accounts a ON a.id = t.account_id JOIN logins l ON l.id = a.login_id
      WHERE l.id = ? AND l.company IN ('cal', 'max') GROUP BY l.id HAVING count(t.bank_category) = 0`).get(id) !== undefined;
    const from = lastOkAt && !backfill
      ? new Date(lastOkAt.getTime() - OVERLAP_DAYS * DAY_MS)
      : new Date(now.getTime() - FIRST_SYNC_DAYS * DAY_MS);
    const { lastInsertRowid } = db.prepare(
      "INSERT INTO sync_runs (login_id, started_at, status) VALUES (?, ?, 'running')")
      .run(id, now.toISOString());
    return { runId: Number(lastInsertRowid), from };
  });
}

export function finishRun(db: DatabaseSync, runId: number, error?: string): void {
  db.prepare('UPDATE sync_runs SET finished_at = ?, status = ?, error = ? WHERE id = ?')
    .run(new Date().toISOString(), error === undefined ? 'ok' : 'failed', error ?? null, runId);
}
