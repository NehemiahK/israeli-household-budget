import assert from 'node:assert/strict';
import { test } from 'node:test';
import { openDb, saveAccounts, type Txn } from '../src/db.ts';
import { demoDb } from '../src/demo.ts';
import { addLogin, type Company } from '../src/logins.ts';
import { loadReport, monthOf, months, summarise, usualSpent } from '../src/report.ts';

const NOW = new Date('2026-06-20T09:00:00Z');
type Row = [day: string, billed: string, amount: number, over?: Partial<Txn>];

function report(sources: Record<string, Row[]>, balance?: number, number = (name: string) => name) {
  const db = openDb(':memory:');
  for (const [bank, rows] of Object.entries(sources)) {
    const login = addLogin(db, { company: bank.split('-')[0] as Company, name: bank });
    const run = Number(db.prepare("INSERT INTO sync_runs (login_id, started_at, status) VALUES (?, ?, 'ok')")
      .run(login, NOW.toISOString()).lastInsertRowid);
    saveAccounts(db, login, run, new Date('2026-01-01'), [{
      accountNumber: number(bank), currency: 'ILS', balance,
      txns: rows.map(([day, billed, amount, over], i) => ({
        identifier: i, date: `${day}T09:00:00Z`, processedDate: `${billed}T09:00:00Z`,
        originalAmount: amount, originalCurrency: 'ILS', chargedAmount: amount,
        description: 'Shop', status: 'completed', ...over,
      })),
    }]);
  }
  return loadReport(db, NOW);
}
const MAX = { description: 'MAX' };

test('a card bill payment is not spending; its purchases are', () => {
  const data = report({
    leumi: [['2026-04-05', '2026-04-05', 100], ['2026-04-06', '2026-04-06', -7], ['2026-05-02', '2026-05-02', -30, MAX]],
    max: [['2026-04-10', '2026-05-02', -40], ['2026-04-11', '2026-05-02', 10]],
  });
  const [april, may] = months(data, 'purchase');
  assert.deepEqual([april!.spent, april!.income, may!.spent], [3700, 10000, 0]);
  assert.deepEqual([...april!.byAccount].sort(), [[1, 700], [2, 3000]]);
  assert.equal(months(data, 'bill')[1]!.spent, 3000);
});

test('what a bill does not explain still counts, once, and is marked', () => {
  const data = report({
    leumi: [['2026-03-02', '2026-03-02', -10, MAX], ['2026-04-02', '2026-04-02', -11, MAX],
      ['2026-05-02', '2026-05-02', -50, MAX], ['2026-06-02', '2026-06-02', -9, MAX]],
    max: [['2026-02-10', '2026-03-02', -10], ['2026-03-10', '2026-04-02', -11], ['2026-04-10', '2026-05-02', -40]],
  });
  assert.equal(data.differing.length, 1);
  assert.deepEqual(data.entries.filter(entry => !entry.itemised).map(entry => [entry.company, entry.day, entry.amount]),
    [['leumi', '2026-06-02', -900], ['max', '2026-04-10', -1000]]);
  assert.equal(summarise('all', data.entries).spent, 8000);
});

test('loans, savings and transfers are moved, not spent', () => {
  const data = report({ leumi: [['2026-05-01', '2026-05-01', 100], ['2026-05-03', '2026-05-03', -7],
    ['2026-05-04', '2026-05-04', -60, { description: 'פרעון הלוואה' }], ['2026-05-05', '2026-05-05', -5, { description: 'Savings' }]] });
  const [may] = months(data, 'purchase');
  assert.deepEqual([may!.spent, may!.moved, may!.income], [700, 6500, 10000]);
  assert.deepEqual([...may!.byAccount.values()], [700]);
});

test('a usual month is the middle of whole months before it, and needs three', () => {
  const spend = (month: number, amount: number): Row => [`2026-0${month}-02`, `2026-0${month}-02`, -amount];
  const data = report({ leumi: [spend(1, 999), spend(2, 10), spend(3, 30), spend(4, 20), spend(5, 500)] });
  const all = months(data, 'purchase');
  assert.deepEqual([3, 4, 5].map(index => usualSpent(all, index, data)), [null, 2000, 2500]);
});

