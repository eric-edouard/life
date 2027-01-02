import { existsSync } from "node:fs";
import { join } from "node:path";

import type { GoogleAccount } from "../../core/gog";
import { latestGoogleAccounts, readGoogleAccounts } from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { HOME } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import type { Holding, Newest, NewRow, SentMail } from "../shared/contract";
import {
  INCOMING_LIMIT,
  normalizedRecipientsOf,
  normalizeMessageId,
  isSentToAny,
} from "../shared/normalize";
import {
  isSkippedMailbox,
  MAIL_HOLDING_SHAPE,
  MAIL_INDEX_SHAPE,
  mailboxName,
  mailIdOf,
  mailIndexFileOf,
  mailRoot,
  parseMailboxUrl,
} from "./mail-lookup";
import { emlxPath, parseEmlx } from "./mail-mime";
import { isNightlyReportMail } from "./mail-nightly-report";

// Apple Mail's local store, every account Mail.app syncs, opened read-only. Never written.

const ACCOUNTS_DB = join(HOME, "Library", "Accounts", "Accounts4.sqlite");
// A whole word of the plain name: "Sent Mail", "Messages envoyés", never "Consent forms" or "À envoyer".
const SENT = /\b(?:sent|envoyes?)\b/i;

export const ACCOUNTS_DB_SHAPE: StoreShape = {
  ZACCOUNT: [
    "Z_PK",
    "ZIDENTIFIER",
    "ZACCOUNTDESCRIPTION",
    "ZUSERNAME",
    "ZPARENTACCOUNT",
  ],
};

/** What Mail holds: how many messages and the first in its index; no message file or body is opened. */
export function readMailHolding(root = mailRoot()): Holding {
  const db = openNativeStore(mailIndexFileOf(root), "mail", MAIL_HOLDING_SHAPE);
  try {
    const r = db
      .query<{ at: number | null; count: number }, []>(
        "select min(date_received) as at, count(*) as count from messages"
      )
      .get();
    return {
      count: r?.count ?? 0,
      earliest:
        r?.at === null || r?.at === undefined
          ? null
          : new Date(r.at * 1000).toISOString(),
      noun: "messages",
    };
  } finally {
    db.close();
  }
}

/** When the newest message in Mail's store came. */
export function newestMail(root = mailRoot()): Newest {
  const db = openNativeStore(mailIndexFileOf(root), "mail", MAIL_INDEX_SHAPE);
  try {
    const r = db
      .query<{ at: number | null }, []>(
        "select max(date_received) as at from messages"
      )
      .get();
    const at = r?.at ?? undefined;
    return { at: at === undefined ? null : new Date(at * 1000).toISOString() };
  } finally {
    db.close();
  }
}

export interface MailAccount {
  /** The address mail reaching it carries (`SourceEvent.account`): its sign-in address when it sends from it or from none, else the first it sends from; none when it has no address. */
  address?: string;
  addresses: string[];
  id: string;
  /** The sign-in address from `Accounts4.sqlite`, when it is an email address. */
  login?: string;
  name: string;
}

/** His own mail addresses, every account's, as Mail knows them. */
export const readMailAddresses = (
  root = mailRoot(),
  accountsDb = ACCOUNTS_DB
) => mailAccounts(root, accountsDb).flatMap((a) => a.addresses);

/** Whether Mail's unreadable store was logged: once a process, so a Mac without Mail doesn't log it on every read. */
let mailUnreadableLogged = false;

/** Apple Mail's accounts, or none when Mail can't be read (logged once a process), so a Mac without Mail never throws. */
export function readMailAccountsOrNone(): MailAccount[] {
  try {
    return mailAccounts();
  } catch (e) {
    if (!mailUnreadableLogged) {
      mailUnreadableLogged = true;
      log("source.read", { ...errorOf(e), ok: false, source: "mail" });
    }
    return [];
  }
}

/** Apple Mail's addresses, or none when Mail can't be read (`readMailAccountsOrNone`). */
export const readMailAddressesOrNone = () =>
  readMailAccountsOrNone().flatMap((a) => a.addresses);

/**
 * His own mail addresses, lower-cased, the one reader of them (Mail's and Gmail's reads, the send):
 * Apple Mail's (`mail`) and the Google accounts gog holds whose token still works (`google`: as `readGoogleAccounts`
 * last read them, for a caller that can't wait; `readOwnMailAddressesNow` reads them first).
 */
export function readOwnMailAddresses(
  google: readonly GoogleAccount[] = latestGoogleAccounts(),
  mail: readonly string[] = readMailAddressesOrNone()
): string[] {
  return [
    ...new Set(
      [...mail, ...google.filter((a) => a.valid).map((a) => a.address)].map(
        (a) => a.toLowerCase()
      )
    ),
  ];
}

