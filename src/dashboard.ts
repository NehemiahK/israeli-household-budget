import { parseArgs } from 'node:util';
import { dashboard } from './dashboard/server.ts';
import { readDb } from './db.ts';
import { demoDb } from './demo.ts';

// npm run dashboard              the app's own database
// npm run dashboard -- <file>    another copy, such as a backup
// npm run dashboard -- --demo    made-up data
const { values, positionals } = parseArgs({
  options: { demo: { type: 'boolean', default: false }, port: { type: 'string', default: '8321' } },
  allowPositionals: true,
});

dashboard({ open: values.demo ? () => demoDb() : () => readDb(positionals[0]), demo: values.demo })
  .on('error', error => {
    console.error(`Could not start: ${error.message}`);
    process.exitCode = 1;
  })
  .listen(Number(values.port), '127.0.0.1', () =>
    console.log(`Dashboard: http://localhost:${values.port} (this machine only; press Ctrl+C to stop)`));