test('a later instalment counts when it is billed, not when it was bought', () => {
  const data = report({ max: [['2026-01-10', '2026-06-02', -5], ['2026-05-28', '2026-07-02', -6]] });
  assert.deepEqual(data.entries.map(entry => monthOf(entry, 'purchase')).sort(), ['2026-05', '2026-06']);
});

test('a numbered payment counts by its number, however soon it is billed', () => {
  const plan = (day: string, billed: string, memo: string): Row => [day, billed, -5, { memo }];
  const month = (row: Row) => monthOf(report({ cal: [row] }).entries[0]!, 'purchase');
  assert.equal(month(plan('2026-05-02', '2026-05-10', '1 מתוך 7 - סכום העסקה ₪35.00')), '2026-05');
  assert.equal(month(plan('2026-05-02', '2026-06-10', '2 מתוך 7 - סכום העסקה ₪35.00')), '2026-06');
  assert.equal(month(plan('2026-05-28', '2026-06-02', 'תשלום 2 מתוך 3')), '2026-06');
  assert.equal(month(plan('2026-03-28', '2026-06-02', 'תשלום 1 מתוך 3')), '2026-03');
  for (const memo of ['', '9 מתוך 7', '0 מתוך 7', '1 מתוך 1', 'הנחה 2 מתוך 3']) {
    assert.equal(month(plan('2026-05-28', '2026-06-02', memo)), '2026-05', memo);
  }
});

test('work-paid amounts are kept apart, and only on rows with the work note', () => {
  const data = report({ cal: [
    ['2026-06-01', '2026-07-02', -20, { originalAmount: -100, memo: 'שולם מתקציב' }],
    ['2026-06-02', '2026-07-02', -20, { originalAmount: -100 }],
  ] });
  const all = summarise('all', data.entries);
  assert.deepEqual([all.spent, all.workPaid], [4000, 8000]);
});

test("the card company's own figure is shown only when it differs", () => {
  const rows: Row[] = [['2026-06-01', '2026-07-02', -20]];
  assert.equal(report({ max: rows }, -20).upcoming[0]!.companySays, undefined);
  assert.equal(report({ max: rows }, -25).upcoming[0]!.companySays, -2500);
});

test('demo data works on any date, and all its money is accounted for', () => {
  for (const day of ['2026-01-01', '2026-02-28', '2026-07-15', '2026-12-31']) {
    const db = demoDb(new Date(`${day}T10:00:00Z`));
    const data = loadReport(db, new Date(`${day}T10:00:00Z`));
    const all = summarise('all', data.entries);
    const bank = Number(db.prepare(
      "SELECT sum(t.amount) AS n FROM transactions t JOIN accounts a ON a.id = t.account_id JOIN logins l ON l.id = a.login_id WHERE l.company = 'leumi'").get()!.n);
    const unpaid = data.upcoming.reduce((sum, bill) => sum + bill.total, 0);
    assert.equal(all.income - all.spent - all.moved, bank + unpaid, day);
  }
});

test('two Leumi logins add up, and a joint account they share counts once', () => {
  const rows: Row[] = [['2026-05-01', '2026-05-01', 100], ['2026-05-03', '2026-05-03', -7]];
  const both = report({ leumi: rows, 'leumi-spouse': rows }, 50);
  assert.deepEqual([both.accounts.length, both.bank!.amount, summarise('all', both.entries).income], [2, 10000, 20000]);
  const joint = report({ leumi: rows, 'leumi-spouse': rows }, 50, () => 'SAME');
  const all = summarise('all', joint.entries);
  assert.deepEqual([joint.accounts.length, joint.bank!.amount, all.income, all.spent], [1, 5000, 10000, 700]);
  // Cards are known only by four digits, so equal ones are still separate cards.
  const cards = report({ max: rows, 'max-spouse': rows }, undefined, () => '1234');
  assert.equal(cards.accounts.length, 2);
  assert.equal(cards.entries.length, 4);
});

test('a card-only household sees every month of its cards', () => {
  const data = report({ max: [['2025-09-01', '2026-04-02', -5], ['2026-04-20', '2026-05-02', -6], ['2026-06-10', '2026-07-02', -8]] });
  assert.deepEqual([data.hasBank, data.bank, data.from], [false, null, '2026-04-02']);
  assert.deepEqual(months(data, 'purchase').map(month => month.spent), [1100, 0, 800]);
  assert.deepEqual(data.upcoming.map(bill => bill.day), ['2026-07-02']);
});
