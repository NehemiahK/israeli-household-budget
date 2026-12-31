import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import type { Vault } from './vault.ts';

/** How long a session lasts unused, and at most. */
export interface Limits { idle: number; longest: number }
const COMPUTER: Limits = { idle: 12 * 3_600_000, longest: 7 * 86_400_000 };
const FREE_GUESSES = 5;
const FIRST_WAIT_MS = 30_000;
const LONGEST_WAIT_MS = 15 * 60_000;
export const MIN_PASSWORD = 10;

interface Session { started: number; seen: number; message?: string }
export type Outcome = { token: string } | { problem: string };

const digest = (text: string) => createHash('sha256').update(text).digest();
/** No letters or digits that look alike. */
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 8 }, () => LETTERS[randomInt(LETTERS.length)]).join('');

/** Who may use the app: one password, sessions that expire, and a limit on guessing. */
export class Auth {
  #vault: Vault;
  #now: () => number;
  #announce: (code: string) => void;
  #code: string | null = null;
  #sessions = new Map<string, Session>();
  #failures = 0;
  #waitUntil = 0;
  #busy = false;
  #limits: Limits;

  constructor(vault: Vault, announce: (code: string) => void, now: () => number = Date.now, limits = COMPUTER) {
    this.#limits = limits;
    this.#vault = vault;
    this.#announce = announce;
    this.#now = now;
  }

  /** True until a password is chosen. Shows a one-time code where the app was started. */
  needsSetup(): boolean {
    if (this.#vault.hasPassword()) return false;
    if (this.#code === null) this.#announce(this.#code = newCode());
    return true;
  }

  async setUp(code: string, password: string): Promise<Outcome> {
    if (!this.needsSetup()) return { problem: 'A password was already chosen.' };
    const problem = passwordProblem(password);
    if (problem) return { problem };
    return this.#guess('That code is not right. It is shown where the app was started.', async () => {
      const typed = code.toUpperCase().replace(/[^A-Z0-9]/g, '');
      if (!timingSafeEqual(digest(typed), digest(this.#code!))) return false;
      await this.#vault.setPassword(password);
      this.#code = null;
      this.#sessions.clear();
      return true;
    });
  }

  signIn(password: string): Promise<Outcome> {
    return this.#guess('That password is not right.', () => this.#vault.isPassword(password.slice(0, 200)));
  }

  /** Changing the password signs out everywhere else. */
  async change(current: string, password: string): Promise<Outcome> {
    const problem = passwordProblem(password);
    if (problem) return { problem };
    return this.#guess('The current password is not right.', async () => {
      if (!await this.#vault.isPassword(current.slice(0, 200))) return false;
      await this.#vault.setPassword(password);
      this.#sessions.clear();
      return true;
    });
  }

  /** One guess at a time, with a growing wait after several wrong ones. */
  async #guess(wrong: string, check: () => Promise<boolean>): Promise<Outcome> {
    const wait = this.#waitUntil - this.#now();
    if (wait > 0) return { problem: `Too many wrong tries. Wait ${wait > 60_000 ? `${Math.ceil(wait / 60_000)} minutes` : `${Math.ceil(wait / 1000)} seconds`}, then try again.` };
    if (this.#busy) return { problem: 'Another try is being checked. Try again.' };
    this.#busy = true;
    try {
      if (!await check()) {
        this.#failures += 1;
        const extra = this.#failures - FREE_GUESSES;
        if (extra >= 0) this.#waitUntil = this.#now() + Math.min(LONGEST_WAIT_MS, FIRST_WAIT_MS * 2 ** Math.min(extra, 10));
        return { problem: wrong };
      }
    } finally {
      this.#busy = false;
    }
    this.#failures = 0;
    const token = randomBytes(32).toString('base64url');
    this.#sessions.set(digest(token).toString('hex'), { started: this.#now(), seen: this.#now() });
    return { token };
  }

  session(token: string | undefined): Session | null {
    const now = this.#now();
    for (const [id, { started, seen }] of this.#sessions) {
      if (now - seen > this.#limits.idle || now - started > this.#limits.longest) this.#sessions.delete(id);
    }
    const session = token && this.#vault.hasPassword() ? this.#sessions.get(digest(token).toString('hex')) : undefined;
    if (!session) return null;
    session.seen = now;
    return session;
  }

  signOut(token: string | undefined): void {
    if (token) this.#sessions.delete(digest(token).toString('hex'));
  }
}

function passwordProblem(password: string): string | null {
  if (password.length < MIN_PASSWORD) return `Choose a password of at least ${MIN_PASSWORD} characters.`;
  return password.length > 200 ? 'Choose a password of at most 200 characters.' : null;
}
