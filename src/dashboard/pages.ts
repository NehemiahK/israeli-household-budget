import { payeeOf, UNCATEGORISED } from '../categories.ts';
import { displayName, type Login } from '../logins.ts';
import {
  instalmentOf, isLaterPayment, addMonths, monthOf, months, unsortedShops, usualSpent, type Account, type Basis, type Entry, type Kind, type Month, type Report,
} from '../report.ts';
import { html, longDay, longMonth, money, monthName, shortDay, shortMonth, type Html } from './html.ts';

const PAGE_SIZE = 100;
const STALE_MS = 36 * 3_600_000;

const isBank = (login: Login) => login.company === 'leumi';
/** The last digits are only needed where a login has cards, or several bank accounts. */
const isOnly = (report: Report, { login }: Account) =>
  isBank(login) && report.accounts.filter(account => account.login.id === login.id).length === 1;
const accountName = (report: Report, account: Account) =>
  `${displayName(account.login)} ${isOnly(report, account) ? 'account' : account.number.slice(-4)}`;
/** Spending from a bank leaves out its card bills. */
const notCards = (login: Login, name: string) => isBank(login) ? `${name}, not cards` : name;
export const swatch = ({ colour }: Pick<Login, 'colour'>) => html`<i class="swatch c${colour}"></i>`;

function link(path: string, params: Record<string, string | undefined>): string {
  const query = new URLSearchParams(
    Object.entries(params).filter((pair): pair is [string, string] => Boolean(pair[1]))).toString();
  return query ? `${path}?${query}` : path;
}

/** `app` has logins to manage; `phone` shows, and changes only categories; `read` only shows a database. */
export type Mode = 'read' | 'demo' | 'app' | 'phone';
const canSort = (mode: Mode) => mode === 'app' || mode === 'phone';
/** Something to put right, with the page that does it. One about a login replaces what is said about its sync. */
export interface Warning { loginId?: number; text: string; to?: string; action?: string }
type Tab = 'overview' | 'transactions' | 'logins' | 'settings';

export function page(title: string, body: Html, header: Html | false = false, refresh = false): string {
  return html`<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>${title} · Budget</title>
<meta name="viewport" content="width=device-width, viewport-fit=cover"><meta name="color-scheme" content="light dark">${refresh && html`<meta http-equiv="refresh" content="4">`}
<link rel="icon" href="/icon.svg"><link rel="apple-touch-icon" href="/icon.png"><link rel="stylesheet" href="/style.css"><script src="/app.js" defer></script></head>
<body><a class="skip" href="#main">Skip to content</a>
${header}<main id="main">${body}</main></body></html>`.text;
}

/** Shown above the words in the menu on phones. */
const ICONS: Record<Tab, Html> = {
  overview: html`<path d="M5 20v-8M12 20V4M19 20v-5"/>`,
  transactions: html`<path d="M8 6h12M8 12h12M8 18h12M4 6h.01M4 12h.01M4 18h.01"/>`,
  logins: html`<rect x="5" y="11" width="14" height="9" rx="2"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/>`,
  settings: html`<path d="M4 8h9M19 8h1M4 16h1M11 16h9"/><circle cx="16" cy="8" r="3"/><circle cx="8" cy="16" r="3"/>`,
};

export function header(current: Tab, mode: Mode, status: string): Html {
  const nav = (id: Tab, path: string, label: string) =>
    html`<a href="${path}"${current === id && html` aria-current="page"`}><svg viewBox="0 0 24 24" aria-hidden="true">${ICONS[id]}</svg>${label}</a>`;
  return html`<header class="top"><strong>Budget</strong><nav>${nav('overview', '/', 'Overview')}${nav('transactions', '/transactions', 'Transactions')}${
    mode === 'app' && [nav('logins', '/logins', 'Logins'), nav('settings', '/settings', 'Settings')]}</nav>
<span class="synced">${status}</span>${(mode === 'app' || mode === 'phone') && html`<form method="post" action="/signout"><button class="plain">Sign out</button></form>`}</header>`;
}

