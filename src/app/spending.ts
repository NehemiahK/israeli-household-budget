import type { DatabaseSync } from 'node:sqlite';
import { CATEGORIES, chooseCategory, shopKey, UNCATEGORISED } from '../categories.ts';
import type { Mode } from '../dashboard/pages.ts';
import { transaction } from '../db.ts';
import { categorisable, loadReport, unsortedShops, type Report } from '../report.ts';
import { cleanName, Refusal } from './forms.ts';
import { categoryPage, sortPage } from './pages.ts';

/** Choosing categories, the only thing that both the app and a phone can change. */
const ONE = /^\/transactions\/(\d+)$/;
/** Far more shops than anyone skips at once, and short enough for an address. */
const MOST_SKIPPED = 300;

/** The list to return to, rebuilt so that it can only ever be one of our own addresses. */
const listAt = (back: string | null) => new URLSearchParams(back ?? '').toString();
const skippedIn = (text: string | null) => (text ?? '').split('-').filter(id => /^\d{1,15}$/.test(id)).slice(-MOST_SKIPPED);

function entryAt(report: Report, id: number) {
  const entry = categorisable(report).find(item => item.id === id);
  if (!entry) throw new Refusal('That transaction is no longer here.', 404);
  return entry;
}

/** The page at this address, or null if it is not about categories. */
export function spendingPage(db: DatabaseSync, path: string, query: URLSearchParams, mode: Mode, now: Date): string | null {
  const id = ONE.exec(path)?.[1];
  if (!id && path !== '/sort') return null;
  const report = loadReport(db, now);
  const all = categorisable(report);
  const used = [...new Set(all.map(entry => entry.category))];
  if (id) {
    const entry = entryAt(report, Number(id));
    const same = all.filter(item => shopKey(item.description) === shopKey(entry.description)).length;
    return categoryPage(report, entry, used, same, listAt(query.get('back')), mode);
  }
  const skipped = skippedIn(query.get('skip'));
  const shops = unsortedShops(report);
  const left = shops.filter(shop => !shop.entries.some(entry => skipped.includes(String(entry.id))));
  const done = all.find(entry => String(entry.id) === query.get('done'));
  return sortPage(report, left, shops.length - left.length, used, skipped, done, mode);
}

/** Saves a choice and returns the address to go to, or null if the form is for something else. */
export function saveSpending(db: DatabaseSync, path: string, form: URLSearchParams, now: Date): string | null {
  const id = Number(ONE.exec(path)?.[1]);
  if (!id) return null;
  const scope = form.get('scope');
  if (scope !== 'shop' && scope !== 'one') throw new Refusal('Choose what to use the category for.');
  const typed = form.get('new')?.trim();
  const picked = typed ? cleanName(typed, 'the category') : form.get('category') ?? '';
  const report = loadReport(db, now);
  const entry = entryAt(report, id);
  // The same name in other capitals is the same category.
  const known = [...CATEGORIES, ...categorisable(report).map(item => item.category)].find(name => name.toLowerCase() === picked.toLowerCase());
  if (picked && !known && !typed) throw new Refusal('Choose a category from the list.');
  if (picked.toLowerCase() === UNCATEGORISED.toLowerCase()) throw new Refusal('Choose another name for the category.');
  transaction(db, () => chooseCategory(db, entry, picked ? known ?? picked : null, scope === 'shop'));
  if (form.get('from') === 'sort') return `/sort?${new URLSearchParams({ skip: skippedIn(form.get('skip')).join('-'), done: String(id) })}`;
  const back = listAt(form.get('back'));
  // Back to the same place in the list, with the changed row marked.
  return `/transactions?${back && `${back}&`}done=${id}#t${id}`;
}
