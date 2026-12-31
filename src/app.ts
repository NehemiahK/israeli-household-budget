import { existsSync } from 'node:fs';
import { Auth } from './app/auth.ts';
import { Daily } from './app/daily.ts';
import { budgetApp } from './app/server.ts';
import { Vault } from './app/vault.ts';
import { openDb } from './db.ts';
import { PATHS } from './paths.ts';

// npm start                       the whole app: dashboard, setup, daily sync and backups
// npm run reset-password          forgets the dashboard password, and nothing else
const vault = new Vault(PATHS);
if (process.argv.includes('--reset-password')) {
  vault.clearPassword();
  console.log('The dashboard password is cleared. Open the app again: a new setup code appears where it was started.');
  process.exit();
}

const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major < 24 || (major === 24 && minor < 11)) console.warn(`This app is made for Node 24.11 or later, and this is ${process.versions.node}. Syncing may fail.`);

const port = Number(process.env.PORT || 8321);
// Docker needs all addresses inside its own network; compose.yaml opens the port to this computer only.
const host = process.env.BUDGET_HOST || '127.0.0.1';
const auth = new Auth(vault, code => console.log(`\n  Setup code: ${code.slice(0, 4)}-${code.slice(4)}\n  Enter it at http://localhost:${port} to choose a password.\n`));
const daily = new Daily({ paths: PATHS, vault });

const server = budgetApp({ paths: PATHS, vault, auth, daily });
server.on('error', error => {
  console.error(`Could not start: ${error.message}`);
  process.exit(1);
});
server.listen(port, host, async () => {
  console.log(`Budget is running at http://localhost:${port}`);
  auth.needsSetup();
  // Before anything else, so that every update of the app starts from a fresh copy.
  if (existsSync(PATHS.db)) await daily.backUp();
  else openDb().close();
  daily.start();
});

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, async () => {
    server.close();
    server.closeIdleConnections();
    if (daily.busy) console.log('Finishing the sync that is running…');
    await daily.stop();
    process.exit();
  });
}
