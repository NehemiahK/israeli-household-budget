import type { DatabaseSync } from 'node:sqlite';
import { LEDGER, matchBills, type Bill } from './bills.ts';
import { categoriser, UNCATEGORISED, type Source } from './categories.ts';
import { israelDay } from './db.ts';
import { listLogins, type Company, type Login } from './logins.ts';

/** Count a purchase in the month it was made, or in the month its card bill was due. */
export type Basis = 'purchase' | 'bill';
export type Kind = 'spending' | 'income' | 'card payment' | 'other currency';

/** One line of the budget. Amounts are in agorot; money out is negative. */
export interface Entry {
  /** The transaction's own id; null for a bill difference, which is worked out here. */
  id: number | null;
  day: string;
  billDay: string;
  company: Company;
  accountId: number;
  description: string;
  memo: string;
  amount: number;
  currency: string;
  /** What work paid on top of `amount`, as a positive number. */
  workPaid: number;
  kind: Kind;
  /** False for the part of a card payment that no saved purchase explains. */
  itemised: boolean;
  /** Only spending has one; empty for anything else. */
  category: string;
  categorySource: Source;
}

export interface Account { id: number; login: Login; number: string }
export interface Upcoming extends Bill {
  /** The card company's own figure, when it is not the sum of the saved purchases. */
  companySays?: number;
}
export interface Sync { login: Login; status: string; at: string; lastOk: string | null }

export interface Report {
  today: string;
  /** The first day a bank account covers, as card rows can be older. With no bank, the first card day. */
  from: string;
  entries: Entry[];
  logins: Login[];
  accounts: Account[];
  /** False for a household with only cards here: there is no income or balance to show. */
  hasBank: boolean;
  bank: { amount: number; day: string } | null;
  upcoming: Upcoming[];
  differing: Bill[];
  syncs: Sync[];
}

/** Which payment of a plan this is, from the card company's note: `2 מתוך 7` is payment 2 of 7. */
export function instalmentOf({ memo }: Pick<Entry, 'memo'>): { number: number; total: number } | null {
  const [, number, total] = (/(?:^|תשלום )(\d{1,3}) מתוך (\d{1,3})(?!\d)/.exec(memo) ?? []).map(Number);
  return number && total && total > 1 && number <= total ? { number, total } : null;
}

/** An instalment keeps its original purchase date. With no note, a long gap means a later payment. */
const INSTALMENT_GAP_DAYS = 45;
const WORK_NOTE = 'מתקציב';
const gapDays = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 86_400_000;

