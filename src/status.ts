import { openDb } from './db.ts';

// Counts and dates only: no amounts, descriptions or account numbers.
const db = openDb();
console.table(db.prepare(
  `SELECT l.name AS login, r.started_at, r.status, r.error
   FROM sync_runs r JOIN logins l ON l.id = r.login_id ORDER BY r.id DESC LIMIT 5`).all());
console.table(db.prepare(
  `SELECT a.id AS account, l.name AS login, count(t.id) AS transactions, min(t.day) AS oldest,
     max(t.day) AS newest, (SELECT max(day) FROM balances b WHERE b.account_id = a.id) AS balance_day
   FROM accounts a JOIN logins l ON l.id = a.login_id LEFT JOIN transactions t ON t.account_id = a.id GROUP BY a.id`).all());
