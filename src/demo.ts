import type { DatabaseSync } from 'node:sqlite';
import { israelDay, openDb, saveAccounts, type Account, type Txn } from './db.ts';
import { addLogin, type Company } from './logins.ts';

/** A made-up household in memory, for trying the dashboard without real data. */
export function demoDb(now = new Date()): DatabaseSync {
  const db = openDb(':memory:');
  let seed = 7;
  const random = () => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
  const day = (monthsAgo: number, date: number) => {
    const [year, month] = israelDay(now).split('-').map(Number);
    return `${new Date(Date.UTC(year!, month! - 1 - monthsAgo, date)).toISOString().slice(0, 10)}T09:00:00Z`;
  };
  let reference = 0;
  const txn = (date: string, billed: string, amount: number, description: string, over: Partial<Txn> = {}): Txn => ({
    identifier: ++reference, date, processedDate: billed, originalAmount: amount, originalCurrency: 'ILS',
    chargedAmount: amount, description, status: 'completed', ...over,
  });
  // The card companies send their own categories, in Hebrew; the last shop has none.
  const shops: [name: string, typical: number, category: string][] = [
    ['סופר הדוגמה', 320, 'מזון ומשקאות'], ['Demo Coffee', 24, 'מסעדות'], ['מאפיית הדגמה', 38, 'מזון ומשקאות'],
    ['Example Fuel', 260, 'אנרגיה'], ['Sample Pharmacy', 95, 'רפואה ובריאות'], ['ירקות לדוגמה', 85, 'מזון ומשקאות'],
    ['Demo Books', 120, 'פנאי בילוי'], ['מסעדת הדוגמה', 210, 'מסעדות'], ['Example Streaming', 45, 'פנאי בילוי'],
    ['Sample Clothing with a rather long shop name', 280, 'אופנה'], ['Demo Corner', 60, ''],
  ];
  const cards: [bank: string, number: string, perMonth: number][] = [
    ['max', '1001', 9], ['cal', '2002', 7], ['cal', '2003', 4], ['max-spouse', '3001', 4], ['cal-spouse', '4001', 14],
  ];
  const leumi: Txn[] = [];
  const accounts = new Map<string, Account[]>();
  const round = (value: number) => Math.round(value * 100) / 100;
  for (const [bank, accountNumber, perMonth] of cards) {
    const txns: Txn[] = [];
    let owed = 0;
    for (let ago = 5; ago >= 0; ago--) {
      const billed = day(ago - 1, 2);
      const rows: Txn[] = [];
      for (let i = 0; i < perMonth; i++) {
        const date = day(ago, 1 + Math.floor(random() * 27));
        if (Date.parse(date) > now.getTime()) continue;
        const [shop, typical, sector] = shops[Math.floor(random() * shops.length)]!;
        const amount = -round(typical * (0.5 + random()));
        const category = sector;
        rows.push(accountNumber === '2003'
          ? txn(date, billed, round(amount * 0.2), shop, { originalAmount: amount, memo: 'מתקציב העבודה', category })
          : txn(date, billed, amount, shop, { category }));
      }
      if (accountNumber === '1001') rows.push(txn(day(6, 12), billed, -199.9, 'Demo Furniture',
        { originalAmount: -1199.4, installments: { number: 6 - ago, total: 6 }, memo: `תשלום ${6 - ago} מתוך 6` }));
      if (accountNumber === '3001' && ago === 2) rows.push(txn(day(2, 20), billed, 140, 'Demo Shoes refund'));
      const total = round(rows.reduce((sum, row) => sum + row.chargedAmount, 0));
      if (Date.parse(billed) <= now.getTime() && total !== 0) {
        // The oldest bill also covered purchases from before the first sync.
        leumi.push(txn(billed, billed, round(total - (ago === 5 && accountNumber === '4001' ? 210 : 0)),
          bank.startsWith('max') ? 'DEMO MAX' : 'DEMO CAL'));
      } else owed = total;
      txns.push(...rows);
    }
    // Card balances arrive the way sources.ts passes them on: money owed is negative.
    accounts.set(bank, [...accounts.get(bank) ?? [], { accountNumber, currency: 'ILS', balance: owed, txns }]);
  }
  for (let ago = 5; ago >= 0; ago--) {
    for (const [date, amount, description] of [
      [1, 14_200, 'משכורת לדוגמה'], [9, 9_800, 'Demo Salary'], [3, -5_400, 'Demo Rent'],
      [12, -round(300 + random() * 250), 'חברת החשמל לדוגמה'], [15, -400, 'Demo Savings'],
    ] as const) {
      const at = day(ago, date);
      if (Date.parse(at) <= now.getTime()) leumi.push(txn(at, at, amount, description));
    }
  }
  accounts.set('leumi', [{ accountNumber: '900-000000', currency: 'ILS', balance: 23_481.55, txns: leumi }]);
  for (const bank of ['leumi', 'max', 'max-spouse', 'cal', 'cal-spouse']) {
    const login = addLogin(db, { company: bank.split('-')[0] as Company, name: bank });
    const run = Number(db.prepare("INSERT INTO sync_runs (login_id, started_at, status) VALUES (?, ?, 'ok')")
      .run(login, now.toISOString()).lastInsertRowid);
    saveAccounts(db, login, run, new Date(day(6, 1)), accounts.get(bank)!);
  }
  return db;
}
