import type { DatabaseSync } from 'node:sqlite';

/** Leumi is a bank account; the others are card companies, paid from one. */
export const COMPANIES = { leumi: 'Leumi', max: 'Max', cal: 'Cal' } as const;
export type Company = keyof typeof COMPANIES;

export interface Login {
  id: number;
  company: Company;
  /** Unique, whatever the case. Any text, and what `npm run sync -- <login>` takes. */
  name: string;
  paused: boolean;
  /** 1 to 8, fixed when the login is added; 0 is the grey that all later ones share. */
  colour: number;
  /** `MAX_SPOUSE` reads `MAX_SPOUSE_USERNAME` and `MAX_SPOUSE_PASSWORD`. Stays when the name changes. */
  envPrefix: string | null;
}

export const COLOURS = 8;

export const LOGIN_COLUMNS = `(
  id INTEGER PRIMARY KEY, company TEXT NOT NULL, name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  paused INTEGER NOT NULL DEFAULT 0 CHECK (paused IN (0, 1)),
  colour INTEGER NOT NULL, env_prefix TEXT UNIQUE
)`;

export function listLogins(db: DatabaseSync): Login[] {
  return db.prepare('SELECT id, company, name, paused, colour, env_prefix AS envPrefix FROM logins ORDER BY id')
    .all().map(row => ({ ...row, paused: row.paused === 1 }) as unknown as Login);
}

export interface NewLogin { company: Company; name: string; envPrefix?: string; colour?: number }

/** Adds a login with the first colour no other login has, and returns its id. */
export function addLogin(db: DatabaseSync, { company, name, envPrefix, colour }: NewLogin): number {
  const taken = new Set(listLogins(db).map(login => login.colour));
  const free = Array.from({ length: COLOURS }, (_, i) => i + 1).find(slot => !taken.has(slot)) ?? 0;
  return Number(db.prepare('INSERT INTO logins (company, name, env_prefix, colour) VALUES (?, ?, ?, ?)')
    .run(company, name, envPrefix ?? null, colour ?? free).lastInsertRowid);
}

export const findLogin = (logins: readonly Login[], name: string) =>
  logins.find(login => login.name.toLowerCase() === name.toLowerCase());

export const envNames = (prefix: string) => ({ username: `${prefix}_USERNAME`, password: `${prefix}_PASSWORD` });

/**
 * Adds the logins set in `.env` that are not stored yet: `MAX_USERNAME` is the login
 * `max`, `LEUMI_JOINT_USERNAME` is `leumi-joint`.
 */
export function addEnvLogins(db: DatabaseSync, env: NodeJS.ProcessEnv): void {
  const companies = Object.keys(COMPANIES) as Company[];
  const known = new Set(listLogins(db).map(login => login.envPrefix));
  const found = companies.flatMap(company => {
    const pattern = new RegExp(`^(${company.toUpperCase()}(?:_[A-Z0-9]+)*)_(?:USERNAME|PASSWORD)$`);
    const prefixes = Object.keys(env).filter(key => env[key]).flatMap(key => pattern.exec(key)?.[1] ?? []);
    return [...new Set(prefixes)].sort().map(prefix => ({ company, prefix }));
  });
  for (const { company, prefix } of found) {
    if (known.has(prefix)) continue;
    addLogin(db, { company, name: prefix.toLowerCase().replaceAll('_', '-'), envPrefix: prefix });
  }
}

/** `max-spouse` reads better as "Max (spouse)"; a name someone chose is shown as it is. */
export function displayName({ company, name }: Pick<Login, 'company' | 'name'>): string {
  if (name === company) return COMPANIES[company] ?? name;
  return name.startsWith(`${company}-`) && /^[a-z0-9-]+$/.test(name)
    ? `${COMPANIES[company] ?? company} (${name.slice(company.length + 1).replaceAll('-', ' ')})` : name;
}