function layout(title: string, current: Tab, report: Report, body: Html, mode: Mode): string {
  const synced = report.syncs.filter(sync => !sync.login.paused).map(sync => sync.lastOk).filter(at => at !== null).sort()[0];
  return page(title, body, header(current, mode, mode === 'demo' ? 'Demo: made-up data' : synced ? `Synced ${syncTime(synced)}` : 'Not synced yet'));
}

export const syncTime = (at: string) => new Intl.DateTimeFormat('en-GB', {
  timeZone: 'Asia/Jerusalem', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
}).format(new Date(at));

/** Early in a month there is little to see, so open on the one just finished. */
export function defaultMonth(report: Report): string {
  const current = report.today.slice(0, 7);
  const start = report.from.slice(0, 7);
  return Number(report.today.slice(8)) <= 7 && current > start ? addMonths(current, -1) : current;
}

export function overview(report: Report, query: URLSearchParams, mode: Mode = 'read', now = new Date(), warnings: readonly Warning[] = []): string {
  const basis: Basis = query.get('by') === 'bill' ? 'bill' : 'purchase';
  const all = months(report, basis);
  const wanted = query.get('month') ?? defaultMonth(report);
  const index = Math.max(0, all.findIndex(month => month.month === wanted));
  const month = all[index]!;
  const by = basis === 'bill' ? 'bill' : undefined;
  const to = (target: Month | undefined, label: string, arrow: string) => target
    ? html`<a class="step" href="${link('/', { month: target.month, by })}" aria-label="${label}, ${longMonth(target.month)}">${arrow}</a>`
    : html`<span class="step off" aria-hidden="true">${arrow}</span>`;
  const running = month.month === report.today.slice(0, 7);
  const partial = index === 0 && !report.from.endsWith('-01');
  const differing = differingIn(report, month.month, basis);

  const body = html`${notices(report, now, mode, warnings)}
<section class="hero"><div class="controls">
  <div class="stepper">${to(all[index - 1], 'Previous month', '‹')}<h1>${longMonth(month.month)}</h1>${to(all[index + 1], 'Next month', '›')}</div>
  <div class="switch" role="group" aria-label="Count card purchases by">
    <a href="${link('/', { month: month.month })}"${!by && html` aria-current="true"`}>By purchase date</a>
    <a href="${link('/', { month: month.month, by: 'bill' })}"${by && html` aria-current="true"`}>By bill date</a></div></div>
  <div class="figures"><div class="lead"><span class="label">${running ? 'Spent so far' : 'Spent'}</span>
    <b class="huge">${money(month.spent, 0)}</b><span class="note">${comparison(all, index, running, partial, report)}</span>${
    month.moved !== 0 && html`<span class="note">Another <a href="#moved">${money(month.moved, 0)} was moved</a>, not spent</span>`}</div>
  ${report.hasBank && [figure('Money in', money(month.income, 0), 'Into Leumi'),
    figure('Left over', money(month.income - month.spent - month.moved, 0), `${running ? 'So far, after' : 'After'} spending and moves`),
    figure('Leumi balance', report.bank ? money(report.bank.amount, 0) : '–', report.bank ? `On ${shortDay(report.bank.day)}` : 'Not synced yet')]}
  ${nextBills(report)}</div></section>
${folded('Spending by month', chart(report, all, month, by))}
<div class="pair"><section><h2>Where it went</h2>${categoriesList(report, all, month, by, mode)}</section>
<div class="column-stack">${folded('By account', accountsList(report, month, by))}
${folded(`Largest in ${monthName(month.month)}`, largest(report, month, basis, mode))}</div></div>
${folded('Card bills coming', upcomingTable(report), money(-sum(report.upcoming.map(bill => bill.total)), 0))}
${differing.length > 0 && folded('Bills that don’t add up', html`<p class="hint">Leumi paid a different amount from the purchases saved here. The difference is counted in this month’s spending, so the totals still match your bank.</p>
<details><summary>Show ${differing.length === 1 ? 'the bill' : `${differing.length} bills`}</summary>${differingTable(report, differing)}</details>`)}`;
  return layout(longMonth(month.month), 'overview', report, body, mode);
}

