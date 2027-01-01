import { CATEGORIES, isMoved, payeeOf, UNCATEGORISED, type Source } from '../categories.ts';
import { html, longDay, money, shortDay, type Html } from '../dashboard/html.ts';
import { doneMessage, header, loginOf, nameOf, page, swatch, syncTime, type Mode } from '../dashboard/pages.ts';
import { COMPANIES, displayName, type Company, type Login } from '../logins.ts';
import type { Report, Saved, Shop } from '../report.ts';
import { MAX_FAILURES, type Run } from '../runs.ts';
import { MIN_PASSWORD } from './auth.ts';
import type { Backup } from './backups.ts';
import { explain } from './explain.ts';

const alert = (text: string | undefined) => text && html`<p class="alert" role="alert">${text}</p>`;
/** Keeps browsers and password managers from filling in the dashboard's own password. */
const secret = (name: string, label: string, autocomplete: string) =>
  html`<label>${label}<input type="password" name="${name}" required maxlength="200" autocomplete="${autocomplete}" data-1p-ignore></label>`;

/** Where the page runs, which decides what someone must type to see a code. */
export type Place = 'computer' | 'phone';
const RESET: Record<Place, Html> = {
  computer: html`<li>With Docker, run <code>docker compose exec app node src/app.ts --reset-password</code></li><li>Without it, run <code>npm run reset-password</code></li>`,
  phone: html`<li>On the Pi, run <code>npm run phone -- --reset-password</code></li>`,
};
const CODE: Record<Place, Html> = {
  computer: html`<li>With Docker, run <code>docker compose logs</code></li><li>Without it, look in the window where you ran <code>npm start</code></li>`,
  phone: html`<li>On the Pi, run <code>journalctl -u budget-phone -n 20</code></li>`,
};

const STEPS = ['Choose a password', 'Add your first login', 'Fetch your transactions'];
/** Shown until the first login has synced, so people know what is left. */
const steps = (now: 1 | 2 | 3) => html`<ol class="steps">${STEPS.map((step, i) =>
  html`<li${i + 1 === now && html` aria-current="step"`}${i + 1 < now && html` class="past"`}>${step}${i + 1 < now && html`<span class="unseen"> (done)</span>`}</li>`)}</ol>`;

export function setupPage(problem?: string, place: Place = 'computer'): string {
  return page('Set up', html`<section class="narrow"><h1>Welcome</h1>${place === 'computer' && steps(1)}
<p>Choose a password for this dashboard. It keeps other people ${place === 'computer' ? 'who use this computer' : 'on your Wi-Fi'} out of your spending.</p>${alert(problem)}
<form method="post" action="/setup" class="stack-form">
<label>Setup code<input name="code" required autocomplete="off" spellcheck="false" maxlength="20" autofocus placeholder="ABCD-2345"></label>
<div class="help"><p>To see the code, in the app’s folder:</p><ul class="plain-list">${CODE[place]}</ul></div>
<label>New password<input type="password" name="password" required minlength="${MIN_PASSWORD}" maxlength="200" autocomplete="new-password"><small>At least ${MIN_PASSWORD} characters. Don’t reuse a bank password.</small></label>
<label>The same password again<input type="password" name="again" required maxlength="200" autocomplete="new-password"></label>
<button>Continue</button></form></section>`);
}

export function signInPage(problem?: string, place: Place = 'computer'): string {
  return page('Sign in', html`<section class="narrow"><h1>Budget</h1>${alert(problem)}
<form method="post" action="/signin" class="stack-form"><label>Password<input type="password" name="password" required maxlength="200" autocomplete="current-password" autofocus></label>
<button>Sign in</button></form><details><summary>Forgot it?</summary><div class="help"><p>You can choose a new one, and your data is kept. In the app’s folder:</p><ul class="plain-list">${RESET[place]}</ul>
<p>Then open this page again. It asks for a new setup code. To see that:</p><ul class="plain-list">${CODE[place]}</ul></div></details></section>`);
}

export interface LoginState {
  login: Login;
  latest: Run | null;
  lastOk: string | null;
  failures: number;
  /** Whether its bank details are saved and can be read. */
  ready: boolean;
  waiting: boolean;
  transactions: number;
}

export function loginsPage(states: readonly LoginState[], message?: string): string {
  const waiting = states.some(state => state.waiting);
  const first = states.length > 0 && states.every(state => state.lastOk === null);
  return page('Logins', html`<div class="heading"><h1 class="page">Logins</h1><a class="button" href="/logins/new">Add a login</a></div>${
    message && html`<p class="message" role="status">${message}</p>`}
${first && steps(3)}${states.length === 0 && html`<p class="empty">No logins yet.</p>`}${states.map(loginCard)}
<p class="hint">Each login syncs once a day, between about 6:30 and 8:30 in the morning Israel time, or as soon as this computer is on after that.</p>`,
  header('logins', 'app', waiting ? 'Syncing…' : ''), waiting);
}

