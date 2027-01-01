import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { fetchAccounts } from '../src/sources.ts';

const credentials = { username: 'user', password: 'pass' };
const DAY_MS = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY_MS).toISOString().slice(0, 10);
const bought = day(-2);
const billed = day(5);

/** Stands in for Cal's API; no request leaves the machine. */
function fakeCal(loginStatus: number, framesStatus = 1) {
  const row = (trnIntId: string, trnAmt: number, curPaymentNum = 0, branchCodeDesc = '') => ({
    branchCodeDesc,
    trnIntId, trnAmt, amtBeforeConvAndIndex: trnAmt, merchantName: 'Shop',
    trnPurchaseDate: `${bought}T12:00:00`, debCrdDate: `${billed}T00:00:00`,
    trnCurrencySymbol: '₪', debCrdCurrencySymbol: '₪', trnTypeCode: curPaymentNum ? '8' : '5',
    numOfPayments: curPaymentNum ? 3 : 0, curPaymentNum, refundInd: trnAmt < 0,
  });
  return mock.method(globalThis, 'fetch', async (input: string | URL | Request, init?: RequestInit) => {
    const request = new Request(input, init);
    const { origin, pathname } = new URL(request.url);
    assert.equal(origin, 'https://api-cc.cal-online.co.il');
    const reply = (result: unknown, statusCode = 1) => Response.json({ statusCode, result });
    if (pathname.includes('/api/login/')) {
      return reply(loginStatus === 1 ? { calConnectToken: 'token', hash: 'hash' } : null, loginStatus);
    }
    if (pathname.endsWith('/account/init')) {
      return reply({ cards: [{ cardUniqueId: 'id-1', last4Digits: '4321' }] });
    }
    if (pathname.endsWith('/GetTotalFrameStatus')) {
      return reply({ calIssuedCards: { accountLevelFrames: [
        { cardUniqueId: 'id-1', nextTotalDebit: 150.5 }] } }, framesStatus);
    }
    const { month, year } = await request.json() as { month: string; year: string };
    const match = Number(month) === Number(billed.slice(5, 7)) && year === billed.slice(0, 4);
    return reply({ bankAccounts: [{ debitDates: [{
      transactions: match ? [row('a', 100, 0, 'מסעדות'), row('b', -20), row('c', 50, 2)] : [] }] }] });
  });
}

test('Cal signs, billing date and instalment number are kept', async t => {
  const fake = fakeCal(1);
  t.after(() => fake.mock.restore());
  const [account] = await fetchAccounts('cal', credentials, new Date(Date.now() - 10 * DAY_MS));
  assert.deepEqual([account!.accountNumber, account!.balance, account!.currency], ['4321', -150.5, 'ILS']);
  const byId = new Map(account!.txns.map(txn => [String(txn.identifier), txn]));
  assert.deepEqual(['a', 'b', 'c'].map(id => byId.get(id)?.chargedAmount), [-100, 20, -50]);
  assert.deepEqual(['a', 'b'].map(id => byId.get(id)!.category), ['מסעדות', undefined]);
  assert.equal(byId.get('a')!.installments, undefined);
  assert.equal(byId.get('c')!.installments?.number, 2);
  assert.notEqual(byId.get('a')!.processedDate, byId.get('a')!.date);
});

test('an unknown Cal balance is left out, not saved as zero', async t => {
  const fake = fakeCal(1, 5);
  t.after(() => fake.mock.restore());
  const [account] = await fetchAccounts('cal', credentials, new Date(Date.now() - 10 * DAY_MS));
  assert.equal(account!.balance, undefined);
  assert.equal(account!.txns.length, 3);
});

test('a rejected Cal password is reported as such', async t => {
  const fake = fakeCal(4);
  t.after(() => fake.mock.restore());
  await assert.rejects(fetchAccounts('cal', credentials, new Date()), /INVALID_PASSWORD/);
});