/** A section that phones show as its title until it is tapped. Wider screens always show it all. */
const folded = (title: string, body: Html, amount = '') =>
  html`<section class="folds"><h2>${title}</h2><details class="fold"><summary><h2>${title}</h2>${amount && html`<b>${amount}</b>`}</summary>${body}</details></section>`;

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);
const figure = (label: string, value: string, note: string) =>
  html`<div class="figure"><span class="label">${label}</span><b>${value}</b><span class="note">${note}</span></div>`;

/** What leaves the bank next, as the bills after it are for later. */
function nextBills({ upcoming }: Report): Html {
  const [next] = upcoming;
  if (!next) return figure('Next card bills', money(0, 0), 'None coming');
  const due = upcoming.filter(bill => bill.day === next.day);
  const all = money(-sum(upcoming.map(bill => bill.total)), 0);
  return figure('Next card bills', money(-sum(due.map(bill => bill.total)), 0),
    `Due ${shortDay(next.day)}${due.length < upcoming.length ? ` · ${all} in all` : ''}`);
}

function comparison(all: Month[], index: number, running: boolean, partial: boolean, report: Report): string {
  if (partial) return `Data starts on ${longDay(report.from)}`;
  const before = all[index - 1];
  if (!before) return '';
  const usual = usualSpent(all, index, report);
  if (running) return `${monthName(before.month)} came to ${money(before.spent, 0)}${usual === null ? '' : `, and a usual month to ${money(usual, 0)}`}`;
  const than = (other: number, name: string) => {
    const change = all[index]!.spent - other;
    return `${money(Math.abs(change), 0)} ${change < 0 ? 'less' : 'more'} than ${name}`;
  };
  return [than(before.spent, monthName(before.month)), ...(usual === null ? [] : [than(usual, 'usual')])].join(' · ');
}

function notices(report: Report, now: Date, mode: Mode, warnings: readonly Warning[]): Html {
  const replaced = new Set(warnings.map(warning => warning.loginId));
  const syncs = report.syncs.filter(sync => !sync.login.paused && !replaced.has(sync.login.id)).flatMap((sync): Warning[] => {
    const name = displayName(sync.login);
    const warn = (text: string) => [{ loginId: sync.login.id, text, to: `/logins#login-${sync.login.id}`, action: 'See what to do' }];
    if (sync.status === 'failed') return warn(`${name} did not sync on ${syncTime(sync.at)}.`);
    if (sync.lastOk === null) return warn(`${name} has never synced.`);
    return now.getTime() - Date.parse(sync.lastOk) > STALE_MS
      ? warn(`${name} last synced on ${syncTime(sync.lastOk)}.`) : [];
  });
  const problems = [...syncs, ...warnings];
  return html`${problems.length > 0 && html`<div class="notice" role="status"><b>${problems.some(problem => problem.loginId !== undefined) ? 'Some numbers may be out of date' : 'Something needs your attention'}</b><ul>${
    problems.map(({ text, to, action }) => html`<li>${text}${mode === 'app' && to && html` <a href="${to}">${action}</a>`}</li>`)}</ul>${(mode === 'read' || mode === 'demo') &&
    html`<span>Check with <code>npm run status</code> before syncing again.</span>`}</div>`}`;
}

/** Round axis steps: 1, 2 or 5 times a power of ten, about four of them. */
export function axis(highest: number): number[] {
  const rough = Math.max(highest, 100) / 4;
  const power = 10 ** Math.floor(Math.log10(rough));
  const step = [1, 2, 5, 10].map(factor => factor * power).find(size => size >= rough)!;
  return Array.from({ length: Math.ceil(highest / step - 1e-9) + 1 || 1 }, (_, i) => i * step);
}

/**
 * How high the chart must reach. One month far above the rest, such as a house
 * payment, would flatten the others, so its bar is cut short, marked and labelled.
 */
export function chartTop(heights: readonly number[]): number {
  const [highest = 0, second = 0] = heights.toSorted((a, b) => b - a);
  return second > 0 && highest > second * 3 ? second * 1.25 : highest;
}

