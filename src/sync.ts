import { parseArgs } from 'node:util';
import { openDb } from './db.ts';
import { addEnvLogins, findLogin, listLogins } from './logins.ts';
import { syncAll } from './syncAll.ts';

// npm run sync                    every login in .env
// npm run sync -- max --force     only the named ones, even if already synced today
const { values, positionals } = parseArgs({
  options: { force: { type: 'boolean', default: false } }, allowPositionals: true,
});
const db = openDb();
addEnvLogins(db, process.env);
const logins = listLogins(db);
const unknown = positionals.filter(name => !findLogin(logins, name));
if (unknown.length > 0) {
  console.error(`Unknown login: ${unknown.join(', ')}`);
  process.exitCode = 1;
} else {
  const named = new Set(positionals.map(name => findLogin(logins, name)));
  const chosen = logins.filter(login => named.size === 0 || named.has(login));
  process.exitCode = await syncAll(db, chosen, process.env, values.force);
}
