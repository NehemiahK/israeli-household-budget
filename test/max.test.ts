import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { israelDay, openDb, saveAccounts, type Txn } from '../src/db.ts';
import { addLogin } from '../src/logins.ts';
import { finishRun, startRun } from '../src/runs.ts';
import { fetchAccounts } from '../src/sources.ts';

const credentials = { username: 'user', password: 'pass' };
const dayAt = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const day = dayAt(-2);

/** Stands in for max.co.il; no request leaves the machine. */
function fakeMax(loginStatus: number) {
  const row = (arn: string, amount: number, extra = {}) => ({
    shortCardNumber: '4321', arn, merchantName: 'Shop', purchaseDate: `${day}T00:00:00`,
    originalCurrency: 'ILS', actualPaymentAmount: amount, originalAmount: amount,
    paymentDate: `${dayAt(9)}T00:00:00`, comments: '', ...extra,
  });
  const month = `${day.slice(0, 4)}-${Number(day.slice(5, 7))}-01`;
  return mock.method(globalThis, 'fetch', async (input: string | URL | Request) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.origin, 'https://www.max.co.il');
    if (url.pathname.endsWith('/clientcontext')) return Response.json({});
    if (url.pathname.endsWith('/login')) return Response.json({ Result: { LoginStatus: loginStatus } });
    if (url.pathname.endsWith('/getHomePageData')) {
      return Response.json({ Result: { UserCards: { Cards: [
        { Last4Digits: '4321', CycleSummary: [{ Currency: 376, TotalDebitSum: 150.5 }] },
      ] } } });
    }
    const filter = JSON.parse(url.searchParams.get('filterData')!);
    return Response.json({ result: {
      transactions: filter.date === month ? [
        row('a', 100, { categoryId: 20 }), row('b', -20),
        row('c', 50, { purchaseDate: `${dayAt(-200)}T00:00:00`, comments: 'תשלום 3 מתוך 12' }),
        row('d', 70, { purchaseDate: `${dayAt(-200)}T00:00:00` }),
      ] : [],
    } });
  });
}

test('Max purchases and the amount owed are negative; refunds are positive', async t => {
  const fake = fakeMax(0);
  t.after(() => fake.mock.restore());
  const accounts = await fetchAccounts('max', credentials, new Date(Date.now() - 10 * 86_400_000));
  assert.deepEqual(accounts.map(a => [a.accountNumber, a.balance, a.currency]), [['4321', -150.5, 'ILS']]);
  assert.deepEqual(accounts[0]!.txns.map(x => x.chargedAmount).sort((a, b) => a - b), [-100, -50, 20]);
  assert.deepEqual(new Map(accounts[0]!.txns.map(x => [x.chargedAmount, x.category])),
    new Map([[-100, 'מסעדות, קפה וברים'], [20, undefined], [-50, undefined]]));
  // The old purchase is kept only for the instalment billed now.
  const instalment = accounts[0]!.txns.find(x => x.installments)!;
  assert.deepEqual(instalment.installments, { number: 3, total: 12 });
  assert.ok(accounts[0]!.txns.every(x => israelDay(x.processedDate) === dayAt(9)));
});

test('a rejected Max password is reported as such', async t => {
  const fake = fakeMax(4);
  t.after(() => fake.mock.restore());
  await assert.rejects(fetchAccounts('max', credentials, new Date()), /INVALID_PASSWORD/);
});

test('a later instalment is added, not merged into an earlier one', () => {
  const db = openDb(':memory:');
  const id = addLogin(db, { company: 'max', name: 'max' });
  const pay = (number: number): Txn => ({
    date: '2026-06-01', processedDate: `2026-0${6 + number}-10`, originalAmount: -300,
    originalCurrency: 'ILS', chargedAmount: -100, description: 'Sofa', status: 'completed',
    installments: { number, total: 3 },
  });
  for (const number of [1, 2]) {
    const start = startRun(db, { id, name: 'max' }, true);
    assert.ok('runId' in start);
    saveAccounts(db, id, start.runId, start.from,
      [{ accountNumber: '4321', currency: 'ILS', txns: [pay(number)] }]);
    finishRun(db, start.runId);
  }
  assert.equal(db.prepare('SELECT count(*) AS n FROM transactions').get()!.n, 2);
});