/** His own mail addresses, his Google accounts read first: for a caller that can wait (the send's refusal). */
export const readOwnMailAddressesNow = async (google = readGoogleAccounts) =>
  readOwnMailAddresses(await google());

/** Accounts with mail in the store: display name and the owner's addresses (account login + Sent senders). */
export function mailAccounts(
  root = mailRoot(),
  accountsDb = ACCOUNTS_DB
): MailAccount[] {
  const db = openNativeStore(mailIndexFileOf(root), "mail", MAIL_INDEX_SHAPE);
  const accounts = new Map<string, Set<string>>();
  try {
    // Gmail keeps sent mail in All Mail and only labels it Sent.
    const senders = db.query<{ address: string }, [number]>(
      `select distinct lower(a.address) as address
         from messages m join addresses a on a.ROWID = m.sender
        where m.mailbox = ?1 or m.ROWID in (select message_id from labels where mailbox_id = ?1)`
    );
    const mailboxes = db
      .query<{ id: number; url: string }, []>(
        "select ROWID as id, url from mailboxes"
      )
      .all();
    for (const { id, url } of mailboxes) {
      const account = parseMailboxUrl(url)?.account;
      // "local:///..." is On My Mac, not an account.
      if (account === undefined || account === "") {
        continue;
      }
      const addresses = accounts.get(account) ?? new Set<string>();
      accounts.set(account, addresses);
      if (SENT.test(mailboxName(url))) {
        for (const { address } of senders.all(id)) {
          addresses.add(address);
        }
      }
    }
  } finally {
    db.close();
  }
  const names = accountNames(accountsDb);
  return [...accounts].map(([id, addresses]) => {
    const known = names.get(id);
    const login =
      known?.username.includes("@") === true
        ? known.username.toLowerCase()
        : undefined;
    // An account signed in with another address (iCloud's Apple ID) is known by the first it sends from.
    const sentFrom = [...addresses].sort();
    const address =
      login !== undefined && (!sentFrom.length || sentFrom.includes(login))
        ? login
        : sentFrom[0];
    if (login !== undefined) {
      addresses.add(login);
    }
    const sorted = [...addresses].sort();
    return {
      ...(address !== undefined && address !== "" ? { address } : {}),
      addresses: sorted,
      id,
      ...(login !== undefined ? { login } : {}),
      name: known?.name ?? id,
    };
  });
}

// Mail's account folders are named by the Internet Accounts identifier; names live on the parent account.
function accountNames(path: string) {
  const names = new Map<string, { name: string; username: string }>();
  if (!existsSync(path)) {
    return names;
  }
  const db = openNativeStore(path, "mail-accounts", ACCOUNTS_DB_SHAPE);
  try {
    const rows = db
      .query<{ id: string; name: string | null; username: string | null }, []>(
        `select a.ZIDENTIFIER as id,
                coalesce(p.ZACCOUNTDESCRIPTION, a.ZACCOUNTDESCRIPTION) as name,
                coalesce(p.ZUSERNAME, a.ZUSERNAME) as username
           from ZACCOUNT a left join ZACCOUNT p on p.Z_PK = a.ZPARENTACCOUNT`
      )
      .all();
    for (const r of rows) {
      names.set(r.id, {
        name: r.name ?? r.username ?? r.id,
        username: r.username ?? "",
      });
    }
  } finally {
    db.close();
  }
  return names;
}

// --- messages ------------------------------------------------------------------------------------

interface Row {
  bulk: number;
  conversation: number;
  globalId: number;
  header: string | null;
  label: string | null;
  mailbox: string;
  prefix: string | null;
  received: number;
  /** Every recipient's address, one per line (To, Cc and Bcc); null when none. */
  recipients: string | null;
  rowid: number;
  sender: string | null;
  subject: string | null;
  transaction: number;
}

/** A message's id, the same in every mailbox holding a copy: its Message-ID header, else Mail's global id. */
const idOf = (r: Pick<Row, "globalId" | "header">) =>
  mailIdOf(normalizeMessageId(r.header) || r.globalId);

/**
 * The messages Mail first stored from row `from` on (`incoming`): a copy in another mailbox (Gmail's All Mail, a move)
 * shares its global id and is not new. Mail can rebuild its index, renumbering every row: a cursor past its end then
 * starts again at its end (`events.ts`).
 */
