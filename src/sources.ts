import { CompanyTypes, createScraper } from '@sergienko4/israeli-bank-scrapers';
import type { Account } from './db.ts';
import type { Company } from './logins.ts';

export interface Credentials { username: string; password: string }
/** Logs in to one company and returns its accounts, with debt as negative balances. */
export type FetchAccounts = (company: Company, credentials: Credentials, from: Date) => Promise<Account[]>;

const COMPANY_IDS = { leumi: CompanyTypes.Leumi, max: CompanyTypes.Max, cal: CompanyTypes.VisaCal } as const;

export const fetchAccounts: FetchAccounts = async (company, { username, password }, startDate) => {
  const isBank = company === 'leumi';
  const result = await createScraper({ companyId: COMPANY_IDS[company], startDate }).scrape({
    // The scraper compares this with the ID Leumi returns, which is in capitals.
    username: isBank ? username.toUpperCase() : username, password,
  });
  if (!result.success) {
    throw new Error(`${result.errorType ?? 'UNKNOWN'}: ${result.errorMessage ?? 'no details'}`);
  }
  if (!result.accounts?.length) throw new Error(`${company} returned no accounts`);
  return result.accounts.map(({ balance, ...account }) => ({
    ...account, currency: 'ILS',
    // A card's coming shekel charge arrives as a positive number; here, debt is negative.
    balance: balance === undefined || isBank ? balance : 0 - balance,
  }));
};
