import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { overview, transactions } from '../src/dashboard/pages.ts';
import { openDb, readDb } from '../src/db.ts';
import { listLogins } from '../src/logins.ts';
import { startRun } from '../src/runs.ts';
import { loadReport } from '../src/report.ts';

const NOW = new Date('2026-06-20T09:00:00Z');

/** The structure used before logins were stored, exactly as it was. */
const OLD = `
CREATE TABLE accounts (
  id INTEGER PRIMARY KEY, bank TEXT NOT NULL, number TEXT NOT NULL, UNIQUE (bank, number)
);
CREATE TABLE sync_runs (
  id INTEGER PRIMARY KEY, bank TEXT NOT NULL, started_at TEXT NOT NULL, finished_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('running', 'ok', 'failed')), error TEXT
);
CREATE TABLE transactions (
  id INTEGER PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts (id),
  fingerprint TEXT NOT NULL, occurrence INTEGER NOT NULL, bank_identifier TEXT,
  day TEXT NOT NULL, processed_day TEXT NOT NULL, amount INTEGER NOT NULL, currency TEXT NOT NULL,
  original_amount INTEGER NOT NULL, original_currency TEXT NOT NULL, description TEXT NOT NULL,
  memo TEXT, status TEXT NOT NULL,
  first_seen_run INTEGER NOT NULL REFERENCES sync_runs (id),
  last_seen_run INTEGER NOT NULL REFERENCES sync_runs (id),
  UNIQUE (account_id, fingerprint, occurrence)
);
CREATE INDEX transactions_day ON transactions (day);
CREATE TABLE balances (
  account_id INTEGER NOT NULL REFERENCES accounts (id), day TEXT NOT NULL,
  amount INTEGER NOT NULL, currency TEXT NOT NULL, PRIMARY KEY (account_id, day)
);
INSERT INTO accounts VALUES (1, 'leumi', 'A'), (2, 'cal', '2002'), (3, 'cal-spouse', '3003'), (7, 'cal', '2003');
INSERT INTO sync_runs VALUES (1, 'leumi', '2026-06-19T09:00:00Z', '2026-06-19T09:01:00Z', 'ok', NULL),
  (2, 'cal', '2026-06-19T09:00:00Z', NULL, 'failed', 'down'), (3, 'cal', '2026-06-20T06:00:00Z', NULL, 'failed', 'down'),
  (4, 'cal-spouse', '2026-06-20T06:00:00Z', NULL, 'ok', NULL), (9, 'max', '2026-06-20T06:00:00Z', NULL, 'failed', 'down');
INSERT INTO balances VALUES (1, '2026-06-19', 5000, 'ILS');
INSERT INTO transactions VALUES
  (1, 1, 'a', 1, NULL, '2026-05-02', '2026-05-02', -300, 'ILS', -300, 'ILS', 'CAL', NULL, 'completed', 1, 1),
  (2, 1, 'b', 1, NULL, '2026-05-03', '2026-05-03', 900, 'ILS', 900, 'ILS', 'Salary', NULL, 'completed', 1, 1),
  (3, 2, 'c', 1, NULL, '2026-04-20', '2026-05-02', -300, 'ILS', -300, 'ILS', 'Shop', 'note', 'completed', 2, 3),
  (8, 7, 'd', 2, 'x', '2026-06-01', '2026-07-02', -40, 'ILS', -40, 'ILS', 'Shop', NULL, 'completed', 3, 3),
  (9, 3, 'e', 1, NULL, '2026-06-02', '2026-07-02', -50, 'ILS', -50, 'ILS', 'Shop', NULL, 'completed', 4, 4);`;