/** Asked before any further try once two have failed. */
const checkedFirst = (login: Login) => html`<label class="check"><input type="checkbox" name="checked" value="yes" required> I just signed in on ${COMPANIES[login.company]}’s website and it worked</label>`;

function loginCard(state: LoginState): Html {
  const { login, latest, lastOk, failures, ready, waiting, transactions } = state;
  const stopped = failures >= MAX_FAILURES;
  const failed = latest !== null && failures > 0;
  const text = waiting ? html`<p class="busy">Signing in and fetching transactions. ${lastOk ? 'This usually takes under a minute.' : 'The first time covers about six months and can take a few minutes.'}</p>`
    : login.paused ? html`<p>Paused. It won’t sync until you resume it.</p>`
      : !ready ? html`<p>Its username and password aren’t saved here. Enter them to start syncing.</p>`
        : failed ? html`<p class="alert">${latest.status === 'running' ? 'The last sync was cut short, for example because the app or the computer was turned off.' : explain(login.company, latest.error)}</p>${stopped && html`<p>Syncing has stopped after ${failures} failed tries, because more could lock your account.</p>`}`
          : latest === null && html`<p>Not synced yet.</p>`;
  const act = (action: string, label: string, extra: Html | false = false) =>
    html`<form method="post" action="/logins/${login.id}/${action}">${extra}<button class="quiet-button">${label}</button></form>`;
  return html`<section class="login" id="login-${login.id}"><h2><i class="swatch c${login.colour}"></i><bdi>${displayName(login)}</bdi></h2>
<p class="note">${COMPANIES[login.company] ?? login.company} · ${lastOk ? `Last synced ${syncTime(lastOk)}` : 'Never synced'} · ${transactions.toLocaleString('en-US')} transactions</p>${text}
${!waiting && html`<div class="actions">${ready && !login.paused && (stopped
    ? act('sync', 'Try once more', checkedFirst(login))
    : act('sync', failed ? 'Try again' : 'Sync now'))}${login.paused ? ready && act('resume', 'Resume') : act('pause', 'Pause')}
<a class="quiet-button" href="/logins/${login.id}">${ready ? 'Edit' : 'Enter details'}</a><a class="quiet-button" href="/logins/${login.id}/remove">Remove</a></div>`}</section>`;
}

const PROMISE = html`<p class="hint">The username and password are encrypted and kept on this computer. They are sent only to the company itself, and never shown again.</p>`;

export function newLoginPage(typed: { company?: string; name?: string } = {}, problem?: string, first = false): string {
  return page('Add a login', html`<section class="narrow"><h1>Add ${first ? 'your first login' : 'a login'}</h1>${first && steps(2)}${alert(problem)}
<form method="post" action="/logins" class="stack-form"><fieldset><legend>Company</legend>${(Object.entries(COMPANIES) as [Company, string][]).map(([id, label]) =>
    html`<label class="check"><input type="radio" name="company" value="${id}" required${typed.company === id && html` checked`}> ${label}</label>`)}</fieldset>
<label>Name<input name="name" required maxlength="40" value="${typed.name ?? ''}" autocomplete="off" placeholder="Dana’s Max"><small>Anything that helps you tell it apart.</small></label>
<label>Username<input name="username" required maxlength="200" autocomplete="off" spellcheck="false" autocapitalize="none"><small>The same as on the company’s website.</small></label>
${secret('password', 'Password', 'off')}<button>Save and try it</button></form>
<p class="hint">It signs in once now. Logins that ask for an SMS code don’t work yet.</p>${PROMISE}<p><a href="/logins">Cancel</a></p></section>`, header('logins', 'app', ''));
}

export function editLoginPage(login: Login, ready: boolean, stopped: boolean): string {
  const name = displayName(login);
  return page(name, html`<section class="narrow"><h1><bdi>${name}</bdi></h1>
<h2>${ready ? 'Replace the username and password' : 'Enter the username and password'}</h2>
<form method="post" action="/logins/${login.id}/details" class="stack-form">
<label>${COMPANIES[login.company]} username<input name="username" required maxlength="200" autocomplete="off" spellcheck="false" autocapitalize="none"></label>
${secret('password', `${COMPANIES[login.company]} password`, 'off')}${stopped && checkedFirst(login)}<button>Save and try it</button></form>${PROMISE}
<h2>Name</h2><form method="post" action="/logins/${login.id}/rename" class="stack-form"><label>Name<input name="name" required maxlength="40" value="${login.name}" autocomplete="off"></label><button>Rename</button></form>
<p><a href="/logins">Back to logins</a></p></section>`, header('logins', 'app', ''));
}