interface Series { label: string; colour: number; accounts: number[] }

const spentFrom = (month: Month, series: Series) => sum(series.accounts.map(id => month.byAccount.get(id) ?? 0));

/** One series per login that has spending, in the order of their colours, with the grey ones last. */
function seriesOf(report: Report, all: Month[]): Series[] {
  return report.logins.toSorted((a, b) => (a.colour || Infinity) - (b.colour || Infinity) || a.id - b.id)
    .map(login => ({
      label: notCards(login, displayName(login)), colour: login.colour,
      accounts: report.accounts.filter(account => account.login.id === login.id).map(account => account.id),
    })).filter(series => all.some(month => spentFrom(month, series)));
}

/** Logins past the eighth share grey, so in the bars and legend they are one series. */
function foldGrey(series: Series[]): Series[] {
  const grey = series.filter(item => item.colour === 0);
  return grey.length < 2 ? series : [...series.filter(item => item.colour !== 0),
    { label: 'Other logins', colour: 0, accounts: grey.flatMap(item => item.accounts) }];
}

function chart(report: Report, all: Month[], selected: Month, by: string | undefined): Html {
  const series = seriesOf(report, all);
  const stack = foldGrey(series);
  // A month of net refunds on one card has no bar to draw; the table still shows it.
  const height = (month: Month) => sum(stack.map(item => Math.max(0, spentFrom(month, item))));
  const ticks = axis(chartTop(all.map(height)));
  const top = ticks.at(-1)! || 1;
  const percent = (value: number) => (value / top * 100).toFixed(2);
  return html`<div class="legend">${stack.map(item => html`<span>${swatch(item)}${item.label}</span>`)}</div>
<div class="chart"><div class="grid" aria-hidden="true">${ticks.map(tick => html`<span style="bottom:${percent(tick)}%">${money(tick, 0)}</span>`)}</div>
<div class="columns">${all.map(month => html`<a class="column" href="${link('/', { month: month.month, by })}"${month === selected && html` aria-current="true"`} aria-label="${longMonth(month.month)}: ${money(month.spent, 0)} spent">
<span class="plot">${height(month) > top && html`<span class="cut">${money(month.spent, 0)}</span>`}<span class="stack" style="height:${percent(Math.min(top, height(month)))}%">${stack.map(item => {
    const value = spentFrom(month, item);
    return value > 0 && html`<i class="c${item.colour}" style="flex-grow:${value}"></i>`;
  })}</span></span><span class="tick">${shortMonth(month.month)}</span>
<span class="tip" aria-hidden="true"><b>${money(month.spent)}</b><span>${longMonth(month.month)}</span>${series.filter(item => spentFrom(month, item)).map(item =>
    html`<span class="row">${swatch(item)}<b>${money(spentFrom(month, item))}</b> ${item.label}</span>`)}</span></a>`)}</div></div>
<details><summary>Show as a table</summary><div class="scroll"><table><thead><tr><th>Month</th>${series.map(item =>
    html`<th class="n">${item.label}</th>`)}<th class="n">Spent</th><th class="n">Moved</th>${report.hasBank && html`<th class="n">Money in</th>`}</tr></thead><tbody>${all.toReversed().map(month =>
    html`<tr><th>${longMonth(month.month)}</th>${series.map(item => html`<td class="n">${money(spentFrom(month, item))}</td>`)}<td class="n"><b>${money(month.spent)}</b></td><td class="n">${money(month.moved)}</td>${report.hasBank && html`<td class="n">${money(month.income)}</td>`}</tr>`)}</tbody></table></div></details>`;
}

/** Largest first, with what has no category last, as it is work left to do rather than a kind of spending. */
const ranked = (spending: Map<string, number>) => [...spending].filter(([, spent]) => spent !== 0)
  .sort(([a, x], [b, y]) => Number(a === UNCATEGORISED) - Number(b === UNCATEGORISED) || y - x);

