import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Auth } from './app/auth.ts';
import { phoneView } from './app/phone.ts';
import { Vault } from './app/vault.ts';
import { editDb, readDb } from './db.ts';

// npm run phone                        the dashboard for phones at home; see docs/phone.md
// npm run phone -- --reset-password    forgets its password and nothing else
const folder = process.env.BUDGET_PHONE_DIR ? resolve(process.env.BUDGET_PHONE_DIR) : fileURLToPath(new URL('../phone', import.meta.url));
// Its own password, in its own folder: it never touches bank logins.
const vault = new Vault({ vault: join(folder, 'private.json'), key: join(folder, 'unused.key') });
if (process.argv.includes('--reset-password')) {
  vault.clearPassword();
  console.log('The password is cleared. Open the page again: a new setup code appears in the log.');
  process.exit();
}

const port = Number(process.env.PORT || 8443);
const hosts = readFileSync(join(folder, 'hosts'), 'utf8').split(/\s+/).filter(Boolean).map(name => `${name.toLowerCase()}:${port}`);
const DAY = 86_400_000;
const auth = new Auth(vault, code => console.log(`Setup code: ${code.slice(0, 4)}-${code.slice(4)}`), Date.now, { idle: 7 * DAY, longest: 30 * DAY });
const read = (name: string) => readFileSync(join(folder, name));

phoneView({ open: () => readDb(), edit: () => editDb(), auth, hosts, tls: { cert: read('server.crt'), key: read('server.key') } })
  .on('error', error => {
    console.error(`Could not start: ${error.message}`);
    process.exit(1);
  })
  // IPv4 only, so that a home address can be told from one on the internet.
  .listen(port, '0.0.0.0', () => {
    console.log(`Phones at home can open https://${hosts[0]}`);
    auth.needsSetup();
  });
