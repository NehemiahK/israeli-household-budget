import type { Company } from '../logins.ts';
import { COMPANIES } from '../logins.ts';

/** What a failed sync means and what to do, from the error code at the start of its message. */
export function explain(company: Company, error: string | null): string {
  const name = COMPANIES[company] ?? company;
  switch (/^[A-Z_]+/.exec(error ?? '')?.[0]) {
    case 'INVALID_PASSWORD': return `${name} did not accept the username or password. Sign in on ${name}’s own website first, then enter the details again here.`;
    case 'CHANGE_PASSWORD': return `${name} wants you to choose a new password. Change it on ${name}’s website, then enter the new one here.`;
    case 'ACCOUNT_BLOCKED': return `${name} has locked this login. Unlock it with ${name} before trying again here.`;
    case 'INVALID_OTP':
    case 'TWO_FACTOR_RETRIEVER_MISSING': return `${name} asked for a code by SMS, which this app can’t enter yet. See if you can turn that off for your login on ${name}’s website.`;
    case 'WAF_BLOCKED': return `${name} is blocking automatic visits for now. Wait until tomorrow before trying again.`;
    case 'TIMEOUT':
    case 'NETWORK_ERROR': return `${name} could not be reached. Check your internet connection and ${name}’s website, then try once more later.`;
    default: return `Something unexpected happened, often because ${name} changed its website. Check that you can sign in there. If this keeps happening, the app needs an update.`;
  }
}
