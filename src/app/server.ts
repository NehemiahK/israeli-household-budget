import { existsSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { CATEGORIES, chooseCategory, shopKey, UNCATEGORISED } from '../categories.ts';
import { overview, problem, transactions } from '../dashboard/pages.ts';
import { FILES, HEADERS, isLocal } from '../dashboard/server.ts';
import { israelDay, openDb, transaction } from '../db.ts';
import { addLogin, COMPANIES, displayName, findLogin, listLogins, type Company, type Login } from '../logins.ts';
import type { Paths } from '../paths.ts';
import { loadReport, type Entry } from '../report.ts';
import { failuresInARow, latestRun, MAX_FAILURES } from '../runs.ts';
import type { Auth, Outcome } from './auth.ts';
import { backupBefore, listBackups, readBackup, restore } from './backups.ts';
import type { Daily } from './daily.ts';
import { categoryPage, editLoginPage, loginsPage, newLoginPage, removeLoginPage, settingsPage, setupPage, signInPage, type LoginState } from './pages.ts';
import type { Vault } from './vault.ts';

const COOKIE = 'budget_session';
export const FORM_BYTES = 64 * 1024;
const BACKUP_BYTES = 200 * 1024 * 1024;
const LATE_BACKUP_MS = 3 * 86_400_000;

type Reply = { status?: number; page?: string; to?: string; cookie?: string; download?: { name: string; body: Buffer } };
export interface AppOptions { paths: Paths; vault: Vault; auth: Auth; daily: Daily; now?: () => Date }

/** An error whose message is meant for the person using the app. */
export class Refusal extends Error {
  readonly status: number;
  constructor(message: string, status = 400) { super(message); this.status = status; }
}

export async function readBody(request: IncomingMessage, limit: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    length += chunk.length;
    if (length > limit) throw new Refusal('That is too large.', 413);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

/** Letters that are invisible or change the text direction could make one name pass for another. */
function cleanName(value: string, what = 'the login'): string {
  const name = value.replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim();
  if (!name || name.length > 40) throw new Refusal(`Give ${what} a name of up to 40 letters.`);
  return name;
}

function credentialsFrom(form: URLSearchParams) {
  const [username, password] = [form.get('username')?.trim() ?? '', form.get('password') ?? ''];
  if (!username || !password || username.length > 200 || password.length > 200) throw new Refusal('Enter both the username and the password.');
  return { username, password };
}

export function budgetApp({ paths, vault, auth, daily, now = () => new Date() }: AppOptions): Server {
  function withDb<T>(work: (db: DatabaseSync) => T): T {
    const db = openDb(paths.db);
    try { return work(db); } finally { db.close(); }
  }
  const countOf = (db: DatabaseSync, id: number) => Number(db.prepare(
    'SELECT count(*) AS n FROM transactions t JOIN accounts a ON a.id = t.account_id WHERE a.login_id = ?').get(id)!.n);
  const statesOf = (db: DatabaseSync) => listLogins(db).map((login): LoginState => ({
    login, latest: latestRun(db, login.id), failures: failuresInARow(db, login.id),
    lastOk: db.prepare("SELECT max(started_at) AS at FROM sync_runs WHERE login_id = ? AND status = 'ok'").get(login.id)!.at as string | null,
    ready: vault.readLogin(login) !== null, waiting: daily.isWaiting(login.id), transactions: countOf(db, login.id),
  }));
  function loginAt(id: string): Login {
    const login = withDb(listLogins).find(item => item.id === Number(id));
    if (!login) throw new Refusal('That login is no longer here.', 404);
    return login;
  }
  const isStopped = (login: Login) => withDb(db => failuresInARow(db, login.id)) >= MAX_FAILURES;
  /** More wrong tries could lock the account, so past the limit the person must have checked it. */
  function checkAllowed(login: Login, form: URLSearchParams): void {
    if (isStopped(login) && form.get('checked') !== 'yes') {
      throw new Refusal(`Sign in on ${COMPANIES[login.company]}’s website first, then confirm that it worked.`);
    }
  }
  function checkFree(login: Pick<Login, 'id'>): void {
    if (daily.isWaiting(login.id)) throw new Refusal('This login is syncing. Wait until it has finished.', 409);
  }
  /** Starts a sync without waiting for it; the page shows how it is going. */
  const start = (id: number, force: boolean) => void daily.sync(id, force)
    .catch(error => console.error(`Sync failed: ${error instanceof Error ? error.message : 'unknown error'}`));

  function warnings(): string[] {
    const newest = listBackups(paths)[0];
    const started = withDb(db => db.prepare('SELECT min(started_at) AS at FROM sync_runs').get()!.at);
    const since = newest?.at.getTime() ?? (started ? Date.parse(String(started)) : now().getTime());
    return [
      ...withDb(statesOf).filter(state => !state.ready && !state.login.paused)
        .map(state => `${displayName(state.login)} needs its username and password.`),
      ...(daily.backupProblem || now().getTime() - since > LATE_BACKUP_MS
        ? ['The daily backup is not working. Check that the disk is not full.'] : []),
    ];
  }

  async function get(path: string, query: URLSearchParams, message: string | undefined): Promise<Reply> {
    if (path === '/' || path === '/transactions') {
      const report = withDb(db => loadReport(db, now()));
      if (report.accounts.length === 0) return { to: report.logins.length === 0 ? '/logins/new' : '/logins' };
      return { page: path === '/' ? overview(report, query, 'app', now(), warnings()) : transactions(report, query, 'app', message) };
    }
    if (path === '/logins') return { page: loginsPage(withDb(statesOf), message) };
    if (path === '/logins/new') return { page: newLoginPage() };
    if (path === '/settings') return { page: settingsPage(listBackups(paths), message) };
    if (path === '/settings/backup') {
      await daily.backUp();
      const name = `budget-${israelDay(now())}.db`;
      const body = daily.backupProblem ? null : readBackup(paths, name);
      if (!body) throw new Refusal('The backup could not be made. Check that the disk is not full.', 500);
      return { download: { name, body } };
    }
    const [, spending] = /^\/transactions\/(\d+)$/.exec(path) ?? [];
    if (spending) {
      const { entry, used, same } = withDb(db => spendingAt(db, Number(spending)));
      return { page: categoryPage(entry, used, same, listAt(query.get('back'))) };
    }
    const [, id, remove] = /^\/logins\/(\d+)(\/remove)?$/.exec(path) ?? [];
    if (id) {
      const login = loginAt(id);
      return { page: remove ? removeLoginPage(login, withDb(db => countOf(db, login.id))) : editLoginPage(login, vault.readLogin(login) !== null, isStopped(login)) };
    }
    throw new Refusal('There is nothing at this address.', 404);
  }

  /** The list to return to, rebuilt so that it can only ever be one of our own addresses. */
  const listAt = (back: string | null) => new URLSearchParams(back ?? '').toString();

  function spendingAt(db: DatabaseSync, id: number) {
    const spending = loadReport(db, now()).entries.filter(entry => entry.kind === 'spending');
    const entry = spending.find((item): item is Entry & { id: number } => item.id === id);
    if (!entry) throw new Refusal('That transaction is no longer here.', 404);
    return { entry, used: [...new Set(spending.map(item => item.category))],
      same: spending.filter(item => item.id !== null && shopKey(item.description) === shopKey(entry.description)).length };
  }

  function changeCategory(id: number, form: URLSearchParams): Reply & { message?: string } {
    const back = listAt(form.get('back'));
    const scope = form.get('scope');
    if (scope !== 'shop' && scope !== 'one') throw new Refusal('Choose what to use the category for.');
    const typed = form.get('new')?.trim();
    const picked = typed ? cleanName(typed, 'the category') : form.get('category') ?? '';
    return withDb(db => {
      const { entry, used } = spendingAt(db, id);
      // The same name in other capitals is the same category.
      const known = [...CATEGORIES, ...used].find(name => name.toLowerCase() === picked.toLowerCase());
      if (picked && !known && !typed) throw new Refusal('Choose a category from the list.');
      if (picked.toLowerCase() === UNCATEGORISED.toLowerCase()) throw new Refusal('Choose another name for the category.');
      transaction(db, () => chooseCategory(db, entry, picked ? known ?? picked : null, scope === 'shop'));
      const { category } = spendingAt(db, id).entry;
      return { to: `/transactions${back && `?${back}`}`, message: `${entry.description} is now ${category}${scope === 'shop' ? ', here and wherever the name is the same' : ''}.` };
    });
  }

  function rename(id: number | null, name: string, db: DatabaseSync): void {
    const same = findLogin(listLogins(db), name);
    if (same && same.id !== id) throw new Refusal('Another login already has that name.');
    if (id !== null) db.prepare('UPDATE logins SET name = ? WHERE id = ?').run(name, id);
  }

  async function changeLogin(login: Login, action: string, form: URLSearchParams): Promise<Reply & { message?: string }> {
    checkFree(login);
    const name = displayName(login);
    const pause = (paused: boolean) => withDb(db => db.prepare('UPDATE logins SET paused = ? WHERE id = ?').run(Number(paused), login.id));
    switch (action) {
      case 'pause': pause(true); return { to: '/logins' };
      case 'resume': pause(false); return { to: '/logins' };
      case 'rename': withDb(db => rename(login.id, cleanName(form.get('name') ?? ''), db)); return { to: '/logins' };
      case 'details':
        checkAllowed(login, form);
        vault.saveLogin(login, credentialsFrom(form));
        pause(false);
        start(login.id, true);
        return { to: '/logins' };
      case 'sync': {
        checkAllowed(login, form);
        const today = withDb(db => latestRun(db, login.id));
        if (today?.status === 'ok' && israelDay(today.startedAt) === israelDay(now())) {
          return { to: '/logins', message: `${name} already synced today. It syncs again tomorrow.` };
        }
        start(login.id, isStopped(login));
        return { to: '/logins' };
      }
      case 'remove': {
        const history = form.get('history');
        if (history !== 'keep' && history !== 'delete') throw new Refusal('Choose what happens to its transactions.');
        await daily.exclusive(() => {
          if (history === 'delete') backupBefore(paths, 'removal', now());
          vault.forgetLogin(login.id);
          if (history === 'keep') pause(true);
          else withDb(db => transaction(db, () => {
            const accounts = 'SELECT id FROM accounts WHERE login_id = ?';
            for (const sql of [`DELETE FROM balances WHERE account_id IN (${accounts})`, `DELETE FROM transactions WHERE account_id IN (${accounts})`,
              'DELETE FROM accounts WHERE login_id = ?', 'DELETE FROM sync_runs WHERE login_id = ?', 'DELETE FROM logins WHERE id = ?']) db.prepare(sql).run(login.id);
          }));
        });
        return { to: '/logins', message: history === 'keep' ? `${name} is removed. Its transactions are still here.` : `${name} and its transactions are removed.` };
      }
      default: throw new Refusal('There is nothing at this address.', 404);
    }
  }

  async function restoreFrom(content: Buffer | null, sure: unknown): Promise<Reply & { message?: string }> {
    if (sure !== 'yes') throw new Refusal('Tick the box to confirm.');
    if (!content?.length) throw new Refusal('Choose a backup file.');
    if (daily.busy) throw new Refusal('A sync is running. Try again when it has finished.', 409);
    await daily.exclusive(() => {
      try {
        // Saved bank details belong to the logins that were here, so they must not meet other ones.
        restore(paths, content, () => vault.forgetLogins(), now());
      } catch (error) {
        throw new Refusal(error instanceof Error ? error.message : 'The backup could not be restored.');
      }
    });
    return { to: '/logins', message: 'The backup is restored. Enter the username and password for each login to sync again.' };
  }

  async function post(path: string, request: IncomingMessage): Promise<Reply & { message?: string }> {
    if (path === '/settings/restore') {
      const body = await readBody(request, BACKUP_BYTES);
      const form = await new Response(new Uint8Array(body), { headers: { 'content-type': request.headers['content-type'] ?? '' } }).formData()
        .catch(() => { throw new Refusal('Choose a backup file.'); });
      const file = form.get('file');
      return restoreFrom(file && typeof file !== 'string' ? Buffer.from(await file.arrayBuffer()) : null, form.get('sure'));
    }
    const form = new URLSearchParams((await readBody(request, FORM_BYTES)).toString('utf8'));
    if (path === '/settings/restore-saved') return restoreFrom(readBackup(paths, form.get('name') ?? ''), form.get('sure'));
    if (path === '/settings/password') {
      if (form.get('password') !== form.get('again')) throw new Refusal('The two new passwords are not the same.');
      return { ...signedIn(await auth.change(form.get('current') ?? '', form.get('password') ?? ''), '/settings'), message: 'Your password is changed.' };
    }
    if (path === '/logins') {
      const [company, typed] = [form.get('company') ?? '', form.get('name') ?? ''];
      try {
        if (!Object.hasOwn(COMPANIES, company)) throw new Refusal('Choose a company.');
        const [name, credentials] = [cleanName(typed), credentialsFrom(form)];
        const id = withDb(db => transaction(db, () => {
          rename(null, name, db);
          return addLogin(db, { company: company as Company, name });
        }));
        vault.saveLogin({ id, company: company as Company }, credentials);
        start(id, false);
        return { to: '/logins' };
      } catch (error) {
        if (error instanceof Refusal) return { status: error.status, page: newLoginPage({ company, name: typed }, error.message) };
        throw error;
      }
    }
    const [, spending] = /^\/transactions\/(\d+)$/.exec(path) ?? [];
    if (spending) return changeCategory(Number(spending), form);
    const [, id, action] = /^\/logins\/(\d+)\/([a-z]+)$/.exec(path) ?? [];
    if (id && action) return changeLogin(loginAt(id), action, form);
    throw new Refusal('There is nothing at this address.', 404);
  }

  function signedIn(outcome: Outcome, to = '/'): Reply {
    if ('problem' in outcome) throw new Refusal(outcome.problem);
    return { to, cookie: `${COOKIE}=${outcome.token}; HttpOnly; SameSite=Strict; Path=/` };
  }

  /** The only pages there are before signing in. */
  async function outside(path: string, request: IncomingMessage): Promise<Reply> {
    const setup = auth.needsSetup();
    const [own, show] = setup ? ['/setup', setupPage] as const : ['/signin', signInPage] as const;
    if (path !== own) return { to: own };
    if (request.method !== 'POST') return { page: show() };
    const form = new URLSearchParams((await readBody(request, FORM_BYTES)).toString('utf8'));
    try {
      if (!setup) return signedIn(await auth.signIn(form.get('password') ?? ''));
      if (form.get('password') !== form.get('again')) throw new Refusal('The two passwords are not the same.');
      return signedIn(await auth.setUp(form.get('code') ?? '', form.get('password') ?? ''));
    } catch (error) {
      if (error instanceof Refusal) return { status: 403, page: show(error.message) };
      throw error;
    }
  }

  async function answer(request: IncomingMessage): Promise<Reply> {
    const [path = '/', search = ''] = (request.url ?? '/').split(/\?(.*)/s);
    if (request.method === 'POST') {
      // A form on another website, or another program on this computer's ports, has another origin.
      if (request.headers.origin !== `http://${request.headers.host}`) throw new Refusal('This request did not come from the app.', 403);
    } else if (request.method !== 'GET' && request.method !== 'HEAD') throw new Refusal('This is not possible.', 405);
    const token = new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(request.headers.cookie ?? '')?.[1];
    const session = auth.session(token);
    if (!session) return outside(path, request);
    if (path === '/setup' || path === '/signin') return { to: '/' };
    if (request.method === 'POST') {
      if (path === '/signout') {
        auth.signOut(token);
        return { to: '/signin', cookie: `${COOKIE}=; HttpOnly; SameSite=Strict; Path=/; Max-Age=0` };
      }
      const { message, ...reply } = await post(path, request);
      const next = reply.cookie ? auth.session(/=([\w-]+)/.exec(reply.cookie)?.[1]) : session;
      if (message && next) next.message = message;
      return reply;
    }
    const shows = path === '/logins' || path === '/settings' || path === '/transactions';
    const message = shows ? session.message : undefined;
    if (shows) delete session.message;
    return get(path, new URLSearchParams(search), message);
  }

  return createServer(async (request, response) => {
    const send = (status: number, headers: Record<string, string>, body: string | Buffer = '') => {
      // same-origin, unlike the read-only dashboard, so that forms say where they come from.
      response.writeHead(status, { ...HEADERS, 'Referrer-Policy': 'same-origin', ...headers });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    const text = (type: string) => ({ 'Content-Type': `${type}; charset=utf-8` });
    if (!isLocal(request.headers.host)) return send(403, text('text/plain'), 'Open the dashboard at http://localhost');
    const asset = FILES.get(request.url ?? '');
    if (asset) return send(200, text(asset.type), asset.body);
    if (request.url === '/health') return send(200, text('text/plain'), 'ok');
    try {
      const { status = 200, page, to, cookie, download } = await answer(request);
      const extra: Record<string, string> = cookie ? { 'Set-Cookie': cookie } : {};
      if (to) return send(303, { ...extra, Location: to });
      if (download) return send(200, { 'Content-Type': 'application/octet-stream', 'Content-Disposition': `attachment; filename="${download.name}"` }, download.body);
      return send(status, { ...extra, ...text('text/html') }, page);
    } catch (error) {
      if (error instanceof Refusal) {
        if (error.status === 413) response.setHeader('Connection', 'close');
        return send(error.status, text('text/html'), problem(error.status === 404 ? 'Page not found' : 'That didn’t work', error.message));
      }
      console.error(error instanceof Error ? error.message : 'unknown error');
      return send(500, text('text/html'), problem('Something went wrong', 'The details are where the app was started.'));
    }
  });
}
