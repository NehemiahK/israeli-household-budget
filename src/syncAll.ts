import type { DatabaseSync } from 'node:sqlite';
import { saveAccounts } from './db.ts';
import { envNames, type Login } from './logins.ts';
import { finishRun, startRun } from './runs.ts';
import { fetchAccounts, type Credentials, type FetchAccounts } from './sources.ts';

/** Syncs one login. Returns false when it needs attention. */
export async function syncLogin(
  db: DatabaseSync, login: Login, credentials: Credentials, force: boolean, fetch: FetchAccounts,
  now = new Date(),
): Promise<boolean> {
  const { id, company, name } = login;
  const start = startRun(db, login, force, now);
  if ('skip' in start) {
    console.log(`${name}: ${start.skip}`);
    return !start.blocked;
  }
  try {
    const accounts = await fetch(company, credentials, start.from);
    const saved = saveAccounts(db, id, start.runId, start.from, accounts);
    finishRun(db, start.runId);
    console.log(`${name}: ok`, saved);
    return true;
  } catch (error) {
    // Bank details must never reach the database or a log, even inside an error.
    const message = Object.values(credentials).filter(Boolean).reduce(
      (text, secret) => text.replaceAll(secret, '***'), error instanceof Error ? error.message : 'unknown error');
    finishRun(db, start.runId, message);
    console.error(`${name}: sync failed: ${message}`);
    return false;
  }
}

/**
 * Syncs every login set up in `.env` in turn; one failing does not stop the rest.
 * A paused login is never used, even when forced.
 * Returns the process exit code: 0 only when no login needs attention.
 */
export async function syncAll(
  db: DatabaseSync, logins: readonly Login[], env: NodeJS.ProcessEnv, force: boolean,
  fetch: FetchAccounts = fetchAccounts,
): Promise<number> {
  let configured = 0;
  let healthy = true;
  for (const login of logins) {
    if (login.envPrefix === null) continue;
    const names = envNames(login.envPrefix);
    const { [names.username]: username, [names.password]: password } = env;
    if (!username && !password) continue;
    configured += 1;
    if (login.paused) {
      console.log(`${login.name}: paused`);
    } else if (!username || !password) {
      console.error(`${login.name}: set ${username ? names.password : names.username} in .env`);
      healthy = false;
    } else if (!await syncLogin(db, login, { username, password }, force, fetch)) {
      healthy = false;
    }
  }
  if (configured === 0) console.error('No accounts are set up; see .env.example');
  return configured > 0 && healthy ? 0 : 1;
}