/** A list this long is cut to its first few, with the rest a tap away. */
const SHORT_LIST = 5;
const shortened = (items: readonly Html[], list: (items: readonly Html[]) => Html): Html =>
  items.length <= SHORT_LIST + 1 ? list(items)
    : html`${list(items.slice(0, SHORT_LIST))}<details class="rest"><summary>Show ${items.length - SHORT_LIST} more</summary>${list(items.slice(SHORT_LIST))}</details>`;

const bars = (items: readonly Html[]) => html`<ul class="bars">${items}</ul>`;

function categoriesList(report: Report, all: Month[], month: Month, by: string | undefined, mode: Mode): Html {
  const [rows, moved] = [ranked(month.byCategory), ranked(month.movedBy)];
  const unsorted = canSort(mode) ? unsortedShops(report).length : 0;
  const most = Math.max(1, ...rows.map(([, spent]) => spent));
  const totals = new Map<string, number>();
  for (const { byCategory } of all) for (const [name, spent] of byCategory) totals.set(name, (totals.get(name) ?? 0) + spent);
  const newest = all.toReversed();
  const to = (target: Month, category: string) => link('/transactions', { month: target.month, by, category });
  const name = (category: string, spent: number) => html`<a href="${to(month, category)}"><span><bdi>${category}</bdi></span><b>${money(spent, 0)}</b>`;
  return html`${rows.length === 0 ? html`<p class="empty">Nothing spent this month.</p>` : shortened(rows.map(([category, spent]) => html`<li>${name(category, spent)}
<i class="track"><i class="${category === UNCATEGORISED ? 'c0' : 'plain-bar'}" style="width:${Math.max(0, spent / most * 100).toFixed(2)}%"></i></i></a></li>`), bars)}
${unsorted > 0 && html`<p class="hint"><a class="quiet-button" href="/sort">Sort ${unsorted} ${unsorted === 1 ? 'shop' : 'shops'} with no category</a></p>`}
${moved.length > 0 && html`<h3 id="moved">Moved, not spent</h3>${bars(moved.map(([category, amount]) => html`<li>${name(category, amount)}</a></li>`))}
<p class="hint">Savings, loan repayments and transfers between accounts. If one of them was really spending, change its category.</p>`}
<details><summary>Compare months</summary><div class="scroll"><table class="compare"><thead><tr><th>Category</th>${newest.map(item =>
    html`<th class="n">${shortMonth(item.month)}</th>`)}</tr></thead><tbody>${ranked(totals).map(([name]) => html`<tr><th><bdi>${name}</bdi></th>${newest.map(item => {
    const spent = item.byCategory.get(name) ?? 0;
    return html`<td class="n">${spent === 0 ? '–' : html`<a href="${to(item, name)}">${money(spent, 0)}</a>`}</td>`;
  })}</tr>`)}<tr><th>Moved, not spent</th>${newest.map(item => html`<td class="n">${item.moved === 0 ? '–' : money(item.moved, 0)}</td>`)}</tr></tbody></table></div></details>`;
}

function accountsList(report: Report, month: Month, by: string | undefined): Html {
  const rows = report.accounts.map(account => ({ account, spent: month.byAccount.get(account.id) ?? 0 }))
    .filter(row => row.spent !== 0).sort((a, b) => b.spent - a.spent);
  const most = Math.max(1, ...rows.map(row => row.spent));
  if (rows.length === 0) return html`<p class="empty">Nothing spent this month.</p>`;
  return html`${shortened(rows.map(({ account, spent }) => html`<li><a href="${link('/transactions', {
    month: month.month, by, account: String(account.id), kind: 'spending' })}"><span>${notCards(account.login, isOnly(report, account) ? displayName(account.login) : accountName(report, account))}</span><b>${money(spent, 0)}</b>
<i class="track"><i class="c${account.login.colour}" style="width:${Math.max(0, spent / most * 100).toFixed(2)}%"></i></i></a></li>`), bars)}
${month.workPaid > 0 && html`<p class="hint">Work paid another <b>${money(month.workPaid, 0)}</b> on top. It isn’t counted here.</p>`}`;
}