export function incomingMail(
  from: number | undefined,
  root = mailRoot(),
  limit = INCOMING_LIMIT
): { end: number; rows: NewRow[] } {
  const db = openNativeStore(mailIndexFileOf(root), "mail", MAIL_INDEX_SHAPE);
  try {
    const end =
      db
        .query<{ end: number }, []>(
          "select coalesce(max(ROWID), 0) + 1 as end from messages"
        )
        .get()?.end ?? 1;
    const rows = db
      .query<
        {
          globalId: number;
          header: string | null;
          received: number;
          row: number;
        },
        [number | null, number]
      >(
        `select m.ROWID as row, m.date_received as received, m.global_message_id as globalId,
                g.message_id_header as header
           from messages m left join message_global_data g on g.ROWID = m.global_message_id
          where m.ROWID >= ? and m.deleted = 0
            and not exists (select 1 from messages x
              where x.global_message_id = m.global_message_id and x.ROWID < m.ROWID)
          order by m.ROWID limit ?`
      )
      .all(from ?? null, limit)
      .map((r) => ({
        at: new Date(r.received * 1000).toISOString(),
        id: idOf(r),
        row: r.row,
      }));
    return { end, rows };
  } finally {
    db.close();
  }
}

/** Messages received at or after `since`, oldest first, with where each is stored. */
function messagesSince(since: Date, root = mailRoot(), before?: Date): Row[] {
  const db = openNativeStore(mailIndexFileOf(root), "mail", MAIL_INDEX_SHAPE);
  try {
    // Mail's own sorting, on a Mac that sorts mail: category 1 is `SourceEvent.transaction`.
    const sorts =
      db
        .query<unknown, []>(
          "select 1 from pragma_table_info('message_global_data') where name = 'model_category'"
        )
        .get() !== null;
    return db
      .query<Row, [number, number | null, number | null]>(
        `select m.ROWID as rowid, m.global_message_id as globalId, m.date_received as received,
                m.conversation_id as conversation, m.subject_prefix as prefix,
                s.subject, a.address as sender, mb.url as mailbox, g.message_id_header as header,
                label.url as label,
                (coalesce(m.list_id_hash, 0) != 0 or coalesce(m.unsubscribe_type, 0) != 0) as bulk,
                ${sorts ? "coalesce(g.model_category, 0) = 1" : "0"} as "transaction",
                (select group_concat(ra.address, char(10)) from recipients r
                   join addresses ra on ra.ROWID = r.address where r.message = m.ROWID) as recipients
           from messages m
           join mailboxes mb on mb.ROWID = m.mailbox
           left join labels l on l.message_id = m.ROWID
           left join mailboxes label on label.ROWID = l.mailbox_id
           left join subjects s on s.ROWID = m.subject
           left join addresses a on a.ROWID = m.sender
           left join message_global_data g on g.ROWID = m.global_message_id
          where m.date_received >= ? and (? is null or m.date_received < ?) and m.deleted = 0
          order by m.date_received`
      )
      .all(
        since.getTime() / 1000,
        before ? before.getTime() / 1000 : null,
        before ? before.getTime() / 1000 : null
      );
  } finally {
    db.close();
  }
}

/** Optional `recipients` field from a newline-separated `recipients` column, lower-cased and trimmed. */
export const recipientsFieldOf = (raw: string | null) => {
  const recipients = normalizedRecipientsOf(raw);
  return recipients.length ? { recipients } : {};
};

/** A mail he sent only to himself: his words to Life, to keep (a mark). `recipients`: one address a line. */
export const isToSelf = (
  sender: string,
  recipients: string | null,
  mine: Set<string>
) => {
  const to = normalizedRecipientsOf(recipients);
  return mine.has(sender) && to.length > 0 && to.every((a) => mine.has(a));
};

/** A mail's chat: its conversation, else its mailbox and subject. */
const chatOf = (r: Row, subject: string) =>
  r.conversation ? `mail:${r.conversation}` : `${r.mailbox}#${subject}`;

// Gmail can store a single All Mail row with either Drafts or Sent only in the label index.
const mailboxesOf = (r: Row): string[] =>
  r.label === null ? [r.mailbox] : [r.mailbox, r.label];
const isSkipped = (r: Row): boolean => mailboxesOf(r).some(isSkippedMailbox);
const isSent = (r: Row): boolean =>
  mailboxesOf(r).some((url) => SENT.test(mailboxName(url)));

const ICLOUD_ADDRESS = /@(?:icloud|me|mac)\.com$/i;

