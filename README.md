# Budget

See what your household spends, from your Leumi, Max and Cal accounts. It runs on your own
computer, and everything stays there.

- Fetches new transactions once a day
- Shows spending by month, by category and by card, with search, and what is left over
- Keeps savings, loan repayments and transfers apart from spending
- Counts a card purchase once, not again when the bill is paid
- Any number of logins, so a couple can see everything together

**Early version.** The bank connections have been used with real accounts, but few people have tried
the setup page yet. [Say so](https://github.com/NehemiahK/israeli-household-budget/issues) if something doesn't work,
and leave out amounts, account numbers and passwords.

**Before you start:** this is a personal project, not made or approved by Leumi, Max or Cal. It signs
in with your username and password, as you would, so check that your bank's terms allow that. It
only reads. Logins that need an SMS code don't work yet, and syncing stops when a bank changes its
website, until the app is updated.

## Install

### With Docker (easiest)

1. Install [Docker Desktop](https://www.docker.com/products/docker-desktop/) and open it.
2. [Download this project](https://github.com/NehemiahK/israeli-household-budget/archive/refs/heads/main.zip), unzip it, and
   open a terminal in its folder.
3. Start it:

   ```
   docker compose up --build --detach --wait
   ```
4. See your one-time setup code:

   ```
   docker compose logs
   ```
5. Open http://localhost:8321, enter the code and choose a password.

It starts again by itself whenever Docker does. In Docker Desktop's settings, turn on "Start
Docker Desktop when you sign in".

### Without Docker

Install [Node](https://nodejs.org) 24.11 or later. In the project's folder, run `npm ci --omit=dev`
and then `npm start`. The setup code appears there. Keep that window open: the app runs, and syncs,
only while it is.

If something else already uses port 8321, choose another one, such as 8400: add a file called `.env`
with the line `BUDGET_PORT=8400` for Docker, or run `PORT=8400 npm start` without it. Then use that
number in the address.

## Add your bank and cards

Choose **Logins**, then **Add a login**. The app signs in once and fetches about six months, which can
take a few minutes. After that it syncs every morning, or as soon as the computer is on.

If a login fails twice, the app stops trying, because more could lock your account. It says what to do.

## Categories

Every purchase gets a category by itself: the card company's own one, the one the same shop has elsewhere, or a guess
from the shop's name. To change it, open **Transactions**, choose the category next to the purchase and pick another.
Use your choice for everything with that name or only that purchase, or add a category of your own.
**Sort shops with no category**, on the overview, goes through the unknown ones, the most money first. Your choices are kept in the database, and so in its backups.

**Loans**, **Savings** and **Transfers** count as money moved, not spent, and are shown apart. If one of those payments
was really spending, give it another category. Bit and PayBox payments count as spending.

For a transfer, Bit or PayBox payment that says who it went to, your choice can cover everything you send that person,
now and later. So a monthly transfer to a babysitter can count as **Children & education** by itself.

## Everyday tasks

| To | With Docker | Without |
|---|---|---|
| Stop | `docker compose stop` | Press Ctrl+C |
| Start | `docker compose start` | `npm start` |
| Update | Download the new version over the old one, then run the install command again | The same, then `npm ci --omit=dev` and `npm start` |
| Choose a new password if you forgot it | `docker compose exec app node src/app.ts --reset-password`, then open the app and see the code with `docker compose logs` | `npm run reset-password`, then open the app |

**Back up:** a copy is saved every day, but on the same computer. Download one from **Settings** now and
then. To move to another computer, install the app there, restore the file in **Settings**, and enter
your bank logins again. Run it on one computer only.

**Remove it, with all your data:** `docker compose down --volumes --rmi local`, then delete the folder.
This can't be undone. Without Docker, delete the folder.

## Is it safe?

- The app talks only to your bank and card companies. There is no server, account or tracking.
- Bank logins are encrypted (AES-256-GCM), with the key in a different folder. They are never shown
  again, put in a backup or written to a log.
- Only the computer it runs on can open the dashboard, and it needs your password.
- Transactions and backups are not encrypted, so turn on FileVault or BitLocker.
- Nothing here protects you from someone with full access to your computer, or from a harmful program on it.

## For developers

No framework, no build step, and one dependency: a
[fork](https://github.com/NehemiahK/israeli-bank-scrapers) of
[israeli-bank-scrapers](https://github.com/sergienko4/israeli-bank-scrapers), packed in `vendor/`.

- `npm install`, then `npm test` and `npm run type-check`. No test contacts a bank.
- `npm run dashboard -- --demo` shows the dashboard with made-up data.
- `src/app/` is the app: password, logins, daily sync and backups. `src/report.ts` decides what counts as spending,
  and `src/categories.ts` holds the words that decide a category.
- [How bank data is fetched, and what to do when it breaks](docs/scraper-guide.md)
- [The older Raspberry Pi setup](docs/raspberry-pi.md)

## License

[PolyForm Noncommercial 1.0.0](LICENSE), the same as the scraper it uses. You may use, change and share it
for free for personal and other noncommercial purposes, but not commercially. It comes with no warranty.
