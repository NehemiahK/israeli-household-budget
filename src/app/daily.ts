import { lookup } from 'node:dns/promises';
import { randomInt } from 'node:crypto';
import { existsSync } from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import { israelDay, openDb } from '../db.ts';
import { listLogins, type Company, type Login } from '../logins.ts';
import type { Paths } from '../paths.ts';
import { failuresInARow, latestRun, MAX_FAILURES } from '../runs.ts';
import { fetchAccounts, type FetchAccounts } from '../sources.ts';
import { syncLogin } from '../syncAll.ts';
import { dailyBackup, listBackups } from './backups.ts';
import type { Vault } from './vault.ts';

const HOSTS: Record<Company, string> = { leumi: 'www.leumi.co.il', max: 'www.max.co.il', cal: 'www.cal-online.co.il' };
/** The daily sync starts at a random minute in this window, Israel time. */
const [EARLIEST, LATEST] = [6 * 60 + 30, 8 * 60 + 30];
const BACKUP_RETRY_MS = 3_600_000;

const CLOCK = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Jerusalem', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const minuteOfDay = (now: Date) => {
  const [hour, minute] = CLOCK.format(now).split(':').map(Number);
  return hour! * 60 + minute!;
};

export interface DailyOptions {
  paths: Paths;
  vault: Vault;
  now?: () => Date;
  fetch?: FetchAccounts;
  /** Whether the company's address can be found; without a connection a sync would count as failed. */
  online?: (company: Company) => Promise<boolean>;
}

/** Runs syncs one at a time, once a day by itself and whenever someone asks, and makes the backups. */
export class Daily {
  #options: Required<DailyOptions>;
  #queue: Promise<unknown> = Promise.resolve();
  #waiting = new Set<number>();
  #jobs = 0;
  #start = { day: '', minute: 0 };
  #backupTriedAt = 0;
  #timer: NodeJS.Timeout | undefined;
  #stopping = false;
  backupProblem = false;

  constructor(options: DailyOptions) {
    this.#options = {
      now: () => new Date(), fetch: fetchAccounts,
      online: company => lookup(HOSTS[company]).then(() => true, () => false), ...options,
    };
  }

  /** Checks every minute. A timer also fires after sleep, so a missed sync is caught up. */
  start(): void {
    const tick = () => void this.tick().catch(error => console.error(`Daily check failed: ${error instanceof Error ? error.message : 'unknown error'}`));
    this.#timer = setInterval(tick, 60_000);
    tick();
  }

  /** Lets a running sync finish: one cut short counts as a failed login. */
  async stop(): Promise<void> {
    this.#stopping = true;
    clearInterval(this.#timer);
    await this.#queue;
  }

  get busy(): boolean { return this.#jobs > 0; }
  isWaiting(id: number): boolean { return this.#waiting.has(id); }

  /** Runs work after everything already queued, and never beside a sync. */
  exclusive<T>(work: () => T | Promise<T>): Promise<T> {
    this.#jobs += 1;
    const result = this.#queue.then(work).finally(() => { this.#jobs -= 1; });
    this.#queue = result.catch(() => {});
    return result;
  }

  #withDb<T>(work: (db: DatabaseSync) => T): T {
    const db = openDb(this.#options.paths.db);
    try { return work(db); } finally { db.close(); }
  }

  /** Tries one login once. `force` is for someone who has checked or replaced the details. */
  async sync(id: number, force: boolean): Promise<void> {
    if (this.#waiting.has(id) || this.#stopping) return;
    this.#waiting.add(id);
    try {
      await this.exclusive(async () => {
        if (this.#stopping) return;
        const db = openDb(this.#options.paths.db);
        try {
          const login = listLogins(db).find(item => item.id === id);
          const credentials = login && this.#options.vault.readLogin(login);
          if (login && credentials && !login.paused) await syncLogin(db, login, credentials, force, this.#options.fetch, this.#options.now());
        } finally {
          db.close();
        }
      });
    } finally {
      this.#waiting.delete(id);
    }
  }

  /** At most one automatic try per login per day, whatever the result, even after a restart. */
  #isDue(db: DatabaseSync, login: Login, today: string): boolean {
    const latest = latestRun(db, login.id);
    return !login.paused && (!latest || israelDay(latest.startedAt) !== today) &&
      failuresInARow(db, login.id) < MAX_FAILURES && this.#options.vault.readLogin(login) !== null;
  }

  async tick(): Promise<void> {
    const { paths, now, online } = this.#options;
    if (this.busy || this.#stopping || !existsSync(paths.db)) return;
    const today = israelDay(now());
    if (this.#start.day !== today) this.#start = { day: today, minute: randomInt(EARLIEST, LATEST) };
    let synced = false;
    if (minuteOfDay(now()) >= this.#start.minute) {
      const due = this.#withDb(db => listLogins(db).filter(login => this.#isDue(db, login, today)));
      for (const login of due) {
        if (!await online(login.company)) continue;
        await this.sync(login.id, false);
        synced = true;
      }
    }
    const missing = !listBackups(paths).some(backup => backup.name === `budget-${today}.db`);
    if (synced || (missing && now().getTime() - this.#backupTriedAt > BACKUP_RETRY_MS)) await this.backUp();
  }

  async backUp(): Promise<void> {
    this.#backupTriedAt = this.#options.now().getTime();
    try {
      await this.exclusive(() => dailyBackup(this.#options.paths, this.#options.now()));
      this.backupProblem = false;
    } catch (error) {
      this.backupProblem = true;
      console.error(`Backup failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
}