/** His mail since `since`, less the accounts in `gmailReads` and normalized Message-IDs in `skipMessageIds`: gog reads those. */
export function readMail(
  since: Date,
  before?: Date,
  {
    root = mailRoot(),
    accountsDb = ACCOUNTS_DB,
    gmailReads = [],
    skipMessageIds,
  }: {
    root?: string;
    accountsDb?: string;
    gmailReads?: readonly string[];
    skipMessageIds?: ReadonlySet<string>;
  } = {}
): SourceEvent[] {
  const accounts = mailAccounts(root, accountsDb);
  const mine = new Set(
    readOwnMailAddresses(
      undefined,
      accounts.flatMap((a) => a.addresses)
    )
  );
  const addressOf = new Map(accounts.map((a) => [a.id, a.address]));
  const accountOf = (r: Row) =>
    addressOf.get(parseMailboxUrl(r.mailbox)?.account ?? "");
  const gmail = new Set(gmailReads.map((a) => a.toLowerCase()));
  // Match both primary address and sign-in (for Gmail Send-As-only accounts), without skipping iCloud accounts signed in with a Gmail Apple ID.
  const gmailAccountIds = new Set(
    accounts
      .filter(
        (a) =>
          (a.address !== undefined && gmail.has(a.address.toLowerCase())) ||
          (a.login !== undefined &&
            gmail.has(a.login.toLowerCase()) &&
            !(a.address !== undefined && ICLOUD_ADDRESS.test(a.address)))
      )
      .map((a) => a.id)
  );
  const rows = messagesSince(since, root, before).filter(
    (r) => !gmailAccountIds.has(parseMailboxUrl(r.mailbox)?.account ?? "")
  );
  // A message in a skipped mailbox is skipped everywhere: Gmail keeps a draft's copy in All Mail too.
  const seen = new Set(rows.filter(isSkipped).map(idOf));
  const events: SourceEvent[] = [];
  for (const r of rows) {
    const id = idOf(r);
    if (seen.has(id)) {
      continue;
    }
    const headerId = normalizeMessageId(r.header);
    if (headerId !== "" && skipMessageIds?.has(headerId) === true) {
      continue;
    }
    seen.add(id);
    const subject = r.subject ?? "";
    const marked = isToSelf((r.sender ?? "").toLowerCase(), r.recipients, mine);
    if (isNightlyReportMail({ marked }, `${r.prefix ?? ""}${subject}`)) {
      continue;
    }
    const path = emlxPath(root, r.mailbox, r.rowid);
    const read = path !== null ? parseEmlx(path, id) : null;
    const sender = (r.sender ?? "unknown").toLowerCase();
    const fromMe = mine.has(sender);
    const account = accountOf(r);
    events.push({
      ...(account !== undefined && account !== "" ? { account } : {}),
      at: new Date(r.received * 1000).toISOString(),
      bulk: r.bulk === 1,
      chat: chatOf(r, subject),
      ...(subject ? { chatName: subject } : {}),
      ...(r.transaction === 1 ? { transaction: true as const } : {}),
      files: read?.files ?? [],
      fromMe,
      id,
      ...(marked ? { marked: true as const } : {}),
      ...recipientsFieldOf(r.recipients),
      sender: fromMe ? "me" : sender,
      source: "mail",
      text: `${r.prefix ?? ""}${subject}\n${read?.words ?? ""}`.trim(),
    });
  }
  return events;
}

/** His own mail between `since` and `before`, each message once (a copy in a skipped mailbox skips it everywhere). */
function ownSentRows(
  since: Date,
  before: Date | undefined,
  root: string,
  accountsDb: string
) {
  const mine = new Set(
    readOwnMailAddresses(undefined, readMailAddresses(root, accountsDb))
  );
  const rows = messagesSince(since, root, before);
  const skipped = new Set(rows.filter(isSkipped).map(idOf));
  const seen = new Set<string>();
  return rows.flatMap((r) => {
    const id = idOf(r);
    if (
      skipped.has(id) ||
      seen.has(id) ||
      !isSent(r) ||
      isNightlyReportMail(
        {
          marked: isToSelf((r.sender ?? "").toLowerCase(), r.recipients, mine),
        },
        `${r.prefix ?? ""}${r.subject ?? ""}`
      ) ||
      !mine.has((r.sender ?? "").toLowerCase())
    ) {
      return [];
    }
    seen.add(id);
    return [{ id, r }];
  });
}

/** Raw Date headers of the owner's sent mail, sharing the read-once message cache; a missing one is undefined and says nothing. */
export const readSentMailDates = (
  since: Date,
  before: Date,
  root = mailRoot(),
  accountsDb = ACCOUNTS_DB
) =>
  ownSentRows(since, before, root, accountsDb).map(({ id, r }) => {
    const path = emlxPath(root, r.mailbox, r.rowid);
    return {
      date: (path !== null ? parseEmlx(path, id) : undefined)?.date,
    };
  });

/** His own mail since `since`, from any of his accounts, to any of `addresses` (To, Cc or Bcc): `SentMail`. */
export const readMailSentTo = (
  addresses: readonly string[],
  since: Date,
  root = mailRoot(),
  accountsDb = ACCOUNTS_DB
): SentMail[] =>
  ownSentRows(since, undefined, root, accountsDb).flatMap(({ id, r }) =>
    isSentToAny(r.recipients, addresses)
      ? [
          {
            at: new Date(r.received * 1000).toISOString(),
            id,
            subject: `${r.prefix ?? ""}${r.subject ?? ""}`,
          },
        ]
      : []
  );
