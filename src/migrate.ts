import { rmSync, writeFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { addLogin, LOGIN_COLUMNS, type Company } from './logins.ts';

/** The fixed names used before logins were stored, in the order of their colours. */
const FIXED = ['leumi', 'max', 'max-spouse', 'cal', 'cal-spouse'];

const has = (db: DatabaseSync, table: string, column: string) =>
  db.prepare(`PRAGMA main.table_info(${table})`).all().some(row => row.name === column);
/** Databases from before logins name a bank on each account and sync. */
const lacksLogins = (db: DatabaseSync) => has(db, 'accounts', 'bank');
/** Databases from before balances had a currency held only Leumi, in shekels. */
const lacksCurrency = (db: DatabaseSync) => has(db, 'balances', 'amount') && !has(db, 'balances', 'currency');
/** Databases from before transactions had categories. */
const lacksCategories = (db: DatabaseSync) => has(db, 'transactions', 'id') && !has(db, 'transactions', 'bank_category');
export const isOld = (db: DatabaseSync) => lacksLogins(db) || lacksCurrency(db) || lacksCategories(db);
const count = (db: DatabaseSync, table: string) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()!.n);

function addFixedLogins(db: DatabaseSync): void {
  const banks = db.prepare('SELECT bank FROM main.accounts UNION SELECT bank FROM main.sync_runs')
    .all().map(row => String(row.bank));
  const place = (bank: string) => (FIXED.indexOf(bank) + 1) || FIXED.length + 1;
  for (const name of banks.sort((a, b) => place(a) - place(b))) {
    addLogin(db, {
      company: name.split('-')[0] as Company, name, envPrefix: name.toUpperCase().replaceAll('-', '_'),
      colour: FIXED.includes(name) ? place(name) : undefined,
    });
  }
}

/** Points accounts and syncs at a login. Ids stay the same, so everything that refers to them does too. */
function storeLogins(db: DatabaseSync): void {
  db.exec(`CREATE TABLE logins ${LOGIN_COLUMNS};
    CREATE TABLE IF NOT EXISTS sync_runs (id INTEGER PRIMARY KEY, bank TEXT NOT NULL,
      started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, error TEXT);`);
  addFixedLogins(db);
  const before = [count(db, 'accounts'), count(db, 'sync_runs')];
  db.exec(`${accountsTable('new_accounts')}; ${syncRunsTable('new_sync_runs')};
    INSERT INTO new_accounts (id, login_id, number)
      SELECT a.id, l.id, a.number FROM accounts a JOIN logins l ON l.name = a.bank;
    INSERT INTO new_sync_runs (id, login_id, started_at, finished_at, status, error)
      SELECT r.id, l.id, r.started_at, r.finished_at, r.status, r.error
      FROM sync_runs r JOIN logins l ON l.name = r.bank;
    DROP TABLE accounts; ALTER TABLE new_accounts RENAME TO accounts;
    DROP TABLE sync_runs; ALTER TABLE new_sync_runs RENAME TO sync_runs;`);
  if (String(before) !== String([count(db, 'accounts'), count(db, 'sync_runs')])) {
    throw new Error('Some accounts or syncs would have been lost');
  }
}

/** What a person chose for every transaction from one shop. */
export const SHOP_COLUMNS = '(shop TEXT PRIMARY KEY, category TEXT NOT NULL)';
export const accountsTable = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY, login_id INTEGER NOT NULL REFERENCES logins (id), number TEXT NOT NULL,
  UNIQUE (login_id, number)
)`;
export const syncRunsTable = (name: string) => `CREATE TABLE IF NOT EXISTS ${name} (
  id INTEGER PRIMARY KEY, login_id INTEGER NOT NULL REFERENCES logins (id), started_at TEXT NOT NULL,
  finished_at TEXT, status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')), error TEXT
)`;

/** A checked copy next to the database, readable only by its owner. */
function backUp(path: string, copy: string): void {
  writeFileSync(copy, '', { flag: 'wx', mode: 0o600 });
  // Its own connection, because SQLite cannot copy from inside a transaction.
  const source = new DatabaseSync(path, { readOnly: true });
  try {
    source.exec('PRAGMA busy_timeout = 5000');
    source.prepare('VACUUM INTO ?').run(copy);
  } finally {
    source.close();
  }
  const saved = new DatabaseSync(copy, { readOnly: true });
  try {
    if (saved.prepare('PRAGMA integrity_check').get()!.integrity_check !== 'ok' || !isOld(saved)) {
      throw new Error('The backup copy is damaged');
    }
  } finally {
    saved.close();
  }
}

/**
 * Brings an old database up to date, all or nothing, after a backup beside it
 * (`budget.db.before-update-<time>`). Does nothing to one that is already current.
 */
export function migrate(db: DatabaseSync, path: string): void {
  if (!isOld(db)) return;
  const copy = `${path}.before-update-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  let done = false;
  let copying = false;
  // Replacing a table that others refer to needs this off, and it cannot change in a transaction.
  db.exec('PRAGMA foreign_keys = OFF');
  try {
    // The lock comes first, so no other sync can add rows between the backup and the change.
    db.exec('BEGIN IMMEDIATE');
    try {
      if (isOld(db)) {
        if (path !== ':memory:') {
          copying = true;
          backUp(path, copy);
        }
        if (lacksLogins(db)) storeLogins(db);
        if (lacksCurrency(db)) db.exec("ALTER TABLE balances ADD COLUMN currency TEXT NOT NULL DEFAULT 'ILS'");
        if (lacksCategories(db)) db.exec('ALTER TABLE transactions ADD COLUMN bank_category TEXT; ALTER TABLE transactions ADD COLUMN category TEXT');
        if (db.prepare('PRAGMA foreign_key_check').all().length > 0) throw new Error('Some rows would have lost their account');
      }
      db.exec('COMMIT');
      done = true;
    } finally {
      // SQLite may already have undone it, such as when the disk is full.
      if (!done && db.isTransaction) db.exec('ROLLBACK');
    }
  } catch (error) {
    // Nothing changed, so the copy is not needed; a daily retry must not fill the disk.
    if (copying) rmSync(copy, { force: true });
    throw new Error(`Could not update the database, which was left as it was: ${
      error instanceof Error ? error.message : 'unknown error'}`, { cause: error });
  } finally {
    db.exec('PRAGMA foreign_keys = ON');
  }
  if (copying) console.log(`Database updated. The old version is saved as ${copy}`);
}

/**
 * Lets a read-only connection to an old database be read like a current one. The
 * tables it adds are temporary and in memory, so the file is not touched.
 */
export function readAsCurrent(db: DatabaseSync): void {
  db.exec('PRAGMA temp_store = MEMORY');
  if (lacksCategories(db)) {
    db.exec(`CREATE TEMP TABLE shop_categories ${SHOP_COLUMNS};
      CREATE TEMP VIEW transactions AS SELECT t.*, NULL AS bank_category, NULL AS category FROM main.transactions t;`);
  }
  if (!lacksLogins(db)) return;
  db.exec(`CREATE TEMP TABLE logins ${LOGIN_COLUMNS};`);
  addFixedLogins(db);
  db.exec(`CREATE TEMP VIEW accounts AS
      SELECT a.id, l.id AS login_id, a.number FROM main.accounts a JOIN temp.logins l ON l.name = a.bank;
    CREATE TEMP VIEW sync_runs AS
      SELECT r.id, l.id AS login_id, r.started_at, r.finished_at, r.status, r.error
      FROM main.sync_runs r JOIN temp.logins l ON l.name = r.bank;`);
}
