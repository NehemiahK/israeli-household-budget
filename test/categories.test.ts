import assert from 'node:assert/strict';
import { test } from 'node:test';
import { categoriser, chooseCategory, payeeOf } from '../src/categories.ts';
import { openDb, saveAccounts, type Txn } from '../src/db.ts';
import { demoDb } from '../src/demo.ts';
import { addLogin, type Company } from '../src/logins.ts';
import { loadReport, months } from '../src/report.ts';
import { finishRun, startRun } from '../src/runs.ts';

const NOW = new Date('2026-06-20T09:00:00Z');
const txn = (identifier: number, description: string, category?: string, over: Partial<Txn> = {}): Txn => ({
  identifier, description, category, date: '2026-06-01T09:00:00Z', processedDate: '2026-07-02T09:00:00Z',
  originalAmount: -10, originalCurrency: 'ILS', chargedAmount: -10, status: 'completed', ...over,
});

function sync(db: ReturnType<typeof openDb>, id: number, txns: Txn[], now = NOW) {
  const start = startRun(db, { id, name: 'x' }, true, now);
  assert.ok('runId' in start);
  saveAccounts(db, id, start.runId, start.from, [{ accountNumber: '1', currency: 'ILS', txns }]);
  finishRun(db, start.runId);
  return start.from.toISOString().slice(0, 10);
}
const categories = (db: ReturnType<typeof openDb>) => Object.fromEntries(
  loadReport(db, NOW).entries.map(entry => [entry.id, `${entry.category}: ${entry.categorySource}`]));

test('names and card company categories land in one list', () => {
  const db = openDb(':memory:');
  const categorise = categoriser(db, []);
  const of = (description: string, bankCategory: string | null = null) =>
    categorise({ description, memo: '', bankCategory, chosenCategory: null }).category;
  // Different companies' names for one thing become one category.
  for (const name of ['מסעדות', 'מסעדות, קפה וברים', 'מזון מהיר']) assert.equal(of('x', name), 'Eating out', name);
  for (const name of ['מזון ומשקאות', 'מזון וצריכה']) assert.equal(of('x', name), 'Groceries', name);
  assert.deepEqual([of('x', 'אנרגיה'), of('x', 'ביטוח ופיננסים'), of('x', 'עיצוב הבית'), of('x', 'העברת כספים')],
    ['Transport', 'Insurance', 'Home', 'Transfers']);
  assert.equal(of('x', 'מוסדות'), 'מוסדות');
  // Every category Max has, except "miscellaneous", which leaves it to the shop's name.
  const max = ['ביטוח', 'דלק, חשמל וגז', 'אופנה', 'עיצוב הבית', 'טיסות ותיירות', 'חשמל ומחשבים', 'מזון וצריכה', 'ספרים ודפוס',
    'פנאי, בידור וספורט', 'תחבורה ורכבים', 'עירייה וממשלה', 'רפואה ובתי מרקחת', 'שירותי תקשורת', 'מוצרי אשראי m_a_x', 'משיכת מזומן',
    'העברת כספים', 'חיות מחמד', 'קוסמטיקה וטיפוח', 'מסעדות, קפה וברים', 'מט"ח', 'מוצרי m_a_x'];
  assert.deepEqual(max.map(name => of('x', name)), ['Insurance', 'Transport', 'Clothing', 'Home', 'Travel', 'Home', 'Groceries', 'Leisure',
    'Leisure', 'Transport', 'Fees & taxes', 'Health', 'Bills', 'Fees & taxes', 'Cash', 'Transfers', 'Pets', 'Shopping', 'Eating out', 'Cash', 'Fees & taxes']);
  assert.deepEqual([of('Red Pizza', 'שונות'), of('x', 'שונות')], ['Eating out', 'Uncategorised']);
  // Fuel and electricity share one category there, so the name decides.
  assert.deepEqual([of('חברת החשמל', 'דלק, חשמל וגז'), of('פז', 'דלק, חשמל וגז')], ['Bills', 'Transport']);
  assert.deepEqual(['סופר-פארם דיזנגוף', 'סופר יודה', 'חברת החשמל', 'ביטוח לאומי', 'פז תל אביב', 'NETFLIX.COM'].map(name => of(name)),
    ['Health', 'Groceries', 'Bills', 'Fees & taxes', 'Transport', 'Leisure']);
  const shops: Record<string, string[]> = {
    'Loans': ['פרעון הלוואה', 'פירעון הלוואה', 'החזר הלואה'], 'Housing': ['לאומי למשכנת-י', 'תשלום משכנתא'],
    'Health': ['מגן דוד אדום', 'מכבידנט חיפה', 'קרן מכבי-י'], 'Clothing': ['תמנון חיפה', 'קיווי'],
    'Shopping': ['קרביץ ישראל', 'זול סטוק', 'לאומי בונוס'], 'Leisure': ['דקטלון ישראל', 'אקמי פיטנס'],
    'Children & education': ['הפיראט האדום', 'חוגים לכולם', 'מרכז לגיל הרך', 'השכלה גבוהה'],
    'Eating out': ['אקמי גלידות', 'גלידריה', 'ביסקוטי', 'מאפה נאמן'], 'Transport': ['צמיגי אקמי', 'חניוני אקמי'],
    'Bills': ['ניהול ואחזקת מבנים'], 'Gifts & donations': ['בית כנסת אקמי', 'בית הכנסת הגדול', 'ישיבת אקמי'],
  };
  for (const [category, names] of Object.entries(shops)) for (const name of names) assert.equal(of(name), category, name);
  // Bit often pays for things, whatever the card company calls it; other transfers only move money.
  for (const name of ['BIT', 'PAYBOX', 'העברה ב BIT']) assert.equal(of(name, 'העברת כספים'), 'Bit & PayBox', name);
  assert.deepEqual([of('העברה דיגיטל'), of('x', 'העברת כספים'), of('נטו חסכון')], ['Transfers', 'Transfers', 'Groceries']);
  // Money lent to you is not a repayment.
  assert.equal(of('העמדת הלוואה'), 'Uncategorised');
  // Short words inside longer ones are not a match.
  for (const name of ['פזית', 'Orbit', 'Brent', 'גזר', 'תמנונים', 'משכנתי', 'Shop']) assert.equal(of(name), 'Uncategorised', name);
});

