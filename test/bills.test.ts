import assert from 'node:assert/strict';
import { test } from 'node:test';
import { matchBills } from '../src/bills.ts';
import { openDb, saveAccounts, type Txn } from '../src/db.ts';
import { addLogin, type Company } from '../src/logins.ts';

type Row = [day: string, amount: number, description?: string];
const FROM = new Date('2026-01-01T00:00:00Z');

/** A database where each login was last synced on 20 June 2026, or on the day given for it. */
function setup(sources: Record<string, Record<string, Row[]>>, synced: Record<string, string> = {}) {
  const db = openDb(':memory:');
  for (const [bank, cards] of Object.entries(sources)) {
    const login = addLogin(db, { company: bank.split('-')[0] as Company, name: bank });
    const run = Number(db.prepare("INSERT INTO sync_runs (login_id, started_at, status) VALUES (?, ?, 'ok')")
      .run(login, `${synced[bank] ?? '2026-06-20'}T09:00:00Z`).lastInsertRowid);
    saveAccounts(db, login, run, FROM, Object.entries(cards).map(([accountNumber, rows]) => ({
      accountNumber, currency: 'ILS',
      txns: rows.map(([day, amount, description = 'Shop'], i): Txn => ({
        identifier: i, date: `${day}T09:00:00Z`, processedDate: `${day}T09:00:00Z`,
        originalAmount: amount, originalCurrency: 'ILS', chargedAmount: amount, description,
        status: 'completed',
      })),
    })));
  }
  const result = matchBills(db, new Date('2026-06-20T09:00:00Z'));
  const names = new Map(db.prepare('SELECT a.id, l.name FROM accounts a JOIN logins l ON l.id = a.login_id')
    .all().map(row => [row.id, row.name]));
  const text = (id?: number) => id === undefined ? undefined
    : db.prepare('SELECT day, amount FROM transactions WHERE id = ?').get(id);
  return {
    ...result, text,
    states: result.bills.map(bill => `${bill.day} ${names.get(bill.accountId)} ${bill.state}`),
  };
}

test('a bill is paid by one payment with the same total', () => {
  const { states, cardPayments, unexplained } = setup({
    leumi: { A: [['2026-05-02', -30, 'MAX'], ['2026-05-02', -30, 'MAX'], ['2026-05-02', -7, 'Rent']] },
    max: { 1: [['2026-05-02', -10], ['2026-05-02', -20]] },
    'max-spouse': { 2: [['2026-05-02', -30]] },
  });
  assert.deepEqual(states, ['2026-05-02 max paid', '2026-05-02 max-spouse paid']);
  assert.equal(cardPayments.size, 2);
  assert.deepEqual(unexplained, []);
});

test('a refund bill and a payment delayed by a weekend still match', () => {
  const { states } = setup({
    leumi: { A: [['2026-05-05', 12, 'MAX'], ['2026-06-02', -9, 'MAX']] },
    max: { 1: [['2026-05-02', 12], ['2026-06-02', -9]] },
  });
  assert.deepEqual(states, ['2026-05-02 max paid', '2026-06-02 max paid']);
});

test('a bill with missing rows takes the leftover payment of its own company', () => {
  const { bills, states, unexplained, text } = setup({
    leumi: { A: [
      ['2026-03-02', -10, 'MAX'], ['2026-04-02', -11, 'MAX'], ['2026-05-02', -50, 'MAX'],
      ['2026-03-02', -20, 'CAL'], ['2026-04-02', -21, 'CAL'], ['2026-05-02', -41, 'CAL'],
    ] },
    max: { 1: [['2026-03-02', -10], ['2026-04-02', -11], ['2026-05-02', -40]] },
    cal: { 2: [['2026-03-02', -20], ['2026-04-02', -21]] },
  });
  assert.equal(states.at(-1), '2026-05-02 max differs');
  assert.equal(bills.at(-1)!.difference, -1000);
  // Cal has no bill that day: its card is not connected, so the payment stays visible.
  assert.deepEqual(unexplained.map(text).map(row => row!.amount), [-4100]);
});

