import { createServer, type Server } from 'node:https';
import type { IncomingMessage } from 'node:http';
import { BlockList, isIPv4 } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { overview, problem, transactions } from '../dashboard/pages.ts';
import { FILES, HEADERS } from '../dashboard/server.ts';
import { OldDatabase } from '../db.ts';
import { loadReport } from '../report.ts';
import type { Auth, Outcome } from './auth.ts';
import { FORM_BYTES, readBody, Refusal } from './forms.ts';
import { setupPage, signInPage } from './pages.ts';
import { saveSpending, spendingPage } from './spending.ts';

const COOKIE = '__Host-budget';

const HOME = new BlockList();
for (const [network, prefix] of [['127.0.0.0', 8], ['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['169.254.0.0', 16]] as const) {
  HOME.addSubnet(network, prefix);
}
/** Only addresses used inside a home network, so a router that is opened by mistake lets nobody in. */
export const isHome = (address: string | undefined) => address !== undefined && isIPv4(address) && HOME.check(address);

export interface PhoneOptions {
  /** Opens the database for one page, read-only. */
  open: () => DatabaseSync;
  /** Opens it to save a category, the only thing a phone can change. */
  edit: () => DatabaseSync;
  auth: Auth;
  /** The names and addresses it is opened at, with the port. */
  hosts: readonly string[];
  tls: { cert: string | Buffer; key: string | Buffer };
  now?: () => Date;
}
interface Reply { status?: number; page?: string; to?: string; cookie?: string }

/** Shows the overview and transactions on the home network, and changes categories but nothing else. */
export function phoneView({ open, edit, auth, hosts, tls, now = () => new Date() }: PhoneOptions): Server {
  const cookie = (value: string, age: number) => `${COOKIE}=${value}; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=${age}`;

  async function signIn(path: string, request: IncomingMessage): Promise<Reply> {
    const setup = auth.needsSetup();
    const [own, show] = setup ? ['/setup', setupPage] as const : ['/signin', signInPage] as const;
    if (path !== own) return { to: own };
    if (request.method !== 'POST') return { page: show(undefined, 'phone') };
    const form = new URLSearchParams((await readBody(request, FORM_BYTES)).toString('utf8'));
    const [password, again] = [form.get('password') ?? '', form.get('again')];
    const outcome: Outcome = !setup ? await auth.signIn(password)
      : password !== again ? { problem: 'The two passwords are not the same.' } : await auth.setUp(form.get('code') ?? '', password);
    if ('problem' in outcome) return { status: 403, page: show(outcome.problem, 'phone') };
    return { to: '/', cookie: cookie(outcome.token, 30 * 86_400) };
  }

  function save(path: string, form: URLSearchParams): string {
    let db: DatabaseSync | undefined;
    try {
      db = edit();
      return saveSpending(db, path, form, now())!;
    } catch (error) {
      // SQLite's codes for a file or folder that this service may not write to.
      if ([8, 14].includes((error as { errcode?: number }).errcode! & 0xff)) {
        throw new Refusal('This page is not allowed to save yet. On the Pi, run: bash deploy/pi/phone.sh', 403);
      }
      if (error instanceof OldDatabase) throw new Refusal(error.message, 409);
      throw error;
    } finally {
      db?.close();
    }
  }

  async function answer(request: IncomingMessage): Promise<Reply> {
    const [path = '/', search = ''] = (request.url ?? '/').split(/\?(.*)/s);
    if (request.method === 'POST') {
      if (request.headers.origin !== `https://${request.headers.host}`) throw new Refusal('This request did not come from the app.', 403);
    } else if (request.method !== 'GET' && request.method !== 'HEAD') throw new Refusal('This is not possible.', 405);
    const token = new RegExp(`(?:^|; )${COOKIE}=([\\w-]+)`).exec(request.headers.cookie ?? '')?.[1];
    if (!auth.session(token)) return signIn(path, request);
    if (path === '/setup' || path === '/signin') return { to: '/' };
    if (request.method === 'POST' && path === '/signout') {
      auth.signOut(token);
      return { to: '/signin', cookie: cookie('', 0) };
    }
    const nothing = new Refusal('There is nothing at this address.', 404);
    if (request.method === 'POST') {
      if (!/^\/transactions\/\d+$/.test(path)) throw nothing;
      const form = new URLSearchParams((await readBody(request, FORM_BYTES)).toString('utf8'));
      return { to: save(path, form) };
    }
    const db = open();
    try {
      const query = new URLSearchParams(search);
      const page = spendingPage(db, path, query, 'phone', now());
      if (page) return { page };
      if (path !== '/' && path !== '/transactions') throw nothing;
      const report = loadReport(db, now());
      return { page: path === '/' ? overview(report, query, 'phone', now()) : transactions(report, query, 'phone') };
    } finally {
      db.close();
    }
  }

  return createServer({ ...tls, minVersion: 'TLSv1.2' }, async (request, response) => {
    const send = (status: number, type: string, body: string | Buffer = '', extra: Record<string, string> = {}) => {
      response.writeHead(status, { ...HEADERS, 'Referrer-Policy': 'same-origin', 'Content-Type': `${type}; charset=utf-8`, ...extra });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    if (!isHome(request.socket.remoteAddress)) return send(403, 'text/plain', 'Only for devices at home');
    if (!hosts.includes((request.headers.host ?? '').toLowerCase())) return send(403, 'text/plain', `Open https://${hosts[0]}`);
    const asset = FILES.get(request.url ?? '');
    if (asset) return send(200, asset.type, asset.body);
    try {
      const { status = 200, page, to, cookie: set } = await answer(request);
      const extra: Record<string, string> = { ...(set ? { 'Set-Cookie': set } : {}), ...(to ? { Location: to } : {}) };
      return send(to ? 303 : status, 'text/html', page, extra);
    } catch (error) {
      if (error instanceof Refusal) {
        if (error.status === 413) response.setHeader('Connection', 'close');
        return send(error.status, 'text/html', problem(error.status === 404 ? 'Page not found' : 'That didn’t work', error.message));
      }
      console.error(error instanceof Error ? error.message : 'unknown error');
      return send(500, 'text/html', problem('The dashboard could not read the database', 'Try again in a minute. A sync may be running.'));
    }
  });
}
