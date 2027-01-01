import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { LOGIN_COLUMNS } from './logins.ts';
import { PATHS } from './paths.ts';
import { accountsTable, isOld, migrate, readAsCurrent, SHOP_COLUMNS, syncRunsTable } from './migrate.ts';

/** The parts of a scraped transaction the app stores. */
export interface Txn {
  identifier?: string | number;
  date: string;
  processedDate: string;
  originalAmount: number;
  originalCurrency: string;
  chargedAmount: number;
  chargedCurrency?: string;
  description: string;
  memo?: string;
  status: string;
  installments?: { number: number; total: number };
  /** The card company's own name for the kind of shop. Leumi sends none. */
  category?: string;
}

export interface Account {
  accountNumber: string;
  /** Currency of `balance`. */
  currency: string;
  balance?: number;
  txns: Txn[];
}

export interface SaveResult {
  accounts: number;
  fetched: number;
  added: number;
  /** Saved rows inside the fetched window that the bank no longer returned. */
  missing: number;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS logins ${LOGIN_COLUMNS};
${accountsTable('accounts')};
${syncRunsTable('sync_runs')};
-- Amounts are integers in 1/100 of the currency unit, so sums are exact.
CREATE TABLE IF NOT EXISTS transactions (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts (id),
  fingerprint TEXT NOT NULL,
  occurrence INTEGER NOT NULL,
  bank_identifier TEXT,
  day TEXT NOT NULL,
  processed_day TEXT NOT NULL,
  amount INTEGER NOT NULL,
  currency TEXT NOT NULL,
  original_amount INTEGER NOT NULL,
  original_currency TEXT NOT NULL,
  description TEXT NOT NULL,
  memo TEXT,
  status TEXT NOT NULL,
  first_seen_run INTEGER NOT NULL REFERENCES sync_runs (id),
  last_seen_run INTEGER NOT NULL REFERENCES sync_runs (id),
  bank_category TEXT, -- as the company sent it; empty if it sent none, null if saved before it was kept
  category TEXT, -- chosen by a person for this transaction alone
  UNIQUE (account_id, fingerprint, occurrence)
);
CREATE INDEX IF NOT EXISTS transactions_day ON transactions (day);
CREATE TABLE IF NOT EXISTS shop_categories ${SHOP_COLUMNS};
CREATE TABLE IF NOT EXISTS balances (
  account_id INTEGER NOT NULL REFERENCES accounts (id), day TEXT NOT NULL,
  amount INTEGER NOT NULL, currency TEXT NOT NULL, PRIMARY KEY (account_id, day)
);`;

/** Closes the file if preparing it fails; Windows would otherwise keep it locked. */
function orClose(db: DatabaseSync, prepare: () => void): DatabaseSync {
  try {
    prepare();
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export function openDb(path = PATHS.db): DatabaseSync {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path);
  if (path !== ':memory:') chmodSync(path, 0o600);
  return orClose(db, () => {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    migrate(db, path);
    db.exec(SCHEMA);
  });
}

/** Opens a database without changing it, even one from an older version, such as a backup. */
export function readDb(path = PATHS.db): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true });
  return orClose(db, () => {
    db.exec('PRAGMA busy_timeout = 5000');
    readAsCurrent(db);
  });
}

/** Opens an existing database to change categories. It never updates an old one, which is for the sync to do. */
export function editDb(path = PATHS.db): DatabaseSync {
  const db = new DatabaseSync(path);
  return orClose(db, () => {
    db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    if (isOld(db)) throw new OldDatabase('Categories can be changed after the next sync has updated the database.');
  });
}
export class OldDatabase extends Error {}

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const DAY = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Jerusalem', year: 'numeric', month: '2-digit', day: '2-digit',
});

/** The calendar day in Israel; the UTC date is often the day before. */
export function israelDay(date: string | Date): string {
  return DAY.format(new Date(date));
}

export function toMinor(amount: number): number {
  const minor = Math.round(amount * 100);
  if (!Number.isSafeInteger(minor)) throw new Error('Unusable amount');
  return minor;
}

/**
 * Identifies a transaction by its content, because the bank's own reference
 * is not guaranteed unique. Identical rows are told apart by `occurrence`.
 */
function fingerprint(t: Txn): string {
  const parts = [
    israelDay(t.date), toMinor(t.chargedAmount), t.chargedCurrency ?? t.originalCurrency,
    String(t.identifier ?? ''), t.description.trim(),
    // Payments of one plan can match in everything else.
    ...(t.installments ? [t.installments.number] : []),
  ];
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

/** Saves one login's fetched accounts, all or nothing. */
export function saveAccounts(
  db: DatabaseSync, loginId: number, runId: number, from: Date, accounts: readonly Account[],
): SaveResult {
  const upsertAccount = db.prepare(
    `INSERT INTO accounts (login_id, number) VALUES (?, ?)
     ON CONFLICT (login_id, number) DO UPDATE SET number = excluded.number RETURNING id`);
  const upsertTxn = db.prepare(
    `INSERT INTO transactions (account_id, fingerprint, occurrence, bank_identifier, day,
       processed_day, amount, currency, original_amount, original_currency, description, memo,
       status, first_seen_run, last_seen_run, bank_category)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, fingerprint, occurrence) DO UPDATE SET
       processed_day = excluded.processed_day, memo = excluded.memo, status = excluded.status,
       last_seen_run = excluded.last_seen_run,
       bank_category = coalesce(nullif(excluded.bank_category, ''), bank_category, '')`);
  const upsertBalance = db.prepare(
    `INSERT INTO balances (account_id, day, amount, currency) VALUES (?, ?, ?, ?)
     ON CONFLICT (account_id, day) DO UPDATE SET
       amount = excluded.amount, currency = excluded.currency`);
  const countAdded = db.prepare(
    'SELECT count(*) AS n FROM transactions WHERE account_id = ? AND first_seen_run = ?');
  // Strictly after the first day: the window may start partway through it.
  const countMissing = db.prepare(
    'SELECT count(*) AS n FROM transactions WHERE account_id = ? AND day > ? AND last_seen_run <> ?');

  return transaction(db, () => {
    const result: SaveResult = { accounts: accounts.length, fetched: 0, added: 0, missing: 0 };
    for (const account of accounts) {
      const id = Number(upsertAccount.get(loginId, account.accountNumber)!.id);
      const seen = new Map<string, number>();
      for (const t of account.txns) {
        const print = fingerprint(t);
        const occurrence = (seen.get(print) ?? 0) + 1;
        seen.set(print, occurrence);
        upsertTxn.run(
          id, print, occurrence, t.identifier === undefined ? null : String(t.identifier),
          israelDay(t.date), israelDay(t.processedDate || t.date), toMinor(t.chargedAmount),
          t.chargedCurrency ?? t.originalCurrency, toMinor(t.originalAmount), t.originalCurrency,
          t.description.trim(), t.memo ?? null, t.status, runId, runId,
          t.category?.trim() ?? '');
      }
      if (account.balance !== undefined) {
        upsertBalance.run(id, israelDay(new Date()), toMinor(account.balance), account.currency);
      }
      result.fetched += account.txns.length;
      result.added += Number(countAdded.get(id, runId)!.n);
      result.missing += Number(countMissing.get(id, israelDay(from), runId)!.n);
    }
    return result;
  });
}
