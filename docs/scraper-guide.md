# Scraper guide: Leumi, Max and Cal

How bank data gets into this app, and where to look when it stops working.

The bank code lives in a separate repo, the fork
[NehemiahK/israeli-bank-scrapers](https://github.com/NehemiahK/israeli-bank-scrapers).
You can ignore most of it. Each bank has two parts: **login** and **data**.

## What happens in a sync

1. `npm run sync` picks the sources to run (`src/sync.ts`, `src/syncAll.ts`).
2. `src/runs.ts` decides whether to log in. It skips a source that already synced
   today, and stops after two failures in a row.
3. `src/sources.ts` calls the scraper. **This is the only file that logs in to a bank.**
4. The scraper logs in over HTTP, then fetches accounts, balances and transactions.
5. `src/db.ts` saves the result in `data/budget.db`.

The first sync asks for 180 days. Later ones start 30 days before the last good sync.

## Where each bank's code is

Paths are in the fork, under `src/Scrapers/Pipeline/`. Cal is called `VisaCal` there.

| Bank | Login: `Registry/Config/` | Data: `Banks/` | Start with |
|---|---|---|---|
| Leumi | `PipelineBankConfigLeumi*.ts` | `Leumi/scrape/` | `LeumiShape.ts` |
| Max | `PipelineBankConfigMax*.ts` | `Max/scrape/` | `MaxShape.ts` |
| Cal | `PipelineBankConfigVisaCal*.ts` | `VisaCal/scrape/` | `VisaCalShape.ts` |

Two shared files also matter:

- `Registry/WK/ScrapeFieldMappings.ts`: which bank field becomes the date, amount,
  description and so on.
- `Mediator/Scrape/StartWindow.ts`: which transactions are kept for the start date.

Changes to shared files affect every bank, so test all three.

### Leumi

- **Login:** the most complex of the three. The steps, in order, are in the
  `Bootstrap` (open the site), `Transmit` (encrypted password), `Portal` and
  `PortalSso` (start the session) files.
- **Data:** one Leumi address handles accounts, balance and transactions.
- **Watch for:** login checks that a Leumi script is exactly the version it knows.
  If Leumi updates it, login stops until the fork is updated. An SMS code request
  also stops the login.

### Max

- **Login:** two steps, `prime` (get cookies) and `login` (username and password).
- **Data:** the home page data gives both the cards and the upcoming charge, so there
  is no separate balance call. Transactions are fetched month by month.
- **Login codes:** 0 is success, 1 means change the password, 4 means wrong details.

### Cal

- **Login:** two steps, `login` (username and password) and `resume` (get a fresh token).
- **Data:** cards, then each card's next charge, then transactions.
- **Login codes:** 1 is success, 4 means wrong details.
- **Watch for:** if the charge lookup fails, the sync still succeeds, but with no balance.

### Categories

Cal sends a category name with each purchase (`branchCodeDesc`). Max sends only a number
(`categoryId`), which the fork turns into a name with the list in `Max/scrape/MaxShapeCategories.ts`.
If Max adds one, compare that list with https://www.max.co.il/api/contents/getCategories, which
needs no login. Leumi sends none. `src/categories.ts` turns their names into the app's own list and
guesses the rest from the shop's name.

The first Cal and Max syncs after this was added cover 180 days again, to collect older categories.

### Plus and minus

Card companies report a purchase as a positive number. The scraper flips purchases to
negative, and `src/sources.ts` does the same for the upcoming charge. In this app,
money spent or owed is always negative.

## When a sync fails

**Don't keep retrying: repeated bad logins can lock the account.** `--force` skips the
two-failure limit, so use it only once you know the cause.

Start with `npm run status`, which shows the last five syncs and their errors.

| Error | Likely cause | What to do |
|---|---|---|
| `INVALID_PASSWORD` | Wrong details in `.env` | Log in on the bank's website, then fix `.env` |
| `CHANGE_PASSWORD` | The bank wants a new password | Change it on the website, then in `.env` |
| `ACCOUNT_BLOCKED` | The bank locked the login | Unlock it with the bank first |
| `WAF_BLOCKED` | The bank blocked automated or too many requests | Wait, ideally until the next day |
| `TIMEOUT`, `NETWORK_ERROR` | Connection problem, or the bank is down | Check the website, then try once later |
| `GENERIC` | Anything else, often a change at the bank | Read the message, then see below |

The message often names the step that failed. For example, `login outcome 4` from Max
means the `login` step got code 4.

- **Failed on a login step:** look in the bank's login files.
- **Logged in, but data is missing or wrong:** look in the bank's data folder, then
  `ScrapeFieldMappings.ts`.

Before fixing it yourself, check whether it's already fixed or reported
[in the project we forked](https://github.com/sergienko4/israeli-bank-scrapers/issues).

### Get a detailed log

This does a **real login**, so run it once, for one source:

```
FORENSIC_TRACE=true LOG_LEVEL=debug RUNS_ROOT=$HOME/bank-runs npm run sync -- max --force
```

Then open the newest `pipeline.log` under `~/bank-runs/pipeline/max/`. A failed step may
include `bankCodes`, the bank's own error numbers.

- Amounts, shops and account numbers are masked by default. Never set
  `PII_REDACTION=off`, and still check a log before sharing it.
- Keep the folder in your home directory. The scraper refuses one that other users
  can write to.
- Delete `~/bank-runs` when you're done.

## Fix and test without a real login

1. **In the fork,** make a branch, and add a test that shows the problem. Then fix it.
   Tests for the three banks are in `src/Tests/Unit/Pipeline/Banks/` and
   `src/Tests/Unit/Pipeline/Registry/Config/`.

   ```
   npm run type-check
   npm run test:unit -- --testPathPatterns='Leumi|/Max|VisaCal'
   ```

   If you changed a shared file, run all of `npm run test:unit`.

2. **Merge it into the fork's `main` and push.** Check that any PR targets
   `NehemiahK`, not `sergienko4`, which GitHub may pick by default.

3. **Build the new copy.** The app installs a prebuilt scraper from `vendor/`, because
   building it needs about 1 GB of memory, which is all the Pi has. On a bigger machine,
   in the fork at the commit you want:

   ```
   npm ci && npm pack
   ```

   Move the `.tgz` it creates into this app's `vendor/`, name it after the commit, and
   delete the old one. Then, in this app:

   ```
   npm install ./vendor/<file>.tgz
   npm test
   npm run type-check
   ```

   `test/max.test.ts` and `test/cal.test.ts` use a fake bank, so no request leaves the
   machine. They're also good examples to copy.

   Commit and push the change. On the Pi, run `git pull`, then
   `bash deploy/pi/setup.sh` to install it.

4. **On the Pi, back up `data/budget.db`,** then do one real sync of the source you
   fixed: `npm run sync -- max --force`.

## Get updates from the original project

The app stays on one exact commit, so nothing changes until you choose to update.
In the fork, on a clean `main`:

```
git fetch upstream
git merge upstream/main
```

Read what changed for the three banks, run the tests above, push, then follow steps 3
and 4. If `upstream` isn't set up, add it first:

```
git remote add upstream https://github.com/sergienko4/israeli-bank-scrapers.git
```

## Updating the scraper

`vendor/` holds a prebuilt copy of the `NehemiahK/israeli-bank-scrapers` fork, named after its
commit, because building it needs more memory than a Pi 3B has. On a bigger machine:

1. In the fork at the commit you want: `npm ci && npm pack`
2. Move the `.tgz` into `vendor/`, named after the commit, and delete the old one.
3. Here: `npm install ./vendor/<file>.tgz`