function largest(report: Report, month: Month, basis: Basis, mode: Mode): Html {
  const rows = report.entries.filter(entry => entry.kind === 'spending' && entry.amount < 0 &&
    monthOf(entry, basis) === month.month).sort((a, b) => a.amount - b.amount).slice(0, SHORT_LIST);
  const list = { month: month.month, by: basis === 'bill' ? 'bill' : undefined };
  // Where nothing can be changed there is no page for one purchase, so it is found by its name.
  const to = ({ id, description }: Entry) => id === null || !canSort(mode) ? link('/transactions', { ...list, q: description.slice(0, 100) })
    : link(`/transactions/${id}`, { back: link('', list).slice(1) });
  if (rows.length === 0) return html`<p class="empty">Nothing spent this month.</p>`;
  return html`<ul class="lines">${rows.map(entry => html`<li><a href="${to(entry)}">${swatch(loginOf(report, entry.accountId))}<span class="what"><bdi>${entry.description}</bdi>
<small>${whenOf(entry)} · ${displayName(loginOf(report, entry.accountId))}</small></span><b>${money(-entry.amount)}</b></a></li>`)}</ul>
<a class="more" href="${link('/transactions', list)}">All transactions in ${monthName(month.month)}</a>`;
}

/** Says why an old or repeated purchase is in this month's list. */
export function whenOf(entry: Entry): string {
  const payment = instalmentOf(entry);
  if (payment) return `Payment ${payment.number} of ${payment.total}, billed ${shortDay(entry.billDay)}`;
  return isLaterPayment(entry) ? `Bought ${shortDay(entry.day)}, billed ${shortDay(entry.billDay)}` : shortDay(entry.day);
}

const accountOf = (report: Report, id: number) => report.accounts.find(account => account.id === id)!;
export const loginOf = (report: Report, id: number) => accountOf(report, id).login;
export const nameOf = (report: Report, id: number) => accountName(report, accountOf(report, id));

function upcomingTable(report: Report): Html {
  if (report.upcoming.length === 0) return html`<p class="empty">No card bills are waiting to be paid.</p>`;
  const days = [...Map.groupBy(report.upcoming, bill => bill.day)];
  const table = (groups: typeof days) => html`<div class="scroll"><table class="due"><thead><tr><th>Card</th><th class="n">Purchases</th><th class="n">Amount</th></tr></thead>${groups.map(([day, bills]) =>
    html`<tbody><tr class="day"><th scope="rowgroup">Due ${shortDay(day)}</th><td></td><td class="n"><b>${money(-sum(bills.map(bill => bill.total)))}</b></td></tr>${bills.map(bill =>
      html`<tr><td>${swatch(loginOf(report, bill.accountId))}${nameOf(report, bill.accountId)}${bill.companySays !== undefined &&
        html`<small>${displayName(loginOf(report, bill.accountId))} says ${money(-bill.companySays)}</small>`}</td><td class="n">${bill.transactions}</td><td class="n">${money(-bill.total)}</td></tr>`)}</tbody>`)}</table></div>`;
  const later = days.slice(1);
  return html`${table(days.slice(0, 1))}${later.length > 0 && html`<details><summary>Later bills, ${money(-sum(later.flatMap(([, bills]) => bills).map(bill => bill.total)), 0)}</summary>${table(later)}</details>`}`;
}

/** The bills whose difference counts in this month, so an old one is not shown for ever. */
const differingIn = (report: Report, month: string, basis: Basis) => report.differing.filter(bill =>
  report.entries.some(entry => entry.id === null && entry.accountId === bill.accountId && entry.billDay === bill.day &&
    entry.currency === bill.currency && monthOf(entry, basis) === month));

function differingTable(report: Report, bills: Report['differing']): Html {
  return html`<div class="scroll"><table><thead><tr><th>Bill</th><th>Card</th><th class="n">Purchases here</th><th class="n">Leumi paid</th><th class="n">Difference</th></tr></thead><tbody>${bills.map(bill =>
    html`<tr><td>${shortDay(bill.day)}</td><td>${swatch(loginOf(report, bill.accountId))}${nameOf(report, bill.accountId)}</td><td class="n">${money(-bill.total)}</td><td class="n">${money(-(bill.total + bill.difference!))}</td><td class="n"><b>${money(-bill.difference!)}</b></td></tr>`)}</tbody></table></div>`;
}

