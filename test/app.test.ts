import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { Auth } from '../src/app/auth.ts';
import { dailyBackup, listBackups, restore } from '../src/app/backups.ts';
import { Daily } from '../src/app/daily.ts';
import { budgetApp } from '../src/app/server.ts';
import { Vault } from '../src/app/vault.ts';
import { openDb } from '../src/db.ts';
import { addLogin, listLogins } from '../src/logins.ts';
import { pathsIn } from '../src/paths.ts';
import type { FetchAccounts } from '../src/sources.ts';

const SECRET = { username: 'made-up-user', password: 'made-up-secret' };
const PASSWORD = 'a long password';
/** 10:00 in Israel, after the daily sync's latest start. */
const at = (day: number, hour = 8) => new Date(Date.UTC(2026, 0, day, hour));

function setup(t: TestContext) {
  const dir = mkdtempSync(join(tmpdir(), 'budget-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  const paths = pathsIn(join(dir, 'data'), join(dir, 'key'));
  const vault = new Vault(paths);
  const clock = { now: at(1) };
  const bank = { calls: [] as string[], error: '', online: true, wait: Promise.resolve() };
  const fetch: FetchAccounts = async (company, { username }) => {
    bank.calls.push(`${company} ${username}`);
    await bank.wait;
    if (bank.error) throw new Error(bank.error);
    return [{ accountNumber: '1234', currency: 'ILS', balance: -5, txns: [{
      date: '2025-12-20T09:00:00Z', processedDate: '2026-01-10T09:00:00Z', originalAmount: -5, originalCurrency: 'ILS',
      chargedAmount: -5, description: 'Shop', status: 'completed' }] }];
  };
  const daily = new Daily({ paths, vault, fetch, now: () => clock.now, online: async () => bank.online });
  const codes: string[] = [];
  const auth = new Auth(vault, code => codes.push(code), () => clock.now.getTime());
  return { dir, paths, vault, clock, bank, daily, codes, auth };
}

async function browser(t: TestContext) {
  const parts = setup(t);
  const server = budgetApp({ ...parts, now: () => parts.clock.now }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const home = `http://localhost:${port}`;
  let cookie = '';
  async function send(method: string, path: string, body?: string | Buffer, headers: Record<string, string> = {}) {
    const sent = request({ port, host: '127.0.0.1', path, method, agent: false, headers: {
      host: `localhost:${port}`, cookie, ...(method === 'POST' ? { origin: home, 'content-type': 'application/x-www-form-urlencoded' } : {}), ...headers } });
    sent.end(body);
    const [response] = await once(sent, 'response') as [IncomingMessage];
    const chunks: Buffer[] = [];
    for await (const chunk of response) chunks.push(chunk as Buffer);
    const [set] = response.headers['set-cookie'] ?? [];
    if (set) cookie = set.split(';')[0]!;
    const raw = Buffer.concat(chunks);
    return { status: response.statusCode, to: response.headers.location, set, raw, body: raw.toString('utf8') };
  }
  const get = (path: string, headers = {}) => send('GET', path, undefined, headers);
  const post = (path: string, fields: Record<string, string> = {}, headers = {}) => send('POST', path, new URLSearchParams(fields).toString(), headers);
  async function begin() {
    await get('/setup');
    return post('/setup', { code: parts.codes[0]!, password: PASSWORD, again: PASSWORD });
  }
  const settled = () => parts.daily.exclusive(() => {});
  return { ...parts, home, get, post, send, begin, settled, forget: () => { cookie = ''; } };
}

test('bank logins are encrypted, private, and tied to their own login', t => {
  const { vault, paths } = setup(t);
  vault.saveLogin({ id: 1, company: 'max' }, SECRET);
  assert.deepEqual(vault.readLogin({ id: 1, company: 'max' }), SECRET);
  const saved = readFileSync(paths.vault, 'utf8');
  assert.doesNotMatch(saved, /made-up/);
  if (process.platform !== 'win32') for (const path of [paths.vault, paths.key]) assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.equal(vault.readLogin({ id: 1, company: 'cal' }), null);
  writeFileSync(paths.vault, saved.replace('"1":', '"2":'));
  assert.equal(vault.readLogin({ id: 2, company: 'max' }), null);
  writeFileSync(paths.vault, saved);
  writeFileSync(paths.key, Buffer.alloc(32));
  assert.equal(vault.readLogin({ id: 1, company: 'max' }), null);
});

test('guessing is slowed down, and sessions end', async t => {
  const { auth, vault, clock, codes } = setup(t);
  assert.ok('problem' in await auth.setUp('WRONG', PASSWORD));
  assert.ok('problem' in await auth.setUp(codes[0]!, 'short'));
  const first = await auth.setUp(`${codes[0]!.slice(0, 4)}-${codes[0]!.slice(4)}`.toLowerCase(), PASSWORD);
  assert.ok('token' in first && auth.session(first.token));
  assert.ok('problem' in await auth.setUp(codes[0]!, PASSWORD));
  assert.doesNotMatch(JSON.stringify(vault), /long password/);
  // A reset must not let a lost phone or an old browser back in once a new password is chosen.
  vault.clearPassword();
  assert.equal(auth.session(first.token), null);
  assert.ok(auth.needsSetup());
  const second = await auth.setUp(codes[1]!, PASSWORD);
  assert.ok('token' in second && auth.session(second.token));
  assert.equal(auth.session(first.token), null);

  vault.isPassword = async password => password === PASSWORD;
  for (let i = 0; i < 5; i++) assert.ok('problem' in await auth.signIn('nope'));
  const refused = await auth.signIn(PASSWORD);
  assert.ok('problem' in refused && /Too many wrong tries/.test(refused.problem));
  clock.now = new Date(clock.now.getTime() + 31_000);
  assert.ok('token' in await auth.signIn(PASSWORD));
  clock.now = new Date(clock.now.getTime() + 13 * 3_600_000);
  assert.equal(auth.session(first.token), null);
});

test('nothing is shown or changed before signing in', async t => {
  const { get, post, begin, forget, paths } = await browser(t);
  for (const path of ['/', '/transactions', '/logins', '/settings', '/settings/backup']) assert.equal((await get(path)).to, '/setup');
  const done = await begin();
  assert.match(done.set!, /HttpOnly; SameSite=Strict/);
  assert.equal((await get('/')).to, '/logins/new');
  forget();
  for (const path of ['/', '/logins', '/settings/backup']) assert.equal((await get(path)).to, '/signin');
  assert.equal((await post('/logins', { company: 'max', name: 'x', ...SECRET })).to, '/signin');
  const db = openDb(paths.db);
  assert.equal(listLogins(db).length, 0);
  db.close();
  assert.equal((await post('/signin', { password: 'wrong password' })).status, 403);
  assert.equal((await post('/signin', { password: PASSWORD })).to, '/');
  assert.equal((await post('/signout')).to, '/signin');
  assert.equal((await get('/')).to, '/signin');
});

test('other websites, ports and host names are refused', async t => {
  const { get, post, begin, home } = await browser(t);
  await begin();
  for (const origin of ['https://evil.example', 'null', 'http://localhost:1', home.replace('localhost', '127.0.0.1')]) {
    assert.equal((await post('/logins', { company: 'max', name: 'x', ...SECRET }, { origin })).status, 403, origin);
  }
  assert.equal((await get('/', { host: 'evil.example' })).status, 403);
  assert.equal((await post('/logins', { name: 'x'.repeat(70_000) })).status, 413);
});

test('a login can be added, renamed, paused and removed, and its details never come back', async t => {
  const { get, post, begin, settled, bank, paths, vault } = await browser(t);
  await begin();
  const bad = await post('/logins', { company: 'max', name: '<b>Dana', username: '', password: SECRET.password });
  assert.equal(bad.status, 400);
  assert.match(bad.body, /value="&lt;b&gt;Dana"/);
  let finish = () => {};
  bank.wait = new Promise(done => { finish = done; });
  assert.equal((await post('/logins', { company: 'max', name: 'Dana', ...SECRET })).to, '/logins');
  const running = await get('/logins');
  assert.match(running.body, /Signing in and fetching/);
  assert.match(running.body, /http-equiv="refresh"/);
  assert.match(running.body, /aria-current="step">Fetch/);
  assert.equal((await post('/logins/1/remove', { history: 'delete' })).status, 409);
  finish();
  await settled();
  assert.deepEqual(bank.calls, ['max made-up-user']);
  assert.doesNotMatch((await get('/logins')).body, /class="steps"/);
  assert.equal((await post('/logins', { company: 'cal', name: 'DANA', ...SECRET })).status, 400);
  assert.equal((await get('/')).status, 200);
  await post('/logins/1/rename', { name: 'Dana gold' });
  for (const path of ['/', '/transactions', '/logins', '/logins/1', '/logins/1/remove', '/settings']) {
    const { status, body } = await get(path);
    assert.equal(status, 200, path);
    assert.doesNotMatch(body, /made-up|undefined|NaN|\[object/, path);
  }
  await post('/logins/1/sync');
  assert.match((await get('/logins')).body, /Dana gold already synced today/);
  await post('/logins/1/pause');
  assert.match((await get('/logins')).body, /Paused/);
  await post('/logins/1/resume');

  await post('/logins/1/remove', { history: 'keep' });
  assert.equal(vault.readLogin({ id: 1, company: 'max' }), null);
  assert.match((await get('/transactions')).body, /<b>1<\/b> transaction/);
  await post('/logins/1/remove', { history: 'delete' });
  assert.equal((await get('/')).to, '/logins/new');
  assert.deepEqual(listBackups(paths).map(backup => backup.name.slice(0, 14)), ['before-removal']);
  assert.equal(bank.calls.length, 1);
});

test('after two failures nothing is tried until the person confirms, and errors hide the details', async t => {
  const { get, post, begin, settled, bank, paths } = await browser(t);
  await begin();
  bank.error = `INVALID_PASSWORD: ${SECRET.username} ${SECRET.password}`;
  await post('/logins', { company: 'cal', name: 'Cal', ...SECRET });
  await settled();
  assert.match((await get('/logins')).body, /Cal did not accept the username or password/);
  await post('/logins/1/sync');
  await settled();
  assert.equal(bank.calls.length, 2);
  assert.match((await get('/logins')).body, /stopped after 2 failed tries/);
  assert.equal((await post('/logins/1/sync')).status, 400);
  assert.equal((await post('/logins/1/details', SECRET)).status, 400);
  assert.equal(bank.calls.length, 2);
  bank.error = '';
  await post('/logins/1/details', { ...SECRET, checked: 'yes' });
  await settled();
  assert.equal(bank.calls.length, 3);
  assert.equal(readFileSync(paths.db).includes('made-up'), false);
});

function addMax({ paths, vault }: ReturnType<typeof setup>) {
  const db = openDb(paths.db);
  const id = addLogin(db, { company: 'max', name: 'max' });
  db.close();
  vault.saveLogin({ id, company: 'max' }, SECRET);
}

test('each login is tried once a day by itself, caught up later, and never while offline', async t => {
  const parts = setup(t);
  const { daily, bank, clock, paths } = parts;
  addMax(parts);
  clock.now = at(1, 3);
  await daily.tick();
  assert.equal(bank.calls.length, 0, 'too early');
  clock.now = at(1);
  bank.online = false;
  await daily.tick();
  assert.equal(bank.calls.length, 0, 'offline');
  bank.online = true;
  await daily.tick();
  await daily.tick();
  assert.equal(bank.calls.length, 1);
  bank.error = 'GENERIC: down';
  for (const day of [2, 2, 5, 5, 6, 7]) {
    clock.now = at(day, 18);
    await daily.tick();
  }
  assert.equal(bank.calls.length, 3, 'one try on each of two days, then it stops');
  assert.deepEqual(listBackups(paths).map(backup => backup.name).sort(),
    [1, 2, 5, 6, 7].map(day => `budget-2026-01-0${day}.db`));
});

test('only one sync runs at a time, and stopping waits for it', async t => {
  const parts = setup(t);
  addMax(parts);
  const { daily, bank } = parts;
  let finish = () => {};
  bank.wait = new Promise(done => { finish = done; });
  const [first, again] = [daily.sync(1, true), daily.sync(1, true)];
  await new Promise(done => setTimeout(done, 20));
  let stopped = false;
  const stopping = daily.stop().then(() => { stopped = true; });
  await again;
  await new Promise(done => setTimeout(done, 20));
  assert.equal(stopped, false);
  finish();
  await Promise.all([first, stopping]);
  assert.equal(bank.calls.length, 1);
});

test('backups leave out bank logins, and only the last 30 days are kept', async t => {
  const parts = setup(t);
  addMax(parts);
  for (let day = 1; day <= 33; day++) dailyBackup(parts.paths, at(day));
  const names = readdirSync(parts.paths.backups).sort();
  assert.equal(names.length, 30);
  assert.equal(names[0], 'budget-2026-01-04.db');
  assert.equal(readFileSync(join(parts.paths.backups, names[0]!)).includes('made-up'), false);
});

test('a backup can be downloaded and restored, and bank logins must then be entered again', async t => {
  const { get, post, send, begin, settled, vault, paths, bank } = await browser(t);
  await begin();
  await post('/logins', { company: 'max', name: 'Dana', ...SECRET });
  await settled();
  const { raw } = await get('/settings/backup');
  await post('/logins/1/rename', { name: 'Changed' });
  const upload = async (content: Buffer, sure = true) => {
    const form = new FormData();
    form.set('file', new Blob([new Uint8Array(content)]), 'budget.db');
    if (sure) form.set('sure', 'yes');
    const encoded = new Response(form);
    return send('POST', '/settings/restore', Buffer.from(await encoded.arrayBuffer()), { 'content-type': encoded.headers.get('content-type')! });
  };
  assert.equal((await upload(raw, false)).status, 400);
  assert.match((await upload(Buffer.from('not a database'))).body, /not a working budget backup/);
  assert.notEqual(vault.readLogin({ id: 1, company: 'max' }), null);
  assert.equal((await upload(raw)).to, '/logins');
  const { body } = await get('/logins');
  assert.match(body, /Dana/);
  assert.match(body, /aren’t saved here/);
  const notice = /class="notice".*?<\/div>/s.exec((await get('/')).body)![0];
  assert.deepEqual([notice.match(/<li>/g)?.length, /href="\/logins\/1"/.test(notice)], [1, true]);
  assert.equal(vault.readLogin({ id: 1, company: 'max' }), null);
  assert.ok(listBackups(paths).some(backup => backup.name.startsWith('before-restore')));
  assert.equal(bank.calls.length, 1);
});

test('a file with hidden logic, or another app’s database, is refused and leaves nothing behind', t => {
  const { paths, dir } = setup(t);
  openDb(paths.db).close();
  const before = readFileSync(paths.db);
  const evil = join(dir, 'evil.db');
  const db = openDb(evil);
  db.exec('CREATE TRIGGER sneaky AFTER INSERT ON sync_runs BEGIN DELETE FROM transactions; END');
  db.close();
  const other = new DatabaseSync(join(dir, 'other.db'));
  other.exec('CREATE TABLE notes (a)');
  other.close();
  for (const file of [evil, join(dir, 'other.db')]) {
    assert.throws(() => restore(paths, readFileSync(file), () => assert.fail('swapped')), /Nothing was changed/);
  }
  assert.deepEqual(readFileSync(paths.db), before);
  assert.deepEqual(readdirSync(join(dir, 'data')), ['budget.db']);
  assert.equal(existsSync(paths.backups), false);
});

test('a category can be chosen for one transaction or a whole shop, and undone', async t => {
  const { get, post, begin, settled, paths } = await browser(t);
  await begin();
  await post('/logins', { company: 'cal', name: 'Cal', ...SECRET });
  await settled();
  const db = openDb(paths.db);
  db.exec(`INSERT INTO transactions SELECT 50, account_id, 'other', 1, NULL, day, processed_day, amount, currency, original_amount,
    original_currency, 'SHOP ', memo, status, first_seen_run, last_seen_run, bank_category, category FROM transactions WHERE id = 1`);
  db.close();
  const shown = async () => [...(await get('/transactions')).body.matchAll(/aria-label="Category: ([^"]*)\. Change it"/g)].map(found => found[1]);
  assert.deepEqual(await shown(), ['Uncategorised', 'Uncategorised']);
  assert.match((await get('/transactions/1?back=month%3D2025-12')).body, /All 2 with this name/);

  const saved = await post('/transactions/1', { category: 'Groceries', new: '', scope: 'shop', back: 'month=2025-12' });
  assert.deepEqual([saved.status, saved.to], [303, '/transactions?month=2025-12&done=1#t1']);
  assert.match((await get('/transactions?month=2025-12&done=1')).body, /is now <b><bdi>Groceries<\/bdi><\/b>, here and wherever/);
  assert.deepEqual(await shown(), ['Groceries', 'Groceries']);
  await post('/transactions/50', { new: '<b>Pets', scope: 'one' });
  assert.deepEqual((await shown()).sort(), ['&lt;b&gt;Pets', 'Groceries']);
  assert.match((await get('/transactions?category=Groceries')).body, /<b>1<\/b> transaction /);
  await post('/transactions/50', { category: '', scope: 'one' });
  assert.deepEqual(await shown(), ['Groceries', 'Groceries']);
  await post('/transactions/50', { category: '', scope: 'shop' });
  assert.deepEqual(await shown(), ['Uncategorised', 'Uncategorised']);

  assert.equal((await post('/transactions/1', { category: 'Made up', scope: 'shop' })).status, 400);
  assert.equal((await post('/transactions/1', { category: 'Groceries' })).status, 400);
  assert.equal((await post('/transactions/99', { category: 'Groceries', scope: 'shop' })).status, 404);
  assert.equal((await post('/transactions/1', { category: 'Groceries', scope: 'shop' }, { origin: 'http://evil.example' })).status, 403);
  // A new line in the address to return to must not become a header.
  const odd = await post('/transactions/1', { category: 'Cash', scope: 'one', back: '//evil.example\r\nSet-Cookie: x=1' });
  assert.match(odd.to!, /^\/transactions\?[^\r\n]*$/);
});

test('shops with no category are sorted one at a time, the most money first', async t => {
  const { get, post, begin, settled, paths } = await browser(t);
  await begin();
  await post('/logins', { company: 'cal', name: 'Cal', ...SECRET });
  await settled();
  const db = openDb(paths.db);
  const add = db.prepare(`INSERT INTO transactions SELECT ?, account_id, 'f' || ?, 1, NULL, day, processed_day, ?, currency, ?, original_currency,
    ?, memo, status, first_seen_run, last_seen_run, bank_category, category FROM transactions WHERE id = 1`);
  for (const [id, amount, name] of [[50, -9000, '<b>Big'], [51, 0, 'Club points'], [52, -400, 'shop']] as const) add.run(id, id, amount, amount, name);
  db.close();
  const shown = async (path: string) => /<h1>(.*?)<\/h1>/.exec((await get(path)).body)![1];
  assert.match((await get('/')).body, /Sort 2 shops with no category/);
  assert.equal(await shown('/sort'), '<bdi>&lt;b&gt;Big</bdi>');
  assert.match((await get('/sort?skip=50')).body, /in 2 purchases/);
  assert.equal(await shown('/sort?skip=50-1'), 'That’s the last one');
  const saved = await post('/transactions/50', { category: 'Loans', scope: 'shop', from: 'sort', skip: '1-x\r\n' });
  assert.equal(saved.to, '/sort?skip=1&done=50');
  assert.match((await get(saved.to!)).body, /is now <b><bdi>Loans/);
  assert.match((await get('/')).body, /was moved<\/a>, not spent/);
  await post('/transactions/1', { category: 'Pets', scope: 'shop', from: 'sort' });
  assert.equal(await shown('/sort'), 'Everything has a category');
});

test('a category can be chosen for everyone a transfer went to, by name', async t => {
  const { get, post, begin, settled, paths } = await browser(t);
  await begin();
  await post('/logins', { company: 'cal', name: 'Cal', ...SECRET });
  await settled();
  const db = openDb(paths.db);
  const add = db.prepare(`INSERT INTO transactions SELECT ?, account_id, 'f' || ?, 1, NULL, day, processed_day, -500, currency, -500, original_currency,
    'BIT', ?, status, first_seen_run, last_seen_run, bank_category, category FROM transactions WHERE id = 1`);
  for (const [id, memo] of [[50, 'העברה ל<b>דנה'], [51, 'העברה ל<b>דנה'], [52, 'העברה לנועם']] as const) add.run(id, id, memo);
  db.close();
  assert.match((await get('/transactions/50')).body, /All 2 transfers to <bdi>&lt;b&gt;דנה<\/bdi>, and later ones/);
  assert.match((await get('/transactions/52')).body, /This one, and later transfers to <bdi>נועם/);
  const saved = await post('/transactions/50', { category: 'Children & education', scope: 'shop' });
  assert.match((await get(saved.to!.split('#')[0]!)).body, /<bdi>&lt;b&gt;דנה<\/bdi> is now <b><bdi>Children &amp; education<\/bdi><\/b>, here and in every transfer to this name/);
  const count = async (category: string) => /<b>(\d+)<\/b> transaction/.exec((await get(`/transactions?${new URLSearchParams({ category })}`)).body)![1];
  assert.deepEqual([await count('Children & education'), await count('Bit & PayBox')], ['2', '1']);
});