test('an ordinary bank transaction is never guessed to be a card bill', () => {
  const { states, cardPayments } = setup({
    leumi: { A: [['2026-05-02', -39, 'Rent']] }, max: { 1: [['2026-05-02', -40]] },
  });
  assert.deepEqual(states, ['2026-05-02 max no payment']);
  assert.equal(cardPayments.size, 0);
});

test('with equal amounts, a known card payment wins over another transaction', () => {
  const { bills, text, unexplained } = setup({
    leumi: { A: [['2026-04-02', -11, 'MAX'], ['2026-05-02', -40, 'Rent'], ['2026-05-03', -40, 'MAX']] },
    max: { 1: [['2026-04-02', -11], ['2026-05-02', -40]] },
  });
  assert.equal(text(bills[1]!.paymentId)!.day, '2026-05-03');
  assert.deepEqual(unexplained, []);
});

test('bills with nothing due or not yet due are not reported as unpaid', () => {
  const { states } = setup({
    leumi: { A: [['2026-01-05', -1, 'Rent']] },
    cal: { 1: [['2026-05-02', 0], ['2026-06-19', -5], ['2026-07-02', -5]] },
  });
  assert.deepEqual(states, [
    '2026-05-02 cal nothing due', '2026-06-19 cal not paid yet', '2026-07-02 cal not paid yet']);
});

test('cards can be paid from different Leumi logins', () => {
  const { states, unexplained } = setup({
    leumi: { A: [['2026-04-02', -10, 'MAX'], ['2026-05-02', -11, 'MAX']] },
    'leumi-joint': { B: [['2026-04-02', -20, 'MAX'], ['2026-05-02', -29, 'MAX']] },
    max: { 1: [['2026-04-02', -10], ['2026-05-02', -11]] },
    'max-spouse': { 2: [['2026-04-02', -20], ['2026-05-02', -25]] },
  });
  assert.deepEqual(states, ['2026-04-02 max paid', '2026-04-02 max-spouse paid',
    '2026-05-02 max paid', '2026-05-02 max-spouse differs']);
  assert.deepEqual(unexplained, []);
});

test('a bill waits for the Leumi login that pays that card, not for the other one', () => {
  const { states } = setup({
    leumi: { A: [['2026-04-02', -10, 'MAX'], ['2026-04-03', -11, 'MAX']] },
    'leumi-old': { B: [['2026-04-02', -20, 'CAL']] },
    max: { 1: [['2026-04-02', -10], ['2026-04-03', -11], ['2026-06-02', -12]] },
    cal: { 2: [['2026-04-02', -20], ['2026-06-02', -21]] },
    'cal-new': { 3: [['2026-06-02', -5]] },
  }, { 'leumi-old': '2026-05-01' });
  assert.deepEqual(states.slice(3), [
    '2026-06-02 max no payment', '2026-06-02 cal not paid yet', '2026-06-02 cal-new not paid yet']);
});

test('a joint account fetched by two Leumi logins pays each bill once', () => {
  const rows: Row[] = [['2026-04-02', -10, 'MAX'], ['2026-05-02', -11, 'MAX']];
  const { cardPayments, unexplained } = setup({
    leumi: { A: rows }, 'leumi-spouse': { A: rows },
    max: { 1: [['2026-04-02', -10], ['2026-05-02', -11]] },
  });
  assert.equal(cardPayments.size, 2);
  assert.deepEqual(unexplained, []);
});

test('with no bank account, past bills are not checked and later ones are still to pay', () => {
  const { states, cardPayments } = setup({ max: { 1: [['2026-05-02', -10], ['2026-07-02', -11]] } });
  assert.deepEqual(states, ['2026-05-02 max not checked', '2026-07-02 max not paid yet']);
  assert.equal(cardPayments.size, 0);
});
