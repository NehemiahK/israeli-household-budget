import type { DatabaseSync } from 'node:sqlite';

export const UNCATEGORISED = 'Uncategorised';

/** Not followed by another letter, so a short word only matches whole. */
const END = '(?!\\p{L})';
/**
 * Words that give a category away, in a card company's own name for it or in a shop's name.
 * They match from the start of a word, and the first category that matches wins.
 */
const WORDS: readonly (readonly [category: string, words: string])[] = [
  ['Fees & taxes', `עמלה|עמלת|עמלות|דמי כרטיס|דמי ניהול|ריבית|מס הכנסה|מע"מ|ביטוח לאומי|אגרה|אגרת|קנס${END}|ממשל|עירייה וממשלה|מוצרי (?:אשראי )?m_a_x`],
  ['Insurance', 'ביטוח|הפניקס|insurance'],
  ['Eating out', `מסעד|קפה|בתי קפה|מזון מהיר|פיצה|פיצרי|בורגר|המבורגר|שווארמה|פלאפל|סושי|גליד(?:ה|ות|רי)|ביסקוטי|מאפה נאמן|ארומה|מקדונלד|רולדין|וולט${END}|תן ביס|סיבוס|wolt|10bis|cibus|mcdonald|restaurant|cafe|coffee|pizza|burger`],
  ['Health', `רפוא|בריאות|סופר[ -]?פארם|פארם|בית מרקחת|בתי מרקחת|מרקחת|מכבי שירותי|קרן מכבי|מכבידנט|מגן דוד אדום|כללית|מאוחדת|רופא|מרפא|שיניים|אופטיק|pharm|super-?pharm|clinic|dental`],
  ['Home', 'ריהוט|רהיט|עיצוב הבית|בית וגן|כלי בית|לבית|מוצרי חשמל|חשמל ו?אלקטרוניקה|חשמל ומחשבים|אלקטרוניקה|מחשבים|חומרי בניין|איקאה|הום סנטר|ikea|ksp|furniture'],
  ['Groceries', `מזון|סופר|מכולת|מינימרקט|מרכול|שופרסל|רמי לוי|ויקטורי|יוחננוף|אושר עד|טיב טעם|חצי חינם|יינות ביתן|קרפור|מאפיי?ת|מאפיה|מאפייה|ירקות|פירות|קצבי|נטו חי?סכון|am:pm|supermarket|grocer|carrefour`],
  ['Transport', `רכב|תחבורה|אנרגיה|דלק${END}|תחנת דלק|פז${END}|סונול|דור אלון|אגד${END}|מטרופולין|רב[ -]?קו|מונית|מוניות|פנגו|סלופארק|חניון|חניוני|חניה|חנייה|כביש 6|חוצה צפון|דרך ארץ|מוסך|צמיג|gett${END}|yango|pango|cellopark|fuel|parking|taxi|uber`],
  ['Bills', `חברת החשמל|חשמל|תאגיד|מים${END}|ארנונה|עיריית|גז${END}|אמישראגז|פזגז|סופרגז|בזק|סלקום|פרטנר|פלאפון|גולן טלקום|תקשורת|אינטרנט|ו?ועד בית|ו?אחזקת מבנים|electric|internet`],
  ['Housing', `שכירות|שכר דירה|ל?משכנתא|ל?משכנת${END}|mortgage|rent${END}(?! a)`],
  ['Clothing', `ביגוד|אופנה|הנעלה|הלבשה|נעלי|קסטרו|תמנון${END}|קיווי${END}|zara|h&m|shein|terminal x|cloth|shoes`],
  ['Children & education', `חינוך|השכלה|ל?גיל הרך|חוגים${END}|הפיראט האדום|גן ילדים|צהרון|בית ספר|לימוד|אוניברסיט|צעצוע|ילדים|תינוק|school|toys`],
  ['Pets', 'חיות מחמד|וטרינר|veterinar|pet shop'],
  ['Travel', `תיירות|טיסות|תעופה|מלון${END}|מלונות|נופש|אל על|airbnb|booking|hotel|airline`],
  ['Leisure', `פנאי|בידור|ספורט|תרבות|קולנוע|סינמה|חדר כושר|כושר|פיטנס|דקטלון|decathlon|ספרים|נטפליקס|netflix|spotify|disney|streaming|books|cinema|gym${END}`],
  ['Savings', `חי?סכון|פי?קדון|השקעה|השקעות|גמל${END}|פנסי|השתלמות|savings`],
  ['Loans', 'פי?רעון הלוו?א|החזר הלוו?א|loan repayment'],
  ['Cash', `כספומט|משיכת מזומן|מזומן|מט"ח|atm${END}|cash withdrawal`],
  ['Gifts & donations', `תרומ|עמותת|(?:בית|בתי) ה?כנסת|ישיבת|מתנות|gift|donat`],
  ['Shopping', 'קניות|קוסמטיקה|טיפוח|קרביץ|זול סטוק|לאומי בונוס|amazon|aliexpress|ebay|temu'],
  // Mostly paying people for things, so it is spending, unlike a transfer between accounts.
  ['Bit & PayBox', `ביט${END}|פייבוקס|bit${END}|paybox`],
  ['Transfers', 'העברה|העברת|העברות|transfer'],
];
const PATTERNS = WORDS.map(([category, words]) => [category, new RegExp(`(?<!\\p{L})(?:${words})`, 'iu')] as const);

