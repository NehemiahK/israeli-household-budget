import { readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { DatabaseSync } from 'node:sqlite';
import { loadReport } from '../report.ts';
import { overview, problem, transactions } from './pages.ts';

const file = (name: string, type: string) =>
  ({ body: readFileSync(new URL(name, import.meta.url)), type });
export const FILES = new Map([
  ['/style.css', file('style.css', 'text/css')],
  ['/app.js', file('app.js', 'text/javascript')],
  ['/icon.svg', file('icon.svg', 'image/svg+xml')],
  // Phones want a square picture for the home screen, and round its corners themselves.
  ['/icon.png', file('icon.png', 'image/png')],
]);

export const HEADERS = {
  // Nothing may load from, or be sent to, anywhere else.
  'Content-Security-Policy': "default-src 'none'; style-src 'self'; style-src-attr 'unsafe-inline'; " +
    "script-src 'self'; img-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'Cache-Control': 'no-store',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
};

/** Refusing other names stops a website from reaching the app through a name it controls. */
export const isLocal = (host: string | undefined) => /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host ?? '');

export interface Options {
  /** Opens the database for one page; it is closed afterwards. */
  open: () => DatabaseSync;
  demo?: boolean;
  now?: () => Date;
}

/**
 * The dashboard has no password, so it must only listen on this machine. Checking
 * the host name also stops a website from reaching it through the visitor's browser.
 */
export function dashboard({ open, demo = false, now = () => new Date() }: Options): Server {
  return createServer((request, response) => {
    const send = (status: number, type: string, body: string | Buffer) => {
      response.writeHead(status, { ...HEADERS, 'Content-Type': `${type}; charset=utf-8` });
      response.end(request.method === 'HEAD' ? undefined : body);
    };
    const page = (status: number, body: string) => send(status, 'text/html', body);
    if (!isLocal(request.headers.host)) {
      return send(403, 'text/plain', 'Open the dashboard at http://localhost');
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') return send(405, 'text/plain', 'Read only');
    const [path = '/', search = ''] = (request.url ?? '/').split(/\?(.*)/s);
    const asset = FILES.get(path);
    if (asset) return send(200, asset.type, asset.body);
    if (path !== '/' && path !== '/transactions') {
      return page(404, problem('Page not found', 'There is nothing at this address.'));
    }
    try {
      const db = open();
      try {
        const query = new URLSearchParams(search);
        const report = loadReport(db, now());
        return page(200, path === '/' ? overview(report, query, demo ? 'demo' : 'read', now()) : transactions(report, query, demo ? 'demo' : 'read'));
      } finally {
        db.close();
      }
    } catch (error) {
      console.error(error instanceof Error ? error.message : 'unknown error');
      return page(500, problem('The dashboard could not read the database',
        'If this is a new setup, run a sync first. The details are where the dashboard was started.'));
    }
  });
}