export function removeLoginPage(login: Login, transactions: number): string {
  return page('Remove a login', html`<section class="narrow"><h1>Remove <bdi>${displayName(login)}</bdi>?</h1>
<p>Its saved username and password are deleted either way.</p>
<form method="post" action="/logins/${login.id}/remove" class="stack-form"><fieldset><legend>Its ${transactions.toLocaleString('en-US')} transactions</legend>
<label class="check"><input type="radio" name="history" value="keep" checked> Keep them. The login stays in the list, paused.</label>
<label class="check"><input type="radio" name="history" value="delete"> Delete them from the dashboard. Totals will change. A backup is saved first, so they stay in your backups.</label></fieldset>
<button>Remove</button></form><p><a href="/logins">Cancel</a></p></section>`, header('logins', 'app', ''));
}

const WHY: Record<Source, string> = {
  chosen: 'You chose this for this transaction.', shop: 'You chose this for everything with this name.',
  payee: 'You chose this for every transfer to this name.',
  bank: 'Based on the card company’s own category.', 'same shop': 'The same name has this category on another purchase.',
  name: 'Guessed from the name.', none: 'Nothing here says what it is.',
};

/** Where a choice is sent, and what goes with it. */
interface Choice { id: number; hidden: Record<string, string>; scope: Html }

/** One tap on a category saves it. A new name has its own form, so that Enter there can't pick a category. */
function choices({ id, hidden, scope }: Choice, used: readonly string[], chosen: string | null): Html {
  const names = [...new Set([...CATEGORIES, ...used])].filter(name => name !== UNCATEGORISED).sort();
  const extra = Object.entries(hidden).map(([name, value]) => html`<input type="hidden" name="${name}" value="${value}">`);
  const group = (items: readonly string[]) => html`<div class="choices">${items.map(name =>
    html`<button name="category" value="${name}"${name === chosen && html` class="chosen" aria-pressed="true"`}><bdi>${name}</bdi></button>`)}</div>`;
  return html`<form method="post" action="/transactions/${id}" class="choose">${extra}${scope}
<h2>Spending</h2>${group(names.filter(name => !isMoved(name)))}<h2>Moved, not spent</h2>${group(names.filter(isMoved))}${
    chosen !== null && html`<p><button class="quiet-button" name="category" value="">Undo my choice</button></p>`}</form>
<details><summary>Add a new category</summary><form method="post" action="/transactions/${id}" class="stack-form">${extra}
<label>Name<input name="new" required maxlength="40" autocomplete="off"></label>${scope}<button>Save</button></form></details>`;
}

/** `used` are the categories already in the list, which may include ones people added. */
export function categoryPage(report: Report, entry: Saved, used: readonly string[], same: number, back: string, mode: Mode): string {
  const payee = payeeOf(entry.memo);
  const chosen = ['chosen', 'payee', 'shop'].includes(entry.categorySource);
  const all = payee
    ? html`${same > 1 ? `All ${same} transfers` : 'This one, and later transfers'} to <bdi>${payee.name}</bdi>${same > 1 && ', and later ones'}`
    : same > 1 ? `All ${same} with this name, and later ones` : 'This one, and later ones with this name';
  const only = entry.categorySource === 'chosen' && same > 1;
  const scope = html`<fieldset><legend>Use it for</legend>
<label class="check"><input type="radio" name="scope" value="shop"${!only && html` checked`}> <span>${all}</span></label>
<label class="check"><input type="radio" name="scope" value="one"${only && html` checked`}> Only this one</label></fieldset>`;
  return page('Change category', html`<section class="narrow"><h1><bdi>${payee?.name ?? entry.description}</bdi></h1>
<p class="note">${longDay(entry.day)} · ${money(Math.abs(entry.amount))}${entry.amount > 0 && ' refund'} · ${swatch(loginOf(report, entry.accountId))}${nameOf(report, entry.accountId)}${
    entry.company !== 'leumi' && ` · Bill ${shortDay(entry.billDay)}`}</p>${entry.memo && html`<p class="note"><bdi>${entry.memo}</bdi></p>`}
<p>Now <b><bdi>${entry.category}</bdi></b>. ${WHY[entry.categorySource]} Choose another:</p>
${choices({ id: entry.id, hidden: { back }, scope }, used, chosen ? entry.category : null)}
<p><a href="/transactions?${back}#t${entry.id}">Back to transactions</a></p></section>`, header('transactions', mode, ''));
}

const shops = (count: number) => `${count} ${count === 1 ? 'shop' : 'shops'}`;

