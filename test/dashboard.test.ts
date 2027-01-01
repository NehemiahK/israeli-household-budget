import assert from 'node:assert/strict';
import { once } from 'node:events';
import { request, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { html, money } from '../src/dashboard/html.ts';
import { axis, chartTop, defaultMonth, matches, overview, transactions } from '../src/dashboard/pages.ts';
import { dashboard, FILES } from '../src/dashboard/server.ts';
import { openDb, saveAccounts } from '../src/db.ts';
import { demoDb } from '../src/demo.ts';
import { addLogin } from '../src/logins.ts';
import { loadReport, months } from '../src/report.ts';

const NOW = new Date('2026-06-20T09:00:00Z');

async function get(path: string, { open = () => demoDb(NOW), method = 'GET', headers = {} } = {}) {
  const server = dashboard({ open, now: () => NOW }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const { port } = server.address() as AddressInfo;
    const sent = request({ port, host: '127.0.0.1', path, method, headers, agent: false }).end();
    const [response] = await once(sent, 'response') as [IncomingMessage];
    let body = '';
    for await (const chunk of response.setEncoding('utf8')) body += chunk;
    return { status: response.statusCode, headers: response.headers, body };
  } finally {
    server.close();
  }
}

test('values from the bank are escaped', () => {
  assert.equal(html`<b title="${'"x'}">${['<script>', 0, null, html`<i>`]}</b>`.text,
    '<b title="&quot;x">&lt;script&gt;0<i></b>');
});

test('money is rounded and signed for reading', () => {
  assert.deepEqual([money(123_450), money(-5), money(-5, 0), money(-123_456, 0)],
    ['₪1,234.50', '−₪0.05', '₪0', '−₪1,235']);
});

test('the axis uses round steps and always covers the highest bar', () => {
  assert.deepEqual(axis(1_830_000), [0, 500_000, 1_000_000, 1_500_000, 2_000_000]);
  for (const highest of [0, 1, 99, 100, 400, 2_000_000, 123_456_789]) assert.ok(axis(highest).at(-1)! >= highest);
});

test('one extreme month does not flatten the others, and shows its real amount', async () => {
  assert.equal(chartTop([100, 5000, 120]), 150);
  assert.deepEqual([chartTop([100, 290]), chartTop([5000]), chartTop([5000, 0]), chartTop([])], [290, 5000, 5000, 0]);
  const open = () => {
    const db = demoDb(NOW);
    db.exec("UPDATE transactions SET amount = -90000000 WHERE description = 'Demo Rent' AND day LIKE '2026-03%'");
    return db;
  };
  const { body } = await get('/', { open });
  assert.equal(body.match(/class="cut"/g)?.length, 1);
  assert.match(body, /class="cut">₪90\d,\d{3}</);
});

test('a bill that does not add up is shown only in the month its difference counts in', () => {
  const report = loadReport(demoDb(NOW), NOW);
  assert.deepEqual(report.differing.map(bill => bill.day), ['2026-02-02']);
  const shownIn = (by: string) => months(report, 'purchase').map(({ month }) => month)
    .filter(month => overview(report, new URLSearchParams({ month, by }), 'read', NOW).includes('Bills that don’t add up'));
  assert.deepEqual([shownIn('purchase'), shownIn('bill')], [['2026-01'], ['2026-02']]);
});

test('both pages load, and a script in a shop name stays text', async () => {
  const open = () => {
    const db = demoDb(NOW);
    db.exec("UPDATE transactions SET description = '<script>alert(1)</script>', memo = '<img src=x>'");
    return db;
  };
  for (const path of ['/', '/?by=bill&month=2026-03', '/transactions', '/transactions?page=99']) {
    const { status, body, headers } = await get(path, { open });
    assert.equal(status, 200, path);
    assert.doesNotMatch(body, /<script>alert|<img|NaN|undefined|\[object/);
    assert.match(body, /&lt;script&gt;alert/);
    assert.match(String(headers['content-security-policy']), /default-src 'none'/);
  }
});

test('odd addresses are handled, and what was typed is escaped', async () => {
  for (const path of ['/?month=nonsense', '/?month=1999-01', '/transactions?account=x&kind=constructor&page=-1', '//', '/?%']) {
    const { status, body } = await get(path);
    assert.ok(status === 200 || status === 404, `${path}: ${status}`);
    assert.doesNotMatch(body, /NaN|undefined/);
  }
  assert.doesNotMatch((await get('/transactions?q=%22%3E%3Cscript%3E')).body, /"><script>/);
});

test('only this machine is served, and only for reading', async () => {
  assert.equal((await get('/', { headers: { host: 'evil.example:8321' } })).status, 403);
  assert.equal((await get('/', { headers: { host: 'localhost:8321' } })).status, 200);
  assert.equal((await get('/', { method: 'POST' })).status, 405);
  assert.equal((await get('/../db.ts')).status, 404);
});

test('an empty database shows a page, and a missing one explains itself', async () => {
  assert.equal((await get('/', { open: () => openDb(':memory:') })).status, 200);
  const { status, body } = await get('/', { open: () => { throw new Error('gone'); } });
  assert.equal(status, 500);
  assert.doesNotMatch(body, /gone/);
});

test('a failed or old sync is reported', async () => {
  const open = () => {
    const db = demoDb(NOW);
    db.exec("INSERT INTO sync_runs (login_id, started_at, status) SELECT id, '2026-06-20T08:00:00Z', 'failed' FROM logins WHERE name = 'max'");
    db.exec("UPDATE sync_runs SET started_at = '2026-06-01T08:00:00Z' WHERE login_id = (SELECT id FROM logins WHERE name = 'cal')");
    return db;
  };
  const { body } = await get('/', { open });
  assert.match(body, /Max did not sync on/);
  assert.match(body, /Cal last synced on/);
  assert.doesNotMatch((await get('/')).body, /out of date/);
  const paused = () => {
    const db = open();
    db.exec("UPDATE logins SET paused = 1 WHERE name IN ('max', 'cal')");
    return db;
  };
  assert.doesNotMatch((await get('/', { open: paused })).body, /out of date/);
});

test('search finds text in any case, notes and exact amounts', () => {
  const report = loadReport(demoDb(NOW), NOW);
  const found = (text: string) => report.entries.filter(entry => matches(entry, text));
  assert.ok(found('demo RENT').length >= 5);
  assert.ok(found('מתקציב').every(entry => entry.workPaid > 0) && found('מתקציב').length > 0);
  assert.ok(found('5,400').every(entry => entry.description === 'Demo Rent') && found('5,400').length > 0);
  assert.equal(found('no such shop').length, 0);
});

test('the first week of a month opens on the month before', () => {
  const at = (day: string) => defaultMonth(loadReport(demoDb(new Date(day)), new Date(day)));
  assert.deepEqual([at('2026-06-03T09:00:00Z'), at('2026-06-20T09:00:00Z')], ['2026-05', '2026-06']);
});

/** Card logins with one purchase each, and no bank. */
function cardLogins(names: readonly string[]) {
  const db = openDb(':memory:');
  names.forEach((name, i) => {
    const login = addLogin(db, { company: 'max', name });
    const run = Number(db.prepare("INSERT INTO sync_runs (login_id, started_at, status) VALUES (?, ?, 'ok')")
      .run(login, NOW.toISOString()).lastInsertRowid);
    saveAccounts(db, login, run, NOW, [{ accountNumber: `100${i}`, currency: 'ILS', txns: [{
      date: '2026-06-10T09:00:00Z', processedDate: '2026-07-02T09:00:00Z', originalAmount: -10, originalCurrency: 'ILS',
      chargedAmount: -10, description: `Shop ${i}`, status: 'completed',
    }] }]);
  });
  return db;
}

test('a card-only household is not shown empty Leumi figures', async () => {
  for (const path of ['/', '/transactions']) {
    const { status, body } = await get(path, { open: () => cardLogins(['<b>Dana', 'max-spouse']) });
    assert.equal(status, 200);
    assert.doesNotMatch(body, /Leumi|<b>Dana|undefined|NaN/);
    assert.match(body, /&lt;b&gt;Dana 1000/);
    assert.match(body, /Max \(spouse\) 1001/);
  }
});

test('logins past the eighth share one grey series, and are still told apart by name', async () => {
  const names = Array.from({ length: 10 }, (_, i) => `Card ${i + 1}`);
  const { body } = await get('/', { open: () => cardLogins(names) });
  const legend = /<div class="legend">(.*?)<\/div>/s.exec(body)![1]!;
  assert.deepEqual([...legend.matchAll(/swatch c(\d)"><\/i>([^<]*)/g)].map(found => `${found[1]} ${found[2]}`),
    [...names.slice(0, 8).map((name, i) => `${i + 1} ${name}`), '0 Other logins']);
  for (const name of names) assert.match(body, new RegExp(`${name} 100\\d`));
  assert.match(body, /<th class="n">Card 10<\/th>/);
});

test('an instalment says which payment it is', async () => {
  const db = openDb(':memory:');
  const login = addLogin(db, { company: 'cal', name: 'Cal' });
  db.prepare("INSERT INTO sync_runs (login_id, started_at, status) VALUES (?, ?, 'ok')").run(login, NOW.toISOString());
  saveAccounts(db, login, 1, new Date('2026-01-01'), [{ accountNumber: '1', currency: 'ILS', txns: [{
    date: '2026-01-28T09:00:00Z', processedDate: '2026-06-02T09:00:00Z', originalAmount: -60, originalCurrency: 'ILS',
    chargedAmount: -5, description: 'Course', status: 'completed', memo: '5 מתוך 12',
  }] }]);
  const report = loadReport(db, NOW);
  assert.match(overview(report, new URLSearchParams('month=2026-06'), 'read', NOW), /Payment 5 of 12, billed 2 Jun/);
  assert.match(transactions(report, new URLSearchParams('month=2026-06')), /class="tag">Payment 5 of 12</);
});

test('the next card bills are what is due first, with later ones apart', async () => {
  const { body } = await get('/');
  const report = loadReport(demoDb(NOW), NOW);
  const first = report.upcoming.filter(bill => bill.day === report.upcoming[0]!.day).reduce((sum, bill) => sum - bill.total, 0);
  assert.match(body, new RegExp(`Next card bills</span><b>${money(first, 0)}</b>`));
});

test('a dashboard that only shows offers no way to change, and its largest purchases can be found', async () => {
  const { body } = await get('/?month=2026-05');
  assert.doesNotMatch(body, /href="\/(sort|transactions\/\d)/);
  const [, to] = /<ul class="lines"><li><a href="([^"]+)"/.exec(body)!;
  assert.match((await get(to!.replaceAll('&amp;', '&'))).body, /<b>1<\/b> transaction /);
});

test('phones get a menu with pictures, a home-screen icon and short sections', async () => {
  const { body } = await get('/');
  assert.match(body, /<link rel="apple-touch-icon" href="\/icon\.png">/);
  const icon = FILES.get('/icon.png')!;
  assert.deepEqual([icon.type, icon.body.readUInt32BE(16), icon.body.readUInt32BE(20)], ['image/png', 180, 180]);
  assert.match(body, /<nav><a href="\/" aria-current="page"><svg [^>]*aria-hidden="true">.*?<\/svg>Overview<\/a>/);
  const folded = [...body.matchAll(/<details class="fold"><summary><h2>(.*?)<\/h2>/g)].map(match => match[1]);
  assert.deepEqual(folded.slice(0, 2), ['Spending by month', 'By account']);
  assert.ok(folded.includes('Card bills coming'));
  assert.ok(!folded.includes('Where it went'), 'what matters most needs no tap');
});
