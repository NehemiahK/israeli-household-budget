import { CATEGORIES, UNCATEGORISED, type Source } from '../categories.ts';
import { html, longDay, money, type Html } from '../dashboard/html.ts';
import { header, page, syncTime } from '../dashboard/pages.ts';
import { COMPANIES, displayName, type Company, type Login } from '../logins.ts';
import type { Entry } from '../report.ts';
import { MAX_FAILURES, type Run } from '../runs.ts';
import { MIN_PASSWORD } from './auth.ts';
import type { Backup } from './backups.ts';
import { explain } from './explain.ts';

const alert = (text: string | undefined) => text && html`<p class="alert" role="alert">${text}</p>`;
/** Keeps browsers and password managers from filling in the dashboard's own password. */
const secret = (name: string, label: string, autocomplete: string) =>
  html`<label>${label}<input type="password" name="${name}" required maxlength="200" autocomplete="${autocomplete}" data-1p-ignore></label>`;

export function setupPage(problem?: string): string {
  return page('Set up', html`<section class="narrow"><h1>Welcome</h1>
<p>Choose a password for this dashboard. It keeps other people who use this computer out of your spending.</p>${alert(problem)}
<form method="post" action="/setup" class="stack-form">
<label>Setup code<input name="code" required autocomplete="off" spellcheck="false" maxlength="20" autofocus><small>8 letters and numbers, shown where you started the app.</small></label>
<label>New password<input type="password" name="password" required minlength="${MIN_PASSWORD}" maxlength="200" autocomplete="new-password"><small>At least ${MIN_PASSWORD} characters. Don’t reuse a bank password.</small></label>
<label>The same password again<input type="password" name="again" required maxlength="200" autocomplete="new-password"></label>
<button>Continue</button></form></section>`);
}

export function signInPage(problem?: string): string {
  return page('Sign in', html`<section class="narrow"><h1>Budget</h1>${alert(problem)}
<form method="post" action="/signin" class="stack-form"><label>Password<input type="password" name="password" required maxlength="200" autocomplete="current-password" autofocus></label>
<button>Sign in</button></form><p class="hint">Forgot it? The guide explains how to choose a new one. Your data is kept.</p></section>`);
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
  return page('Logins', html`<div class="heading"><h1 class="page">Logins</h1><a class="button" href="/logins/new">Add a login</a></div>${
    message && html`<p class="message" role="status">${message}</p>`}
${states.length === 0 && html`<p class="empty">No logins yet.</p>`}${states.map(loginCard)}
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
  return html`<section class="login"><h2><i class="swatch c${login.colour}"></i><bdi>${displayName(login)}</bdi></h2>
<p class="note">${COMPANIES[login.company] ?? login.company} · ${lastOk ? `Last synced ${syncTime(lastOk)}` : 'Never synced'} · ${transactions.toLocaleString('en-US')} transactions</p>${text}
${!waiting && html`<div class="actions">${ready && !login.paused && (stopped
    ? act('sync', 'Try once more', checkedFirst(login))
    : act('sync', failed ? 'Try again' : 'Sync now'))}${login.paused ? ready && act('resume', 'Resume') : act('pause', 'Pause')}
<a class="quiet-button" href="/logins/${login.id}">${ready ? 'Edit' : 'Enter details'}</a><a class="quiet-button" href="/logins/${login.id}/remove">Remove</a></div>`}</section>`;
}

const PROMISE = html`<p class="hint">The username and password are encrypted and kept on this computer. They are sent only to the company itself, and never shown again.</p>`;

export function newLoginPage(typed: { company?: string; name?: string } = {}, problem?: string): string {
  return page('Add a login', html`<section class="narrow"><h1>Add a login</h1>${alert(problem)}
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
  bank: 'Based on the card company’s own category.', 'same shop': 'The same name has this category on another purchase.',
  name: 'Guessed from the name.', none: 'Nothing here says what it is.',
};

/** `used` are the categories already in the list, which may include ones people added. */
export function categoryPage(entry: Entry, used: readonly string[], same: number, back: string): string {
  const names = [...new Set([...CATEGORIES, ...used])].filter(name => name !== UNCATEGORISED).sort();
  const chosen = entry.categorySource === 'chosen' || entry.categorySource === 'shop';
  const only = entry.categorySource === 'chosen' && same > 1;
  return page('Change category', html`<section class="narrow"><h1><bdi>${entry.description}</bdi></h1>
<p class="note">${longDay(entry.day)} · ${money(Math.abs(entry.amount))}${entry.amount > 0 && ' refund'}</p>
<p>Now <b><bdi>${entry.category}</bdi></b>. ${WHY[entry.categorySource]}</p>
<form method="post" action="/transactions/${entry.id}" class="stack-form"><input type="hidden" name="back" value="${back}">
<label>Category<select name="category"><option value="">Automatic</option>${names.map(name =>
    html`<option value="${name}"${chosen && name === entry.category && html` selected`}>${name}</option>`)}</select></label>
<label>Or a new one<input name="new" maxlength="40" autocomplete="off"></label>
<fieldset><legend>Use it for</legend>
<label class="check"><input type="radio" name="scope" value="shop"${!only && html` checked`}> ${same > 1 ? `All ${same} with this name, and later ones` : 'This one, and later ones with this name'}</label>
<label class="check"><input type="radio" name="scope" value="one"${only && html` checked`}> Only this one</label></fieldset>
<button>Save</button></form><p><a href="/transactions?${back}">Cancel</a></p></section>`, header('transactions', 'app', ''));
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

