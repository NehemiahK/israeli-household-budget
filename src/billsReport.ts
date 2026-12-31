import { matchBills } from './bills.ts';
import { openDb, readDb } from './db.ts';

// npm run bills                 the app's own database
// npm run bills -- <file>       another copy, such as a backup, which is not changed
// Dates, counts and results only: no amounts, descriptions or account numbers.
const file = process.argv[2];
const db = file ? readDb(file) : openDb();
const names = new Map(db.prepare('SELECT a.id, l.name FROM accounts a JOIN logins l ON l.id = a.login_id')
  .all().map(row => [row.id, row.name]));
const { bills, cardPayments, unexplained } = matchBills(db);
console.table(bills.map(({ day, accountId, transactions, state }) =>
  ({ bill: day, login: names.get(accountId), account: accountId, transactions, state })));
console.log(`${cardPayments.size} bank payments are card bills; ${unexplained.length} of them have no bill here`);
