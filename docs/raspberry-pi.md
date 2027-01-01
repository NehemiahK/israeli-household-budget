# Running it on a Raspberry Pi, with settings in a file

The older way to run the app: a daily timer on the Pi, and bank logins as plain text in `.env`.
It has no setup page or password. For a new setup, use `npm start` or Docker instead, as the
[README](../README.md) shows. Don't let both sync the same accounts.

| Command | What it does |
|---|---|
| `npm run sync` | Fetches new transactions and today's balance. Add `-- max` for one login only |
| `npm run status` | Shows recent syncs and row counts, with no amounts |
| `npm run bills` | Shows which Leumi payment settled each card bill, with no amounts |
| `npm run dashboard` | Opens the dashboard at http://localhost:8321, on this machine only |
| `npm run notify` | Sends a test failure notification |

## Dashboard

`npm run dashboard` shows spending, card bills and a searchable list. It only reads the
database, loads nothing from the internet, and has no password, so it answers only on the
machine it runs on. To look around with made-up data, run `npm run dashboard -- --demo`. To
open another copy, such as a backup, add its path.

To open the Pi's dashboard on a computer, connect with
`ssh -L 8321:localhost:8321 USER@PI-ADDRESS`, run it there, and open http://localhost:8321.

Pages are built by Node with no framework. The look is set by the tokens at the top of
`src/dashboard/style.css`, and what counts as spending is decided in `src/report.ts`.

It shows categories, but can't change them: the full app (`npm start`) and the phone page can.
To open it on phones at home, follow [the phone guide](phone.md).

## Logins

Any number of logins at each company work, set in `.env` as `.env.example` shows. The database
keeps a list of them, and each has its own name, colour, history and stop after two failures.
Eight have their own colour; any more share grey. A joint Leumi account that two logins can see
is counted once. Without Leumi, spending still works, but card bills can't be checked.

## Database updates

When a new version needs a different database structure, the next sync makes the change. It first
saves a copy as `data/budget.db.before-update-<time>`, and if anything fails the database is left
as it was. To go back, stop the daily sync, return to the old version of the app and put that
copy back as `data/budget.db`. Opening a backup, in the dashboard or with `npm run bills`, never changes it.

An older version of the app can't read an updated database, so update the computer that shows
the dashboard before the one that syncs.

## Setup

Needs a 64-bit OS (`uname -m` prints `aarch64`) and Node 24.11 or later.

1. Clone this repo on the Pi and `cd` into it.
2. `cp .env.example .env`, then fill it in with `nano .env`.
3. To keep existing history, copy `data/budget.db` from the old machine into `data/`.
4. `bash deploy/pi/setup.sh`

It runs daily around 07:30 Israel time, or after boot if the Pi was off. Logs: `journalctl -u budget-sync`.

To get a phone alert when a sync fails, install the ntfy app, subscribe to a long random
topic name, and set the same name as `NTFY_TOPIC` in `.env`.

Sync from one machine only, or the two databases will differ.