test('a choice beats the card company, which beats the same shop elsewhere, which beats a guess', () => {
  const db = openDb(':memory:');
  const [cal, max] = (['cal', 'max'] as Company[]).map(company => addLogin(db, { company, name: company })) as [number, number];
  sync(db, cal, [txn(1, 'Blue Pizza', 'אופנה'), txn(2, 'Corner')]);
  sync(db, max, [txn(3, 'BLUE  pizza'), txn(4, 'Red Pizza')]);
  assert.deepEqual(categories(db), { 1: 'Clothing: bank', 2: 'Uncategorised: none', 3: 'Clothing: same shop', 4: 'Eating out: name' });
  chooseCategory(db, { id: 3, description: 'BLUE  pizza', memo: '' }, 'Cash', true);
  chooseCategory(db, { id: 1, description: 'Blue Pizza', memo: '' }, 'Travel', false);
  assert.deepEqual([categories(db)[1], categories(db)[3]], ['Travel: chosen', 'Cash: shop']);
  // The next sync keeps both choices.
  sync(db, cal, [txn(1, 'Blue Pizza', 'אופנה')]);
  assert.deepEqual([categories(db)[1], categories(db)[3]], ['Travel: chosen', 'Cash: shop']);
});

test('a transfer says who it went to, and only a transfer does', () => {
  assert.deepEqual(payeeOf('העברה אל: דנה  לדוגמה 10-123-000456789 חוג'), { key: 'to: 10-123-000456789', name: 'דנה לדוגמה' });
  assert.deepEqual(payeeOf('העברה אל: דנה לדוגמה 10-123-000456789'), { key: 'to: 10-123-000456789', name: 'דנה לדוגמה' });
  assert.deepEqual(payeeOf('העברה לנועם דוגמה'), { key: 'to: נועם דוגמה', name: 'נועם דוגמה' });
  for (const memo of ['', 'מתקציב העבודה', 'העברה מאת: דנה לדוגמה 10-123-000456789 חוג', 'העברה אל: דנה לדוגמה', 'העברה ל']) assert.equal(payeeOf(memo), null, memo);
});