const KINDS: Record<string, [label: string, kind: Kind]> = {
  spending: ['Spending', 'spending'], moved: ['Moved, not spent', 'moved'], income: ['Money in', 'income'], bills: ['Card bill payments', 'card payment'],
};

/** Finds text anywhere in the shop or note, or an exact amount such as `120` or `49.90`. */
export function matches(entry: Entry, search: string): boolean {
  const text = search.trim().toLowerCase();
  if (!text) return true;
  if (`${entry.description} ${entry.memo}`.toLowerCase().includes(text)) return true;
  const amount = Number(text.replace(/[₪,\s]/g, ''));
  return Number.isFinite(amount) && amount !== 0 && Math.round(Math.abs(amount) * 100) === Math.abs(entry.amount);
}

export function transactions(report: Report, query: URLSearchParams, mode: Mode = 'read'): string {
  const get = (name: string) => query.get(name) ?? '';
  const [q, month, account, kind, category] = [get('q').slice(0, 100), get('month'), get('account'), get('kind'), get('category')];
  const basis: Basis = get('by') === 'bill' ? 'bill' : 'purchase';
  const found = report.entries.filter(entry =>
    (!month || monthOf(entry, basis) === month) && (!account || String(entry.accountId) === account) &&
    (!category || entry.category === category) && (!KINDS[kind] || entry.kind === KINDS[kind][1]) && matches(entry, q));
  const pages = Math.max(1, Math.ceil(found.length / PAGE_SIZE));
  const page = Math.min(pages, Math.max(1, Math.floor(Number(get('page'))) || 1));
  const shown = found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE);
  const spent = -sum(found.filter(entry => entry.kind === 'spending').map(entry => entry.amount));
  const moved = -sum(found.filter(entry => entry.kind === 'moved').map(entry => entry.amount));
  const income = sum(found.filter(entry => entry.kind === 'income').map(entry => entry.amount));
  const options = [...new Set(report.entries.map(entry => monthOf(entry, basis)))].sort().reverse();
  const option = (value: string, label: string, chosen: string) =>
    html`<option value="${value}"${value === chosen && html` selected`}>${label}</option>`;
  const at = (number: number) => link('/transactions',
    { q, month, account, category, kind, by: basis === 'bill' ? 'bill' : undefined, page: String(number) });
  const back = at(page).split('?')[1] ?? '';
  const on = [month, account, kind, category].filter(Boolean).length;
  const unsorted = canSort(mode) ? unsortedShops(report).length : 0;
  const done = canSort(mode) ? report.entries.find(entry => entry.id !== null && entry.category && String(entry.id) === get('done')) : undefined;
  const categories = [...new Set(report.entries.map(entry => entry.category).filter(Boolean))].sort();

  const body = html`<h1 class="page">Transactions</h1>${done && doneMessage(done, back)}
<form class="filters" action="/transactions" role="search">
  <label class="grow">Search<input type="search" name="q" id="q" value="${q}" placeholder="Shop, note or amount" autocomplete="off" maxlength="100"></label>
  <details class="more-filters"><summary>Filters${on > 0 && ` (${on} on)`}</summary><div>
  <label>Month<select name="month" id="month">${option('', 'All months', month)}${options.map(value => option(value, longMonth(value), month))}</select></label>
  <label>Account<select name="account" id="account">${option('', 'All accounts', account)}${report.accounts.map(item => option(String(item.id), accountName(report, item), account))}</select></label>
  <label>Category<select name="category" id="category">${option('', 'All categories', category)}${categories.map(value => option(value, value, category))}</select></label>
  <label>Type<select name="kind" id="kind">${option('', 'Everything', kind)}${Object.entries(KINDS).map(([value, [label]]) => option(value, label, kind))}</select></label></div></details>
  ${basis === 'bill' && html`<input type="hidden" name="by" value="bill">`}<button>Search</button></form>
<p class="result"><b>${found.length.toLocaleString('en-US')}</b> ${found.length === 1 ? 'transaction' : 'transactions'} · <b>${money(spent)}</b> spent${moved !== 0 && html` · <b>${money(moved)}</b> moved`} · <b>${money(income)}</b> in${
  basis === 'bill' && ' · months by bill date'}${(q || month || account || kind || category) && html` <a href="/transactions">Clear filters</a>`}${unsorted > 0 && html` <a href="/sort">Sort ${unsorted} ${unsorted === 1 ? 'shop' : 'shops'} with no category</a>`}</p>
${shown.length === 0 ? html`<p class="empty">Nothing matches. Try fewer filters.</p>` : html`<div class="panel"><table class="ledger"><thead><tr><th>Date</th><th>Description</th><th>Account</th><th class="n">Amount</th></tr></thead><tbody>${shown.map(entry => ledgerRow(report, entry, canSort(mode) ? back : null))}</tbody></table></div>`}
${pages > 1 && html`<nav class="pages" aria-label="Pages">${page > 1 && html`<a href="${at(page - 1)}">Newer</a>`}<span>Page ${page} of ${pages}</span>${page < pages && html`<a href="${at(page + 1)}">Older</a>`}</nav>`}`;
  return layout('Transactions', 'transactions', report, body, mode);
}