export const CATEGORIES: readonly string[] = WORDS.map(([category]) => category).sort();

/** Money that went to another account or paid back a loan. It is shown apart from spending. */
const MOVED = new Set(['Loans', 'Savings', 'Transfers']);
export const isMoved = (category: string) => MOVED.has(category);

const guess = (text: string) => PATTERNS.find(([, pattern]) => pattern.test(text))?.[0];
/** Companies' own categories that say nothing: "miscellaneous". */
const EMPTY = new Set(['שונות']);
/** These cover fuel and home bills, or Bit and real transfers, so a name that says which one comes first. */
const VAGUE = new Set(['אנרגיה', 'דלק, חשמל וגז', 'העברת כספים']);
/** A company's own category that fits none of ours is shown as it is, so that nothing is hidden. */
const fromBank = (name: string | null) => name && !EMPTY.has(name) ? guess(name) ?? name : null;

/** One shop is often written with different capitals or spaces. */
export const shopKey = (description: string) => description.trim().replace(/\s+/g, ' ').toLowerCase();

/**
 * Where a category came from: chosen for this transaction or for the shop, sent by the
 * card company, sent for the same shop on another card, or guessed from the shop's name.
 */
export type Source = 'chosen' | 'shop' | 'bank' | 'same shop' | 'name' | 'none';
export interface Categorised { category: string; source: Source }
export interface CategoryRow { description: string; bankCategory: string | null; chosenCategory: string | null }

/** Returns what decides each row's category. A person's choice always beats a bank's or a guess. */
export function categoriser(db: DatabaseSync, rows: readonly CategoryRow[]): (row: CategoryRow) => Categorised {
  const shops = new Map(db.prepare('SELECT shop, category FROM shop_categories').all()
    .map(row => [String(row.shop), String(row.category)]));
  const counts = new Map<string, Map<string, number>>();
  for (const { description, bankCategory } of rows) {
    const category = fromBank(bankCategory);
    if (!category || VAGUE.has(bankCategory!)) continue;
    const seen = counts.get(shopKey(description)) ?? new Map<string, number>();
    counts.set(shopKey(description), seen.set(category, (seen.get(category) ?? 0) + 1));
  }
  const usual = new Map([...counts].map(([shop, seen]) => [shop, [...seen].sort((a, b) => b[1] - a[1])[0]![0]]));
  return ({ description, bankCategory, chosenCategory }) => {
    const shop = shopKey(description);
    const bank: [string | null, Source] = [fromBank(bankCategory), 'bank'];
    const vague = bankCategory !== null && VAGUE.has(bankCategory);
    const options: [string | null | undefined, Source][] = [
      [chosenCategory, 'chosen'], [shops.get(shop), 'shop'], ...(vague ? [] : [bank]),
      [usual.get(shop), 'same shop'], [guess(description), 'name'], bank,
    ];
    const [category, source] = options.find(([name]) => name) ?? [UNCATEGORISED, 'none'];
    return { category: category!, source };
  };
}

/** Saves a choice for one transaction, or for everything from its shop. `null` goes back to automatic. */
export function chooseCategory(
  db: DatabaseSync, { id, description }: { id: number; description: string }, category: string | null, wholeShop: boolean,
): void {
  // A choice for the shop must also show on the row it was made from.
  db.prepare('UPDATE transactions SET category = ? WHERE id = ?').run(wholeShop ? null : category, id);
  if (!wholeShop) return;
  if (category === null) db.prepare('DELETE FROM shop_categories WHERE shop = ?').run(shopKey(description));
  else db.prepare(`INSERT INTO shop_categories (shop, category) VALUES (?, ?)
    ON CONFLICT (shop) DO UPDATE SET category = excluded.category`).run(shopKey(description), category);
}
