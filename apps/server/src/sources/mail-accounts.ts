import { accountsGmailReads } from "./gmail-archive";
import { type MailAccount, readMailAccountsOrNone } from "./mail";
import { mergeOwnMailAccounts, type OwnMailAccount } from "./normalize";

// His mail accounts, each as the address mail reaching it carries (`SourceEvent.account`): what a wait's `account` names.

/**
 * His mail accounts, the one reader of them: the ones Gmail reads (`accountsGmailReads`), with Mail's aliases of each,
 * then Mail's others (none while Mail can't be read), read on the Mac with no network, so a fresh process knows them.
 */
export function readOwnMailAccounts(
  gmail: () => string[] = accountsGmailReads,
  mail: () => MailAccount[] = readMailAccountsOrNone
): OwnMailAccount[] {
  return mergeOwnMailAccounts(gmail(), mail());
}
