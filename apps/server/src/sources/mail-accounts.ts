import { clock } from "../core/clock";
import type { OwnMailAccount } from "./contract";
import { accountsGmailReads } from "./gmail-archive";
import { type MailAccount, readMailAccountsOrNone } from "./mail";

// His mail accounts, each as the address mail reaching it carries (`SourceEvent.account`): what a wait's `account` names.

/**
 * His mail accounts, the one reader of them: the ones Gmail reads (`accountsGmailReads`), with Mail's aliases of each,
 * then Mail's others (none while Mail can't be read), read on the Mac with no network, so a fresh process knows them.
 */
export function readOwnMailAccounts(
  gmail: () => string[] = accountsGmailReads,
  mail: () => MailAccount[] = readMailAccountsOrNone
): OwnMailAccount[] {
  const fromMail = mail().map((a) => ({
    address: a.address?.toLowerCase(),
    addresses: a.addresses.map((x) => x.toLowerCase()),
  }));
  const read = gmail().map((a) => a.toLowerCase());
  // Each address is one account's: an address Gmail reads is never another's alias.
  const own = (address: string, addresses: string[]) => ({
    address,
    addresses: addresses.filter((x) => x === address || !read.includes(x)),
  });
  return [
    ...read.map((address) =>
      own(
        address,
        fromMail.find((a) => a.address === address)?.addresses ?? [address]
      )
    ),
    ...fromMail.flatMap(({ address, addresses }) =>
      address && !read.includes(address) ? [own(address, addresses)] : []
    ),
  ];
}

// ponytail: a second, synchronous memo beside `cached` (async), because the one matcher is synchronous; Mail's read
// takes a tenth of a second and a matcher is made per filter per beat.
let accountsRead: { accounts: OwnMailAccount[]; at: number } | undefined;

/** His mail accounts as read in the last minute. */
export function latestOwnMailAccounts(now = clock().getTime()) {
  if (!accountsRead || now - accountsRead.at > 60_000) {
    accountsRead = { accounts: readOwnMailAccounts(), at: now };
  }
  return accountsRead.accounts;
}