/** Says what a choice did, with a way to change it. */
export function doneMessage(entry: Entry, back: string): Html {
  const payee = payeeOf(entry.memo);
  return html`<p class="message" role="status"><bdi>${payee?.name ?? entry.description}</bdi> is now <b><bdi>${entry.category}</bdi></b>${
    entry.categorySource === 'shop' && ', here and wherever the name is the same'}${entry.categorySource === 'payee' && ', here and in every transfer to this name'}. <a href="${link(`/transactions/${entry.id}`, { back })}">Change it</a></p>`;
}

/** `back` is the list to return to after changing a category; null where nothing can be changed. */
function ledgerRow(report: Report, entry: Entry, back: string | null): Html {
  const payment = instalmentOf(entry);
  const tags = [
    payment !== null && `Payment ${payment.number} of ${payment.total}`,
    entry.kind === 'card payment' && 'Card bill, not counted again',
    entry.kind === 'moved' && 'Moved, not spent',
    entry.kind === 'other currency' && `In ${entry.currency}, not counted`,
    !entry.itemised && 'No details',
    entry.workPaid > 0 && `Work paid ${money(entry.workPaid)}`,
  ].filter(tag => tag !== false);
  const category = entry.category && (back !== null && entry.id !== null
    ? html`<a class="tag" href="${link(`/transactions/${entry.id}`, { back })}" aria-label="Category: ${entry.category}. Change it"><bdi>${entry.category}</bdi></a>`
    : html`<span class="tag"><bdi>${entry.category}</bdi></span>`);
  const amount = entry.kind === 'other currency'
    ? `${money(entry.amount).replace('₪', '')} ${entry.currency}` : `${entry.amount > 0 ? '+' : ''}${money(entry.amount)}`;
  return html`<tr${entry.id !== null && html` id="t${entry.id}"`}${entry.kind === 'card payment' && html` class="quiet"`}><td>${longDay(entry.day)}${entry.company !== 'leumi' &&
    html`<small>Bill ${shortDay(entry.billDay)}</small>`}</td><td class="what"><bdi>${entry.description}</bdi>${entry.memo &&
    html`<small><bdi>${entry.memo}</bdi></small>`} ${category}${tags.map(tag => html`<span class="tag">${tag}</span>`)}</td><td>${swatch(loginOf(report, entry.accountId))}${
    nameOf(report, entry.accountId)}</td><td class="n${entry.amount > 0 && entry.kind !== 'card payment' && ' in'}">${amount}</td></tr>`;
}

export function problem(title: string, detail: string): string {
  return html`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title} · Budget</title><meta name="viewport" content="width=device-width">
<link rel="stylesheet" href="/style.css"></head><body><main><h1 class="page">${title}</h1><p>${detail}</p><p><a href="/">Back to the overview</a></p></main></body></html>`.text;
}
