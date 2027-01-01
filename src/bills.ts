import type { DatabaseSync } from 'node:sqlite';
import { israelDay } from './db.ts';

const DAY_MS = 86_400_000;
/** A payment may land a few days after the bill, over a weekend or holiday. */
const MAX_DAYS_APART = 3;
/** One equal amount can be chance; a description seen this often is a card company's. */
const MIN_LABEL_MATCHES = 2;

/**
 * - `paid`: one bank payment has exactly this total.
 * - `differs`: the card company's payment that day has another total, so rows are missing.
 * - `nothing due`: the rows add up to zero, so there is no payment to find.
 * - `not paid yet`: the bank has not been synced since the bill came due.
 * - `no payment`: the bill came due, and nothing matches it.
 * - `not checked`: the bill came due, and there is no bank account here to look in.
 */
export type BillState = 'paid' | 'differs' | 'nothing due' | 'not paid yet' | 'no payment' | 'not checked';

/**
 * Two logins can fetch the same joint Leumi account, which must count once. So `owned`
 * gives each account the one it is counted under, and `ledger` holds each row once.
 * Cards are never joined up: they are known only by four digits, which can be equal.
 */
export const LEDGER = `WITH
  numbered AS (SELECT a.id, a.number, a.login_id, l.company, l.paused
    FROM accounts a JOIN logins l ON l.id = a.login_id),
  owned AS (SELECT n.*, CASE WHEN n.company = 'leumi' THEN
      (SELECT min(o.id) FROM numbered o WHERE o.company = 'leumi' AND o.number = n.number)
    ELSE n.id END AS main_id FROM numbered n),
  ledger AS (SELECT min(t.id) AS id, o.main_id AS account_id, o.company, t.day, t.processed_day,
      t.amount, t.currency, t.original_amount, t.description, t.memo,
      t.bank_category, t.category
    FROM transactions t JOIN owned o ON o.id = t.account_id
    GROUP BY o.main_id, t.fingerprint, t.occurrence)`;

export interface Bill {
  accountId: number;
  day: string;
  currency: string;
  transactions: number;
  total: number;
  state: BillState;
  /** The bank transaction that paid it. */
  paymentId?: number;
  /** Payment minus total: what the card rows do not explain. */
  difference?: number;
}

export interface BillMatches {
  bills: Bill[];
  /**
   * Every bank transaction that pays a card bill. Leave these out when adding up
   * spending, because the purchases themselves are already counted.
   */
  cardPayments: Set<number>;
  /** Card payments with no bill here, such as a card that is not connected. */
  unexplained: number[];
}

interface Payment { id: number; accountId: number; day: string; amount: number; currency: string; description: string }

const daysApart = (a: string, b: string) => Math.abs(Date.parse(a) - Date.parse(b)) / DAY_MS;

/** Pairs each card bill with the bank payment that settled it. Reads only. */
export function matchBills(db: DatabaseSync, now = new Date()): BillMatches {
  // Every login at one company is paid with the same description, so match by company.
  const companies = new Map(db.prepare(
    'SELECT a.id, l.company FROM accounts a JOIN logins l ON l.id = a.login_id')
    .all().map(row => [Number(row.id), String(row.company)]));
  const company = (bill: Bill) => companies.get(bill.accountId)!;
  const bills = db.prepare(
    `${LEDGER} SELECT account_id AS accountId, processed_day AS day, currency,
       count(*) AS transactions, sum(amount) AS total
     FROM ledger WHERE company <> 'leumi'
     GROUP BY account_id, processed_day, currency ORDER BY processed_day, account_id`,
  ).all().map(row => ({ ...row, state: 'no payment' }) as unknown as Bill);
  const payments = db.prepare(
    `${LEDGER} SELECT id, account_id AS accountId, day, amount, currency, description
     FROM ledger WHERE company = 'leumi' ORDER BY day, id`).all() as unknown as Payment[];

  const near = (bill: Bill, payment: Payment) => payment.currency === bill.currency &&
    daysApart(bill.day, payment.day) <= MAX_DAYS_APART;
  const used = new Set<number>();
  const settle = (bill: Bill, payment: Payment) => {
    used.add(payment.id);
    bill.paymentId = payment.id;
    bill.difference = payment.amount - bill.total;
    bill.state = bill.difference === 0 ? 'paid' : 'differs';
  };

  // Learn each company's payment description from the exact matches.
  const due = bills.filter(bill => bill.total !== 0);
  const exact = new Map(due.map(bill => [bill,
    payments.filter(payment => payment.amount === bill.total && near(bill, payment))]));
  const labels = new Map<string, string[]>();
  for (const [bill, found] of exact) {
    for (const label of new Set(found.map(payment => payment.description))) {
      labels.set(label, [...labels.get(label) ?? [], company(bill)]);
    }
  }
  const isCard = (payment: Payment) =>
    (labels.get(payment.description)?.length ?? 0) >= MIN_LABEL_MATCHES;

  for (const [bill, found] of exact) {
    const [best] = found.filter(payment => !used.has(payment.id)).sort((a, b) =>
      Number(isCard(b)) - Number(isCard(a)) || daysApart(bill.day, a.day) - daysApart(bill.day, b.day));
    if (best) settle(bill, best);
  }

  // What is left on both sides: same company, about the same day, closest total first.
  due.filter(bill => bill.paymentId === undefined).flatMap(bill => payments
    .filter(payment => !used.has(payment.id) && isCard(payment) && near(bill, payment) &&
      labels.get(payment.description)!.includes(company(bill)) &&
      Math.sign(payment.amount) === Math.sign(bill.total))
    .map(payment => ({ bill, payment, gap: Math.abs(payment.amount - bill.total) })))
    .sort((a, b) => a.gap - b.gap)
    .forEach(({ bill, payment }) => {
      if (bill.paymentId === undefined && !used.has(payment.id)) settle(bill, payment);
    });

  const synced = db.prepare(
    `${LEDGER} SELECT o.main_id AS id, min(o.paused) AS paused, max(r.started_at) AS at
     FROM owned o JOIN sync_runs r ON r.login_id = o.login_id
     WHERE o.company = 'leumi' AND r.status = 'ok' GROUP BY o.main_id`)
    .all().map(row => ({ id: Number(row.id), paused: row.paused === 1, day: israelDay(String(row.at)) }));
  // A card keeps being paid from the same bank account. One never paid here may be paid
  // from any, so wait for the one synced longest ago, leaving out paused logins if possible.
  const paidFrom = new Map(payments.map(payment => [payment.id, payment.accountId]));
  const payers = new Map(bills.filter(bill => bill.paymentId !== undefined)
    .map(bill => [bill.accountId, paidFrom.get(bill.paymentId!)!]));
  const active = synced.filter(account => !account.paused);
  const anyDay = (active.length > 0 ? active : synced).map(account => account.day).sort()[0];
  const today = israelDay(now);
  for (const bill of bills) {
    if (bill.total === 0) bill.state = 'nothing due';
    else if (bill.paymentId === undefined) {
      const syncedTo = synced.find(account => account.id === payers.get(bill.accountId))?.day ?? anyDay;
      if (syncedTo === undefined) bill.state = bill.day >= today ? 'not paid yet' : 'not checked';
      else if (bill.day >= syncedTo || daysApart(bill.day, syncedTo) <= MAX_DAYS_APART) bill.state = 'not paid yet';
    }
  }
  const unexplained = payments.filter(payment => isCard(payment) && !used.has(payment.id))
    .map(payment => payment.id);
  return { bills, cardPayments: new Set([...used, ...unexplained]), unexplained };
}