test('a choice for one payee leaves other transfers alone, and covers later ones', () => {
  const db = openDb(':memory:');
  const leumi = addLogin(db, { company: 'leumi', name: 'leumi' });
  const to = (id: number, memo: string) => txn(id, 'העברה דיגיטל', undefined, { memo });
  const [dana, other] = ['העברה אל: דנה לדוגמה 10-123-000456789', 'העברה אל: נועם דוגמה 10-123-000000001 מתנה'];
  sync(db, leumi, [to(1, `${dana} ינואר`), to(2, other)]);
  const choose = (id: number, memo: string, category: string | null) => chooseCategory(db, { id, description: 'העברה דיגיטל', memo }, category, true);
  choose(1, dana, 'Children & education');
  sync(db, leumi, [to(1, `${dana} ינואר`), to(2, other), to(3, `${dana} פברואר`)]);
  const named = () => Object.values(categories(db));
  assert.deepEqual(named(), ['Children & education: payee', 'Transfers: name', 'Children & education: payee']);
  const [june] = months(loadReport(db, NOW), 'purchase').slice(-1);
  assert.deepEqual([june!.spent, june!.moved], [2000, 1000]);
  choose(3, dana, null);
  assert.deepEqual(named(), ['Transfers: name', 'Transfers: name', 'Transfers: name']);
  // A choice made for the shared name, before payees were told apart, still counts and can be undone.
  db.exec("INSERT INTO shop_categories VALUES ('העברה דיגיטל', 'Home')");
  choose(1, dana, 'Pets');
  assert.deepEqual(named(), ['Pets: payee', 'Home: shop', 'Pets: payee']);
  choose(1, dana, null);
  assert.deepEqual(named(), ['Home: shop', 'Home: shop', 'Home: shop']);
  choose(1, dana, null);
  assert.deepEqual(named(), ['Transfers: name', 'Transfers: name', 'Transfers: name']);
});

test('only money spent or moved has a category, and categories add up to what was spent', () => {
  const report = loadReport(demoDb(NOW), NOW);
  for (const entry of report.entries) assert.equal(entry.category !== '', entry.kind === 'spending' || entry.kind === 'moved');
  for (const month of months(report, 'purchase')) {
    assert.equal([...month.byCategory.values()].reduce((sum, spent) => sum + spent, 0), month.spent);
    assert.equal([...month.movedBy.values()].reduce((sum, moved) => sum + moved, 0), month.moved);
  }
});

test('card purchases saved before categories are fetched once more, and only once', () => {
  const db = openDb(':memory:');
  const cal = addLogin(db, { company: 'cal', name: 'cal' });
  const leumi = addLogin(db, { company: 'leumi', name: 'leumi' });
  const max = addLogin(db, { company: 'max', name: 'max' });
  for (const id of [cal, leumi, max]) assert.equal(sync(db, id, [txn(id, 'Corner')]), '2025-12-22');
  db.exec('UPDATE transactions SET bank_category = NULL');
  const later = new Date('2026-06-21T09:00:00Z');
  assert.equal(sync(db, leumi, [txn(leumi, 'Corner')], later), '2026-05-21');
  assert.equal(sync(db, max, [txn(max, 'Corner')], later), '2025-12-23');
  // Even when a company sends no category at all, it is not asked for the whole period again.
  assert.equal(sync(db, cal, [txn(cal, 'Corner')], later), '2025-12-23');
  assert.equal(sync(db, cal, [txn(cal, 'Corner', 'מסעדות')], later), '2026-05-22');
  assert.equal(db.prepare('SELECT count(*) AS n FROM transactions').get()!.n, 3);
  // A category that goes missing later is kept.
  sync(db, cal, [txn(cal, 'Corner')], later);
  assert.equal(categories(db)[1], 'Eating out: bank');
});
