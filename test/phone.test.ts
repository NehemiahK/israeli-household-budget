import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { request } from 'node:https';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { Auth } from '../src/app/auth.ts';
import { isHome, phoneView } from '../src/app/phone.ts';
import { Vault } from '../src/app/vault.ts';
import { editDb, readDb } from '../src/db.ts';
import { demoDb } from '../src/demo.ts';

const NAME = 'budget.local';
const PASSWORD = 'a long password';

test('only home network addresses count as home', () => {
  for (const address of ['192.168.1.5', '10.1.2.3', '172.31.0.1', '127.0.0.1']) assert.ok(isHome(address), address);
  for (const address of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '192.169.0.1', '2001:db8::1', '', undefined]) assert.ok(!isHome(address), String(address));
});

// The certificate is made on a Raspberry Pi, never on Windows.
test('phones can look, over a checked connection, after signing in, and change only categories', { skip: process.platform === 'win32' }, async t => {
  const dir = mkdtempSync(join(tmpdir(), 'budget-'));
  t.after(() => rmSync(dir, { recursive: true }));
  t.mock.method(console, 'error', () => {});
  execFileSync('bash', ['deploy/pi/make-certificate.sh', dir, NAME, '192.168.1.20'], { stdio: 'ignore' });
  const read = (name: string) => readFileSync(join(dir, name));
  assert.deepEqual(readdirSync(dir).sort(), ['budget-at-home.crt', 'hosts', 'server.crt', 'server.key'], 'the root key is gone');
  assert.equal(read('hosts').toString(), `${NAME}\n192.168.1.20\n`);
  const days = (Date.parse(new X509Certificate(read('server.crt')).validTo) - Date.now()) / 86_400_000;
  assert.ok(days > 800 && days < 825, `${days}`);

  const codes: string[] = [];
  const auth = new Auth(new Vault({ vault: join(dir, 'private.json'), key: join(dir, 'key') }), code => codes.push(code));
  const hosts: string[] = [];
  const file = join(dir, 'budget.db');
  demoDb().prepare('VACUUM INTO ?').run(file);
  let edit = () => editDb(file);
  const server = phoneView({ open: () => readDb(file), edit: () => edit(), auth, hosts, tls: { cert: read('server.crt'), key: read('server.key') } }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  hosts.push(`${NAME}:${port}`);
  let cookie = '';
  async function send(method: string, path: string, body = '', headers: Record<string, string> = {}, tls: object = { ca: read('budget-at-home.crt') }) {
    const sent = request({ port, host: '127.0.0.1', servername: NAME, path, method, agent: false, ...tls,
      headers: { host: hosts[0]!, cookie, ...(method === 'POST' ? { origin: `https://${hosts[0]}` } : {}), ...headers } }).end(body);
    const [response] = await once(sent, 'response') as [IncomingMessage];
    let text = '';
    for await (const chunk of response.setEncoding('utf8')) text += chunk;
    const [set] = response.headers['set-cookie'] ?? [];
    if (set) cookie = set.split(';')[0]!;
    return { status: response.statusCode, to: response.headers.location, set, body: text };
  }
  await assert.rejects(send('GET', '/', '', {}, {}), /certificate|self.signed/i);
  await assert.rejects(send('GET', '/', '', {}, { ca: read('budget-at-home.crt'), servername: 'www.example.com' }), /altnames|match/i);

  assert.equal((await send('GET', '/transactions')).to, '/setup');
  const form = (code: string) => new URLSearchParams({ code, password: PASSWORD, again: PASSWORD }).toString();
  assert.equal((await send('POST', '/setup', form('WRONG'))).status, 403);
  assert.equal((await send('POST', '/setup', form(codes[0]!), { origin: 'https://evil.example' })).status, 403);
  assert.match((await send('POST', '/setup', form(codes[0]!))).set!, /^__Host-budget=.+; HttpOnly; Secure; SameSite=Strict/);
  for (const path of ['/', '/transactions']) {
    const { status, body } = await send('GET', path);
    assert.equal(status, 200);
    assert.match(body, /Sign out/);
    assert.doesNotMatch(body, /href="\/(logins|settings)|npm run|undefined|NaN/);
    assert.match(body, /Groceries/);
  }
  const before = readDb(file);
  const id = before.prepare("SELECT id FROM transactions WHERE description = 'Demo Corner'").get()!.id;
  before.close();
  const pets = 'category=Pets&scope=shop&from=sort';
  assert.match((await send('GET', '/sort')).body, /Demo Corner/);
  assert.match((await send('GET', `/transactions/${id}`)).body, /value="Pets"/);
  assert.equal((await send('POST', `/transactions/${id}`, pets, { origin: 'https://evil.example' })).status, 403);
  // A phone service installed before it could save gets told what to do.
  edit = () => readDb(file);
  const refused = await send('POST', `/transactions/${id}`, pets);
  assert.deepEqual([refused.status, /deploy\/pi\/phone\.sh/.test(refused.body)], [403, true]);
  edit = () => editDb(file);
  assert.equal((await send('POST', `/transactions/${id}`, pets)).to, `/sort?skip=&done=${id}`);
  assert.match((await send('GET', '/sort')).body, /Everything has a category/);
  assert.equal((await send('GET', '/transactions/999999')).status, 404);
  for (const path of ['/logins', '/logins/new', '/settings', '/settings/backup']) {
    assert.equal((await send('GET', path)).status, 404, path);
    assert.equal((await send('POST', path)).status, 404, path);
  }
  assert.equal((await send('GET', '/', '', { host: 'evil.example' })).status, 403);
  assert.equal((await send('POST', '/signout')).to, '/signin');
  assert.equal((await send('GET', '/')).to, '/signin');
  assert.equal((await send('POST', `/transactions/${id}`, pets)).to, '/signin');
  assert.equal((await send('POST', '/signin', 'password=wrong')).status, 403);
  assert.equal((await send('POST', '/signin', new URLSearchParams({ password: PASSWORD }).toString())).to, '/');
});
