import { clock } from "../core/clock";
import { ARCHIVE } from "./archived";
import { accountsIn, readGmailAccounts } from "./gmail-archive";
import { type MailAccount, readMailAccountsOrNone } from "./mail";

// His mail accounts, each as the address mail reaching it carries (`SourceEvent.account`): what a wait's `account` names.

/** One of his mail accounts: the address its mail carries and every address of it, aliases included. */
export interface OwnMailAccount {
  address: string;
  addresses: string[];
}

/**
 * His mail accounts, the one reader of them: Apple Mail's (none while Mail can't be read), then the ones Gmail reads
 * (`readGmail`: the archive's accounts Mail doesn't read), read on the Mac with no network, so a fresh process knows them.
 */
export function readOwnMailAccounts(
  gmail: () => string[] = () => accountsIn(ARCHIVE),
  mail: () => MailAccount[] = readMailAccountsOrNone
): OwnMailAccount[] {
  const fromMail = mail();
  const inMail = fromMail.flatMap((a) => a.addresses);
  return [
    ...fromMail.flatMap(({ address, addresses }) =>
      address ? [{ address, addresses }] : []
    ),
    ...readGmailAccounts(gmail(), () => inMail).map((address) => ({
      address,
      addresses: [address],
    })),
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

/** The account `address` is one of, by its address (`SourceEvent.account`): the account it names first, else one it is an alias of; any case. */
export function accountOf(
  address: string,
  accounts: readonly OwnMailAccount[]
) {
  const x = address.toLowerCase();
  return (
    accounts.find((a) => a.address === x) ??
    accounts.find((a) => a.addresses.includes(x))
  )?.address;
}

/** His accounts as an agent reads them: each one's addresses, aliases joined by "or". */
export const accountsLineOf = (accounts: readonly OwnMailAccount[]) =>
  accounts.map((a) => a.addresses.join(" or ")).join(", ") || "none";
