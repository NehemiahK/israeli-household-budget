import { createCipheriv, createDecipheriv, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, writeSync } from 'node:fs';
import { dirname } from 'node:path';
import type { Login } from '../logins.ts';
import type { Paths } from '../paths.ts';
import type { Credentials } from '../sources.ts';

interface Sealed { iv: string; tag: string; data: string }
interface Hash { salt: string; hash: string; N: number; r: number; p: number }
interface Contents { password?: Hash; logins: Record<string, Sealed> }
type Owner = Pick<Login, 'id' | 'company'>;

/** Slow on purpose, so that guessing from a stolen file takes long: about 64 MB and half a second. */
const COST = { N: 2 ** 16, r: 8, p: 2 };

const derive = (password: string, salt: Buffer, { N, r, p }: typeof COST) =>
  new Promise<Buffer>((done, fail) => scrypt(password.normalize('NFKC'), salt, 32,
    { N, r, p, maxmem: 256 * N * r }, (error, key) => error ? fail(error) : done(key)));

/** Replaces a private file in one step, so a power cut leaves the old or the new one. */
function writePrivate(path: string, content: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.new`;
  const file = openSync(temporary, 'w', 0o600);
  try {
    writeSync(file, content as string);
    fsyncSync(file);
  } finally {
    closeSync(file);
  }
  renameSync(temporary, path);
}

/**
 * The dashboard password, as a slow hash, and the bank logins, encrypted with AES-256-GCM.
 * They are in a file of their own, so they are never part of the database or a backup of it.
 */
export class Vault {
  #paths: Pick<Paths, 'vault' | 'key'>;
  constructor(paths: Pick<Paths, 'vault' | 'key'>) { this.#paths = paths; }

  #read(): Contents {
    if (!existsSync(this.#paths.vault)) return { logins: {} };
    return JSON.parse(readFileSync(this.#paths.vault, 'utf8')) as Contents;
  }
  #write(contents: Contents): void { writePrivate(this.#paths.vault, JSON.stringify(contents)); }

  #key(): Buffer {
    const key = readFileSync(this.#paths.key);
    if (key.length !== 32) throw new Error('The key file is damaged');
    return key;
  }

  hasPassword(): boolean { return this.#read().password !== undefined; }

  async setPassword(password: string): Promise<void> {
    const salt = randomBytes(16);
    const hash = await derive(password, salt, COST);
    this.#write({ ...this.#read(), password: { salt: salt.toString('base64'), hash: hash.toString('base64'), ...COST } });
  }

  async isPassword(password: string): Promise<boolean> {
    const saved = this.#read().password;
    if (!saved) return false;
    return timingSafeEqual(await derive(password, Buffer.from(saved.salt, 'base64'), saved), Buffer.from(saved.hash, 'base64'));
  }

  clearPassword(): void {
    const { password: _, ...rest } = this.#read();
    this.#write(rest);
  }

  saveLogin({ id, company }: Owner, credentials: Credentials): void {
    if (!existsSync(this.#paths.key)) writePrivate(this.#paths.key, randomBytes(32));
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.#key(), iv);
    // Ties the details to this login, so they can never be sent for another one.
    cipher.setAAD(Buffer.from(`${id}:${company}`));
    const data = Buffer.concat([cipher.update(JSON.stringify(credentials), 'utf8'), cipher.final()]);
    const contents = this.#read();
    contents.logins[id] = {
      iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64'),
    };
    this.#write(contents);
  }

  /** Null when nothing is saved, or when the key or the file no longer fits. */
  readLogin({ id, company }: Owner): Credentials | null {
    const sealed = this.#read().logins[id];
    if (!sealed) return null;
    try {
      const decipher = createDecipheriv('aes-256-gcm', this.#key(), Buffer.from(sealed.iv, 'base64'), { authTagLength: 16 });
      decipher.setAAD(Buffer.from(`${id}:${company}`));
      decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'));
      return JSON.parse(Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8')) as Credentials;
    } catch {
      return null;
    }
  }

  forgetLogin(id: number): void {
    const contents = this.#read();
    delete contents.logins[id];
    this.#write(contents);
  }
  forgetLogins(): void { this.#write({ ...this.#read(), logins: {} }); }
}