function oldDb(t: TestContext, sql = OLD) {
  const dir = mkdtempSync(join(tmpdir(), 'budget-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.method(console, 'log', () => {});
  const path = join(dir, 'budget.db');
  const db = new DatabaseSync(path);
  db.exec(sql);
  db.close();
  return { dir, path, backups: () => readdirSync(dir).filter(name => name !== 'budget.db') };
}
const hash = (path: string) => createHash('sha256').update(readFileSync(path)).digest('hex');
const rows = (db: DatabaseSync, sql: string) => db.prepare(sql).all().map(row => Object.values(row));

test('an old database gets logins, and every row keeps its id and owner', t => {
  const { path } = oldDb(t);
  const before = readDb(path);
  const saved = rows(before, 'SELECT * FROM transactions ORDER BY id');
  const report = loadReport(before, NOW);
  before.close();

  const db = openDb(path);
  assert.deepEqual(listLogins(db).map(login => [login.company, login.name, login.colour, login.envPrefix, login.paused]), [
    ['leumi', 'leumi', 1, 'LEUMI', false], ['max', 'max', 2, 'MAX', false],
    ['cal', 'cal', 4, 'CAL', false], ['cal', 'cal-spouse', 5, 'CAL_SPOUSE', false]]);
  assert.deepEqual(rows(db, 'SELECT a.id, l.name, a.number FROM accounts a JOIN logins l ON l.id = a.login_id ORDER BY a.id'),
    [[1, 'leumi', 'A'], [2, 'cal', '2002'], [3, 'cal-spouse', '3003'], [7, 'cal', '2003']]);
  assert.deepEqual(rows(db, 'SELECT r.id, l.name, r.status FROM sync_runs r JOIN logins l ON l.id = r.login_id ORDER BY r.id'),
    [[1, 'leumi', 'ok'], [2, 'cal', 'failed'], [3, 'cal', 'failed'], [4, 'cal-spouse', 'ok'], [9, 'max', 'failed']]);
  assert.deepEqual(rows(db, 'SELECT * FROM transactions ORDER BY id'), saved);
  assert.deepEqual(loadReport(db, NOW), report);
  assert.deepEqual(rows(db, 'PRAGMA foreign_key_check'), []);
  assert.throws(() => db.exec("INSERT INTO accounts (login_id, number) VALUES (99, 'x')"), /FOREIGN KEY/);
  // Two failures before the update still stop the next login.
  const cal = listLogins(db).find(login => login.name === 'cal')!;
  const start = startRun(db, cal, false, NOW);
  assert.ok('skip' in start && start.blocked);
  db.close();
});

test('the backup is private and complete, and a second run changes nothing', t => {
  const { dir, path, backups } = oldDb(t);
  openDb(path).close();
  const [name, ...others] = backups();
  assert.deepEqual(others, []);
  if (process.platform !== 'win32') assert.equal(statSync(join(dir, name!)).mode & 0o777, 0o600);
  const copy = new DatabaseSync(join(dir, name!), { readOnly: true });
  assert.equal(rows(copy, "SELECT count(*) FROM transactions")[0]![0], 5);
  assert.deepEqual(rows(copy, 'SELECT bank FROM accounts ORDER BY id'), [['leumi'], ['cal'], ['cal-spouse'], ['cal']]);
  copy.close();

  const after = hash(path);
  openDb(path).close();
  assert.equal(hash(path), after);
  assert.equal(backups().length, 1);
});

test('a new database is not backed up', t => {
  const { path, backups } = oldDb(t, '');
  openDb(path).close();
  assert.deepEqual(backups(), []);
});

test('a failed update leaves the original as it was, and can be tried again', t => {
  // A transaction with no account makes the last check fail, after the tables were replaced.
  const { path, backups } = oldDb(t, `PRAGMA foreign_keys = OFF; ${OLD} DELETE FROM accounts WHERE id = 7;`);
  const before = hash(path);
  assert.throws(() => openDb(path), /left as it was: Some rows would have lost their account/);
  assert.equal(hash(path), before);
  assert.deepEqual(backups(), []);

  const fixed = new DatabaseSync(path);
  fixed.exec("INSERT INTO accounts VALUES (7, 'cal', '2003')");
  fixed.close();
  openDb(path).close();
  assert.equal(backups().length, 1);
});

test('nothing changes when the backup cannot be made', t => {
  const { path } = oldDb(t);
  const before = hash(path);
  t.mock.method(Date.prototype, 'toISOString', () => 'no/such/folder');
  assert.throws(() => openDb(path), /left as it was/);
  t.mock.reset();
  assert.equal(hash(path), before);
});

test('the dashboard reads an old backup without changing it', t => {
  const { path, backups } = oldDb(t);
  const before = hash(path);
  const db = readDb(path);
  const report = loadReport(db, NOW);
  assert.match(overview(report, new URLSearchParams(), 'read', NOW), /Cal \(spouse\) 3003/);
  assert.match(transactions(report, new URLSearchParams()), /<b>5<\/b> transactions/);
  assert.throws(() => db.exec('DELETE FROM transactions'), /readonly|is a view/);
  db.close();
  assert.equal(hash(path), before);
  assert.deepEqual(backups(), []);
});

test('balances saved before currencies existed become shekels', t => {
  const { path } = oldDb(t, `
    CREATE TABLE accounts (id INTEGER PRIMARY KEY, bank TEXT NOT NULL, number TEXT NOT NULL, UNIQUE (bank, number));
    CREATE TABLE balances (account_id INTEGER NOT NULL REFERENCES accounts (id), day TEXT NOT NULL,
      amount INTEGER NOT NULL, PRIMARY KEY (account_id, day));
    INSERT INTO accounts VALUES (1, 'leumi', 'A'); INSERT INTO balances VALUES (1, '2026-06-01', 500);`);
  openDb(path).close();
  const db = openDb(path);
  assert.deepEqual(rows(db, 'SELECT amount, currency FROM balances'), [[500, 'ILS']]);
  db.close();
});

test('a database from before categories gets them, and reads the same before and after', t => {
  const { path, backups } = oldDb(t);
  openDb(path).close();
  const old = new DatabaseSync(path);
  old.exec('ALTER TABLE transactions DROP COLUMN category; ALTER TABLE transactions DROP COLUMN bank_category; DROP TABLE shop_categories');
  old.close();
  const before = readDb(path);
  const report = loadReport(before, NOW);
  before.close();
  const db = openDb(path);
  assert.deepEqual(loadReport(db, NOW), report);
  assert.deepEqual(rows(db, 'SELECT count(*), count(bank_category), count(category) FROM transactions'), [[5, 0, 0]]);
  db.close();
  assert.equal(backups().length, 2);
});

test('a database that cannot be opened is closed again, so Windows can move or delete the file', t => {
  const { path } = oldDb(t, `PRAGMA foreign_keys = OFF; ${OLD} DELETE FROM accounts WHERE id = 7;`);
  const used = t.mock.method(DatabaseSync.prototype, 'exec');
  const open = () => used.mock.calls.filter(call => (call.this as DatabaseSync).isOpen).length;
  assert.throws(() => openDb(path), /left as it was/);
  assert.ok(used.mock.callCount() > 0);
  assert.equal(open(), 0);

  const broken = oldDb(t, 'CREATE TABLE accounts (id INTEGER PRIMARY KEY, bank TEXT)');
  used.mock.resetCalls();
  assert.throws(() => readDb(broken.path));
  assert.ok(used.mock.callCount() > 0);
  assert.equal(open(), 0);
});
