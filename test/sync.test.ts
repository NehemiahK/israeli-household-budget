import assert from 'node:assert/strict';
import { test } from 'node:test';
import { israelDay, openDb, saveAccounts, toMinor, type Txn } from '../src/db.ts';
import { addLogin, listLogins } from '../src/logins.ts';
import { finishRun, startRun } from '../src/runs.ts';
import type { FetchAccounts } from '../src/sources.ts';
import { syncAll } from '../src/syncAll.ts';

const FROM = new Date('2026-01-01T00:00:00Z');
const at = (day: number) => new Date(Date.UTC(2026, 5, day, 9));
const txn = (over: Partial<Txn> = {}): Txn => ({
  identifier: '1', date: '2026-06-28T21:00:00.000Z', processedDate: '2026-06-28T21:00:00.000Z',
  originalAmount: -10.1, originalCurrency: 'ILS', chargedAmount: -10.1, description: 'Shop',
  status: 'completed', ...over,
});

const LEUMI = { id: 1, name: 'leumi' };
function memory() {
  const db = openDb(':memory:');
  addLogin(db, { company: 'leumi', name: 'leumi' });
  return db;
}
function begin(db: ReturnType<typeof openDb>, day: number, force = false): number {
  const start = startRun(db, LEUMI, force, at(day));
  assert.ok('runId' in start, JSON.stringify(start));
  return start.runId;
}
const save = (db: ReturnType<typeof openDb>, run: number, txns: Txn[], balance?: number) =>
  saveAccounts(db, LEUMI.id, run, FROM, [{ accountNumber: 'A', currency: 'ILS', balance, txns }]);

test('amounts are exact and days follow the Israeli calendar', () => {
  assert.equal(toMinor(-10.1), -1010);
  assert.throws(() => toMinor(Number.NaN));
  assert.equal(israelDay('2026-06-28T21:00:00.000Z'), '2026-06-29');
});

test('re-syncing adds only new rows, and keeps genuine identical purchases', () => {
  const db = memory();
  const first = begin(db, 1);
  assert.equal(save(db, first, [txn(), txn()], 5).added, 2);
  finishRun(db, first);
  const second = begin(db, 2);
  const result = save(db, second, [txn({ identifier: '2' }), txn(), txn()], 6);
  assert.deepEqual(result, { accounts: 1, fetched: 3, added: 1, missing: 0 });
});

test('rows the bank stops returning are reported, not deleted', () => {
  const db = memory();
  const first = begin(db, 1);
  save(db, first, [txn(), txn({ identifier: '2' })]);
  finishRun(db, first);
  assert.equal(save(db, begin(db, 2), [txn()]).missing, 1);
  assert.equal(db.prepare('SELECT count(*) AS n FROM transactions').get()!.n, 2);
});

test('a bad row saves nothing from that sync', () => {
  const db = memory();
  const run = begin(db, 1);
  assert.throws(() => save(db, run, [txn(), txn({ chargedAmount: Number.NaN })]));
  assert.equal(db.prepare('SELECT count(*) AS n FROM transactions').get()!.n, 0);
});

test('one sync per day, with the window reaching back past the last success', () => {
  const db = memory();
  finishRun(db, begin(db, 1));
  assert.ok('skip' in startRun(db, LEUMI, false, at(1)));
  const next = startRun(db, LEUMI, false, at(20));
  assert.ok('from' in next);
  assert.equal(next.from.toISOString(), '2026-05-02T09:00:00.000Z');
});

test('stops logging in after two failures until forced', () => {
  const db = memory();
  finishRun(db, begin(db, 1), 'bad');
  finishRun(db, begin(db, 2), 'bad');
  const third = startRun(db, LEUMI, false, at(3));
  assert.ok('skip' in third && third.blocked);
  finishRun(db, begin(db, 3, true));
  begin(db, 4);
});

test('does not start while another sync is running, even when forced', () => {
  const db = memory();
  begin(db, 1);
  assert.ok('skip' in startRun(db, LEUMI, true, at(1)));
});

const PASSWORDS = { MAX_USERNAME: 'm', MAX_PASSWORD: 'x', MAX_SPOUSE_USERNAME: 's', MAX_SPOUSE_PASSWORD: 'x' };
/** Two logins at one company; the names in `failing` are turned away. */
function twoLogins(failing: string[] = []) {
  const db = openDb(':memory:');
  addLogin(db, { company: 'max', name: 'max', envPrefix: 'MAX' });
  addLogin(db, { company: 'max', name: 'max-spouse', envPrefix: 'MAX_SPOUSE' });
  addLogin(db, { company: 'cal', name: 'cal', envPrefix: 'CAL' });
  const used: string[] = [];
  const fetch: FetchAccounts = async (company, { username }) => {
    used.push(`${company} ${username}`);
    if (failing.includes(username)) throw new Error('down');
    return [{ accountNumber: 'A', currency: 'USD', balance: 5, txns: [] }];
  };
  const sync = (env: NodeJS.ProcessEnv = PASSWORDS, force = false) => syncAll(db, listLogins(db), env, force, fetch);
  return { db, used, sync };
}

test('one login failing does not stop the next, and balances keep their currency', async () => {
  const { db, used, sync } = twoLogins(['m']);
  assert.equal(await sync(), 1);
  assert.deepEqual(used, ['max m', 'max s']);
  const runs = db.prepare('SELECT login_id, status FROM sync_runs ORDER BY id').all();
  assert.deepEqual(runs.map(run => [run.login_id, run.status]), [[1, 'failed'], [2, 'ok']]);
  const balances = db.prepare('SELECT amount, currency FROM balances').all();
  assert.deepEqual(balances.map(row => [row.amount, row.currency]), [[500, 'USD']]);
});

test('a paused login is never used, even when forced, and is not a problem', async () => {
  const { db, used, sync } = twoLogins();
  db.exec('UPDATE logins SET paused = 1 WHERE id = 1');
  assert.equal(await sync(PASSWORDS, true), 0);
  assert.deepEqual(used, ['max s']);
});

test('half a login in the settings is a problem, and is not tried', async () => {
  const { used, sync } = twoLogins();
  assert.equal(await sync({ MAX_USERNAME: 'm' }), 1);
  assert.deepEqual(used, []);
});

test('a sync with nothing configured reports a problem', async () => {
  assert.equal(await twoLogins().sync({}), 1);
});

test('the message for a stopped login gives a command that works for any name', () => {
  const db = memory();
  finishRun(db, begin(db, 1), 'bad');
  finishRun(db, begin(db, 2), 'bad');
  const start = startRun(db, { id: 1, name: 'Dana bank' }, false, at(3));
  assert.ok('skip' in start);
  assert.match(start.skip, /npm run sync -- "Dana bank" --force$/);
});
