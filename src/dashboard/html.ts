/** Markup that is safe to send. Everything else is escaped on its way into a page. */
export class Html {
  readonly text: string;
  constructor(text: string) { this.text = text; }
}
type Value = Html | string | number | null | undefined | false | readonly Value[];

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

function render(value: Value): string {
  if (value === null || value === undefined || value === false) return '';
  if (value instanceof Html) return value.text;
  if (Array.isArray(value)) return value.map(render).join('');
  return String(value).replace(/[&<>"']/g, char => ESCAPES[char]!);
}

/** Builds markup; shop names and notes come from the banks, so every value is escaped. */
export function html(parts: TemplateStringsArray, ...values: Value[]): Html {
  return new Html(parts.reduce((out, part, i) => out + render(values[i - 1]) + part));
}

const number = (agorot: number, digits: number) => (Math.abs(agorot) / 100)
  .toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });

/** `₪1,234.50`, with a real minus sign. */
export function money(agorot: number, digits: 0 | 2 = 2): string {
  const text = number(agorot, digits);
  return `${agorot < 0 && /[1-9]/.test(text) ? '−' : ''}₪${text}`;
}

const format = (options: Intl.DateTimeFormatOptions) => {
  const formatter = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', ...options });
  return (day: string) => formatter.format(new Date(day.length === 7 ? `${day}-01` : day));
};
export const shortDay = format({ day: 'numeric', month: 'short' });
export const longDay = format({ day: 'numeric', month: 'short', year: 'numeric' });
/** Always three letters; British English would write "Sept". */
export const shortMonth = (day: string) => monthName(day).slice(0, 3);
export const monthName = format({ month: 'long' });
export const longMonth = format({ month: 'long', year: 'numeric' });