/** One shop at a time, the most money first. `skipped` holds one transaction from each shop put off. */
export function sortPage(report: Report, left: readonly Shop[], putOff: number, used: readonly string[], skipped: readonly string[], done: Saved | undefined, mode: Mode): string {
  const message = done && done.category !== UNCATEGORISED && doneMessage(done, '');
  const [shop] = left;
  if (!shop) return page('Sort spending', html`${message}<section class="narrow"><h1>${putOff > 0 ? 'That’s the last one' : 'Everything has a category'}</h1>
${putOff > 0 && html`<p>You skipped ${shops(putOff)}. <a href="/sort">Go through ${putOff === 1 ? 'it' : 'them'} again</a></p>`}<p><a class="button" href="/">See the overview</a></p></section>`, header('transactions', mode, ''));
  const [first] = shop.entries as [Saved, ...Saved[]];
  const skip = skipped.join('-');
  const paid = shop.entries.reduce((total, entry) => total + entry.workPaid, 0);
  const memos = [...new Set(shop.entries.map(entry => entry.memo).filter(Boolean))].slice(0, 2);
  return page('Sort spending', html`${message}<section class="narrow"><p class="note">${shops(left.length)} left, the most money first</p>
<h1><bdi>${shop.description}</bdi></h1>
<p><b>${money(shop.spent)}</b> in ${shop.entries.length} ${shop.entries.length === 1 ? 'purchase' : 'purchases'}${paid > 0 && `, and work paid ${money(paid)}`}</p>
<ul class="lines">${shop.entries.slice(0, 3).map(entry => html`<li>${swatch(loginOf(report, entry.accountId))}<span class="what">${longDay(entry.day)}<small>${nameOf(report, entry.accountId)}</small></span><b>${money(-entry.amount)}</b></li>`)}</ul>
${memos.map(memo => html`<p class="note"><bdi>${memo}</bdi></p>`)}
<p class="actions"><a class="quiet-button" href="/sort?skip=${[...skipped, first.id].join('-')}">Skip for now</a><a href="/transactions?${new URLSearchParams({ q: shop.description.slice(0, 100) }).toString()}">${
    shop.entries.length > 1 ? 'They aren’t all the same' : 'Find it in the list'}</a></p>
${choices({ id: first.id, hidden: { from: 'sort', skip, scope: 'shop' }, scope: html`` }, used, null)}</section>`, header('transactions', mode, ''));
}

const size = (bytes: number) => bytes < 1_000_000 ? `${Math.ceil(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`;
const backupName = (name: string) => name.startsWith('before-restore') ? 'Before a restore' : name.startsWith('before-removal') ? 'Before removing a login' : 'Daily';
const consent = html`<label class="check"><input type="checkbox" name="sure" value="yes" required> Replace what is here now. I’ll need to enter my bank logins again.</label>`;

export function settingsPage(backups: readonly Backup[], message?: string, problem?: string): string {
  return page('Settings', html`<h1 class="page">Settings</h1>${message && html`<p class="message" role="status">${message}</p>`}${alert(problem)}
<section><h2>Backups</h2><p>A checked copy is saved every day, and the last 30 are kept on this computer. Download one now and then and keep it somewhere else, in case the computer breaks. Anyone who opens the file can read your transactions. Bank logins and passwords are never in it.</p>
<p><a class="button" href="/settings/backup">Download a backup now</a></p>
${backups.length > 0 && html`<details><summary>Go back to an earlier copy</summary><form method="post" action="/settings/restore-saved" class="stack-form">
<label>Copy<select name="name">${backups.map(({ name, at, bytes }) => html`<option value="${name}">${syncTime(at.toISOString())} · ${backupName(name)} · ${size(bytes)}</option>`)}</select></label>${consent}<button>Restore this copy</button></form></details>`}
<details><summary>Restore a downloaded backup</summary><form method="post" action="/settings/restore" enctype="multipart/form-data" class="stack-form">
<label>File<input type="file" name="file" accept=".db" required></label>${consent}<button>Restore this file</button></form></details></section>
<section><h2>Password</h2><form method="post" action="/settings/password" class="stack-form">
<label>Current password<input type="password" name="current" required maxlength="200" autocomplete="current-password"></label>
<label>New password<input type="password" name="password" required minlength="${MIN_PASSWORD}" maxlength="200" autocomplete="new-password"></label>
<label>The new password again<input type="password" name="again" required maxlength="200" autocomplete="new-password"></label><button>Change password</button></form></section>
<section><h2>What is protected, and what isn’t</h2><ul class="plain-list">
<li>Everything stays on this computer. The app contacts only your bank and card companies.</li>
<li>Bank logins are encrypted, and the key is in a different folder. A copied database or backup does not reveal them.</li>
<li>Transactions are not encrypted. Turn on your computer’s disk encryption, such as FileVault or BitLocker.</li>
<li>Someone with full access to this computer, or a harmful program running on it, could still get at everything, bank logins included.</li></ul></section>`,
  header('settings', 'app', ''));
}