export function loadReport(db: DatabaseSync, now = new Date()): Report {
  const { bills, cardPayments, unexplained } = matchBills(db, now);
  const missing = new Set(unexplained);
  const logins = listLogins(db);
  const login = (id: unknown) => logins.find(item => item.id === id)!;
  const accounts = db.prepare(`${LEDGER} SELECT id, login_id, number FROM owned WHERE id = main_id ORDER BY id`)
    .all().map((row): Account => ({ id: Number(row.id), login: login(row.login_id), number: String(row.number) }));
  const rows = db.prepare(
    `${LEDGER} SELECT id, day, processed_day AS billDay, company, account_id AS accountId, description,
       coalesce(memo, '') AS memo, amount, currency, original_amount AS original,
       bank_category AS bankCategory, category AS chosenCategory
     FROM ledger ORDER BY id`,
  ).all() as unknown as (Omit<Entry, 'workPaid' | 'kind' | 'itemised' | 'category' | 'categorySource'> &
    { id: number; original: number; bankCategory: string | null; chosenCategory: string | null })[];
  const categorise = categoriser(db, rows);

  const entries = rows.map(({ original, bankCategory, chosenCategory, ...row }): Entry => {
    const { id } = row;
    const kind: Kind = row.currency !== 'ILS' ? 'other currency'
      : row.company !== 'leumi' ? 'spending'
        // A card payment with no bill here is the only trace of that spending, so it counts.
        : cardPayments.has(id) && !missing.has(id) ? 'card payment'
          : row.amount > 0 && !missing.has(id) ? 'income' : 'spending';
    const workPaid = row.memo.includes(WORK_NOTE) ? Math.max(0, row.amount - original) : 0;
    const { category, source } = kind === 'spending'
      ? categorise({ description: row.description, bankCategory, chosenCategory }) : { category: '', source: 'none' as const };
    return { ...row, kind, workPaid, itemised: !missing.has(id), category, categorySource: source };
  });

  const differing = bills.filter(bill => bill.state === 'differs');
  for (const bill of differing) {
    const days = rows.filter(row => row.accountId === bill.accountId && row.billDay === bill.day)
      .map(row => row.day).sort();
    entries.push({
      id: null, category: UNCATEGORISED, categorySource: 'none',
      company: accounts.find(account => account.id === bill.accountId)!.login.company,
      day: days.at(-1)!, billDay: bill.day, accountId: bill.accountId,
      description: 'Bill difference with no details', memo: '', amount: bill.difference!,
      currency: bill.currency, workPaid: 0, kind: 'spending', itemised: false,
    });
  }
  entries.sort((a, b) => b.day.localeCompare(a.day) || b.billDay.localeCompare(a.billDay));

  const balances = new Map(db.prepare(
    `${LEDGER} SELECT o.main_id AS id, b.amount, max(b.day) AS day
     FROM balances b JOIN owned o ON o.id = b.account_id GROUP BY o.main_id`)
    .all().map(row => [Number(row.id), { amount: Number(row.amount), day: String(row.day) }]));
  const upcoming = bills.filter(bill => bill.state === 'not paid yet').map((bill, _, all): Upcoming => {
    const said = balances.get(bill.accountId)?.amount;
    const only = all.filter(other => other.accountId === bill.accountId).length === 1;
    return { ...bill, companySays: only && said !== undefined && said !== bill.total ? said : undefined };
  });

  const leumi = accounts.filter(account => account.login.company === 'leumi' && balances.has(account.id))
    .map(account => balances.get(account.id)!);
  const syncs = db.prepare(
    `SELECT login_id, status, started_at AS at, (SELECT max(started_at) FROM sync_runs o
       WHERE o.login_id = r.login_id AND o.status = 'ok') AS lastOk
     FROM sync_runs r WHERE id = (SELECT max(id) FROM sync_runs n WHERE n.login_id = r.login_id)
     ORDER BY login_id`).all()
    .map(({ login_id: id, ...row }) => ({ ...row, login: login(id) }) as unknown as Sync);
  const today = israelDay(now);
  return {
    today, entries, logins, accounts, upcoming, differing, syncs,
    hasBank: logins.some(item => item.company === 'leumi'),
    from: rows.filter(row => row.company === 'leumi').map(row => row.day).sort()[0]
      ?? entries.map(entry => dayOf(entry, 'purchase')).sort()[0] ?? today,
    bank: leumi.length === 0 ? null : {
      amount: leumi.reduce((sum, balance) => sum + balance.amount, 0),
      day: leumi.map(balance => balance.day).sort()[0]!,
    },
  };
}

/** True for the second payment of a plan onwards: it counts when it is billed. */
export function isLaterPayment(entry: Entry): boolean {
  const payment = instalmentOf(entry);
  return payment ? payment.number > 1 : gapDays(entry.day, entry.billDay) > INSTALMENT_GAP_DAYS;
}

const dayOf = (entry: Entry, basis: Basis): string =>
  basis === 'bill' || isLaterPayment(entry) ? entry.billDay : entry.day;

/** The month (`YYYY-MM`) an entry counts in. */
export const monthOf = (entry: Entry, basis: Basis): string => dayOf(entry, basis).slice(0, 7);

export interface Month {
  month: string;
  /** Positive: money spent, less refunds. */
  spent: number;
  income: number;
  workPaid: number;
  byAccount: Map<number, number>;
  byCategory: Map<string, number>;
}

export function summarise(month: string, entries: readonly Entry[]): Month {
  const result: Month = {
    month, spent: 0, income: 0, workPaid: 0, byAccount: new Map(), byCategory: new Map(),
  };
  for (const entry of entries) {
    if (entry.kind === 'income') result.income += entry.amount;
    if (entry.kind !== 'spending') continue;
    result.spent -= entry.amount;
    result.workPaid += entry.workPaid;
    result.byAccount.set(entry.accountId, (result.byAccount.get(entry.accountId) ?? 0) - entry.amount);
    result.byCategory.set(entry.category, (result.byCategory.get(entry.category) ?? 0) - entry.amount);
  }
  return result;
}

/** Every month the report covers, oldest first, up to today. */
export function months(report: Report, basis: Basis): Month[] {
  const grouped = Map.groupBy(report.entries, entry => monthOf(entry, basis));
  const result: Month[] = [];
  const last = report.today.slice(0, 7);
  for (let month = report.from.slice(0, 7); month <= last; month = addMonths(month, 1)) {
    result.push(summarise(month, grouped.get(month) ?? []));
  }
  return result;
}

export function addMonths(month: string, count: number): string {
  const [year, number] = month.split('-').map(Number);
  return new Date(Date.UTC(year!, number! - 1 + count, 1)).toISOString().slice(0, 7);
}
