import { existsSync, readdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import {
  type GoogleAccount,
  latestGoogleAccounts,
  readGoogleAccounts,
} from "../core/gog";
import { htmlTextOf } from "../core/html-text";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { HOME } from "../core/platform";
import { openReadOnly } from "../core/sqlite";
import type { SourceEvent, SourceFile } from "../records/source";
import type { Holding, MessageAt, Newest, NewRow, SentMail } from "./contract";
import { isSentToAny, sourceFile } from "./contract";

// Apple Mail's local store, every account Mail.app syncs, opened read-only. Never written.

const MAIL = join(HOME, "Library", "Mail");
const ACCOUNTS_DB = join(HOME, "Library", "Accounts", "Accounts4.sqlite");
// A whole word of the plain name: "Sent Mail", "Messages envoyés", never "Consent forms" or "À envoyer".
const SENT = /\b(?:sent|envoyes?)\b/i;
// Drafts were never sent: read as mail, an unsent draft would pass for something he wrote to someone.
const SKIP =
  /junk|spam|trash|corbeille|deleted|supprim|indesirable|draft|brouillon/i;
const VERSION_DIR = /^V\d+$/;
const MAILBOX_URL = /^\w+:\/\/([^/]+)\/(.*)$/;
const BLANK_LINE = /\r?\n\r?\n/;
const LEADING_BLANK_LINE = /^\r?\n\r?\n/;
const LEADING_NEWLINE = /^\r?\n/;
const FOLDED = /\r?\n[ \t]+/g;
const NEWLINE = /\r?\n/;

/** The newest `~/Library/Mail/V<n>` directory. */
export function mailRoot(base = MAIL): string {
  const versions = readdirSync(base)
    .filter((d) => VERSION_DIR.test(d))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const latest = versions.at(-1);
  if (!latest) {
    throw new Error(`no Mail store under ${base}`);
  }
  return join(base, latest);
}

const openIndex = (root: string) =>
  openReadOnly(join(root, "MailData", "Envelope Index"));

/** What Mail holds: how many messages and the first in its index; no message file or body is opened. */
export function readMailHolding(root = mailRoot()): Holding {
  const db = openIndex(root);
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
export function newestMail(): Newest {
  const db = openIndex(mailRoot());
  try {
    const r = db
      .query<{ at: number }, []>(
        "select date_received as at from messages order by date_received desc limit 1"
      )
      .get();
    return { at: r ? new Date(r.at * 1000).toISOString() : null };
  } finally {
    db.close();
  }
}

// "imap://<uuid>/%5BGmail%5D/Sent%20Mail" -> { account: uuid, path: ["[Gmail]", "Sent Mail"] }
function parseMailboxUrl(url: string) {
  const m = url.match(MAILBOX_URL);
  return m?.[1] && m[2] !== undefined
    ? { account: m[1], path: m[2].split("/").map(decodeURIComponent) }
    : null;
}
const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "");
const mailboxName = (url: string) =>
  plain(parseMailboxUrl(url)?.path.at(-1) ?? "");

export interface MailAccount {
  /** The address mail reaching it carries (`SourceEvent.account`): its sign-in address when it sends from it or from none, else the first it sends from; none when it has no address. */
  address?: string;
  addresses: string[];
  id: string;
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
const readMailAddressesOrNone = () =>
  readMailAccountsOrNone().flatMap((a) => a.addresses);

/**
 * His own mail addresses, lower-cased, the one reader of them (Mail's and Gmail's reads, the send, the send guard):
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
  const db = openIndex(root);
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
      if (!account) {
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
    const login = known?.username.includes("@")
      ? known.username.toLowerCase()
      : undefined;
    // An account signed in with another address (iCloud's Apple ID) is known by the first it sends from.
    const sentFrom = [...addresses].sort();
    const address =
      login && (!sentFrom.length || sentFrom.includes(login))
        ? login
        : sentFrom[0];
    if (login) {
      addresses.add(login);
    }
    const sorted = [...addresses].sort();
    return {
      ...(address ? { address } : {}),
      addresses: sorted,
      id,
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
  const db = openReadOnly(path);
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

// --- .emlx parsing -------------------------------------------------------------------------------

interface Part {
  body: string; // raw bytes as latin1
  headers: Map<string, string>;
}

function splitPart(raw: string): Part {
  const cut = raw.search(BLANK_LINE);
  const head = cut < 0 ? raw : raw.slice(0, cut);
  const body = cut < 0 ? "" : raw.slice(cut).replace(LEADING_BLANK_LINE, "");
  const list: [string, string][] = [];
  for (const line of head.replace(FOLDED, " ").split(NEWLINE)) {
    const i = line.indexOf(":");
    if (i > 0) {
      list.push([
        line.slice(0, i).trim().toLowerCase(),
        line.slice(i + 1).trim(),
      ]);
    }
  }
  return { body, headers: new Map(list) };
}

const EXTENDED = /^([^']*)'[^']*'(.*)$/;

/**
 * A header parameter, also when RFC 2231 split it (`name*0=…; name*1=…`) or percent-encoded it
 * (`name*=utf-8''R%C3%A9cap.pdf`, the first part `name*0*=`).
 */
function param(header: string, name: string) {
  const single = header.match(new RegExp(`${name}\\s*=\\s*"?([^";]+)"?`, "i"));
  const parts = [
    ...header.matchAll(
      new RegExp(`${name}\\*(\\d*)(\\*?)\\s*=\\s*"?([^";]+)"?`, "gi")
    ),
  ];
  const value = parts.map((m) => m[3]).join("");
  // Percent-encoded when the first part is `name*=` or `name*0*=`: quoted-printable with % for = (it has no bare =).
  const [, index, star] = parts[0] ?? [];
  const extended = !index || star ? value.match(EXTENDED) : null;
  if (single || !extended) {
    return single?.[1] ?? (value || undefined);
  }
  return decode(`${extended[2]}`.replaceAll("%", "="), "q", `${extended[1]}`);
}

/** The bytes of `s` in `encoding` (base64 or "b", quoted-printable or "q", else as is). */
function bytesOf(s: string, encoding: string): Buffer {
  if (encoding === "base64" || encoding === "b") {
    return Buffer.from(s.replace(/\s+/g, ""), "base64");
  }
  if (encoding === "quoted-printable" || encoding === "q") {
    return Buffer.from(
      s
        .replace(/[=]\r?\n/g, "")
        .replace(/[=]([0-9A-Fa-f]{2})/g, (_, h: string) =>
          String.fromCharCode(Number.parseInt(h, 16))
        ),
      "latin1"
    );
  }
  return Buffer.from(s, "latin1");
}

/** The text of `s` in `encoding` (as `bytesOf`) and `charset`. */
function decode(s: string, encoding: string, charset: string): string {
  const bytes = bytesOf(s, encoding);
  try {
    return new TextDecoder(charset as Bun.Encoding).decode(bytes);
  } catch {
    return new TextDecoder().decode(bytes);
  }
}

const decodeBody = ({ body, headers }: Part) =>
  decode(
    body,
    (headers.get("content-transfer-encoding") ?? "").toLowerCase(),
    param(headers.get("content-type") ?? "", "charset") ?? "utf-8"
  );

const ENCODED_WORD = /[=]\?([^?]+)\?([bq])\?([^?]*)\?=/gi;
const BETWEEN_WORDS = /\?=\s+=\?/g;
/** A header value with its encoded words decoded (RFC 2047): "=?UTF-8?Q?Cr=C3=A9ation.jpg?=" -> "Création.jpg". */
const decodeWords = (s: string) =>
  s
    .replace(BETWEEN_WORDS, "?==?")
    .replace(ENCODED_WORD, (_, charset: string, b: string, text: string) =>
      decode(text.replaceAll("_", " "), b.toLowerCase(), charset)
    );

/** The parts inside a multipart part, or null when it isn't one. */
function childrenOf(part: Part): Part[] | null {
  const type = (part.headers.get("content-type") ?? "text/plain").toLowerCase();
  if (!type.startsWith("multipart/")) {
    return null;
  }
  const boundary = param(part.headers.get("content-type") ?? "", "boundary");
  return boundary
    ? part.body
        .split(`--${boundary}`)
        .slice(1)
        .filter((c) => !c.startsWith("--"))
        .map((c) => splitPart(c.replace(LEADING_NEWLINE, "")))
    : [];
}

/** The best text body of a MIME part: text/plain first, else stripped text/html. */
function textOf(part: Part): { html: boolean; text: string } | null {
  const type = (part.headers.get("content-type") ?? "text/plain").toLowerCase();
  const parts = childrenOf(part);
  if (parts) {
    const children = parts
      .map(textOf)
      .filter((t): t is { html: boolean; text: string } => !!t?.text.trim());
    // A partial .emlx can keep an empty text/plain next to the full HTML.
    return children.find((t) => !t.html) ?? children[0] ?? null;
  }
  if (
    (part.headers.get("content-disposition") ?? "").startsWith("attachment")
  ) {
    return null;
  }
  if (type.startsWith("text/plain")) {
    return { html: false, text: decodeBody(part) };
  }
  if (type.startsWith("text/html")) {
    return { html: true, text: htmlTextOf(decodeBody(part)) };
  }
  return null;
}

/**
 * The files in a MIME part of message `id`, kept at `emlx`: every leaf that names one, cited by its part number as IMAP
 * gives it ("2", "2.1"). A part a partial .emlx left out is in Mail's Attachments folder, when Mail downloaded it.
 */
function filesOf(part: Part, emlx: string, id: string, at = ""): SourceFile[] {
  const parts = childrenOf(part);
  if (parts) {
    return parts.flatMap((p, i) =>
      filesOf(p, emlx, id, at ? `${at}.${i + 1}` : `${i + 1}`)
    );
  }
  const type = part.headers.get("content-type") ?? "";
  const named =
    param(part.headers.get("content-disposition") ?? "", "filename") ??
    param(type, "name");
  if (!named) {
    return [];
  }
  const name = decodeWords(named);
  const section = at || "1";
  // <rowid>.emlx or <rowid>.partial.emlx
  const rowid = basename(emlx).split(".")[0] ?? "";
  const saved = join(dirname(dirname(emlx)), "Attachments", rowid, section);
  return [
    sourceFile({
      mime: type.split(";")[0]?.trim().toLowerCase(),
      name,
      path: part.body.trim() ? emlx : join(saved, name),
      ref: `${id}#${section}`,
    }),
  ];
}

/** The bytes of the file `ref` cites (`mail:<Message-ID>#<part>`, as `filesOf` makes it) in the .emlx at `emlx`, if it is there. */
export function emlxPart(emlx: string, ref: string) {
  let part: Part | undefined = splitPart(rfc822(readFileSync(emlx)));
  for (const i of ref.slice(ref.lastIndexOf("#") + 1).split(".")) {
    const parts: Part[] | null = childrenOf(part);
    // A message that is not multipart is its own part 1.
    if (parts || i !== "1") {
      part = parts?.[Number(i) - 1];
    }
    if (!part) {
      return;
    }
  }
  return bytesOf(
    part.body,
    (part.headers.get("content-transfer-encoding") ?? "").toLowerCase()
  );
}

/** Where a reply's quoted history starts: `On … wrote:`, `Le … a écrit :` (Gmail, Apple Mail), Outlook's `Original Message`. */
const QUOTED = /^(?:On .+ wrote:|Le .+ a écrit ?:|-+ ?Original Message ?-+)$/im;

/**
 * A message's own words, whole: the history it quotes is left out (the thread's earlier messages are read as
 * themselves), a forward kept. ponytail: a reply header wrapped over two lines keeps its quote.
 */
export function ownWordsOf(text: string) {
  const at = text.search(QUOTED);
  return (at < 0 ? text : text.slice(0, at))
    .split("\n")
    .filter((l) => !l.startsWith(">"))
    .join("\n")
    .trim();
}

function wordsOf(message: Part) {
  const text = textOf(message)?.text ?? "";
  return ownWordsOf(
    text
      .replace(/[ \t ]+/g, " ")
      .replace(/\s*\n\s*/g, "\n")
      .trim()
  );
}

/** The RFC 822 message inside an .emlx file: a byte-length line, the message, then a plist. */
function rfc822(file: Buffer) {
  const newline = file.indexOf(10);
  const length = Number.parseInt(file.subarray(0, newline).toString(), 10);
  return file.subarray(newline + 1, newline + 1 + length).toString("latin1");
}

// Mail keeps message ROWID 123456 at <mailbox>.mbox/<store uuid>/Data/3/2/1/Messages/123456.emlx.
function emlxPath(root: string, url: string, rowid: number): string | null {
  const box = parseMailboxUrl(url);
  if (!box) {
    return null;
  }
  const mbox = join(root, box.account, ...box.path.map((p) => `${p}.mbox`));
  if (!existsSync(mbox)) {
    return null;
  }
  const store = readdirSync(mbox).find((d) =>
    existsSync(join(mbox, d, "Data"))
  );
  if (!store) {
    return null;
  }
  const thousands = Math.floor(rowid / 1000);
  const digits = thousands ? [...String(thousands)].reverse() : [];
  const dir = join(mbox, store, "Data", ...digits, "Messages");
  return (
    [`${rowid}.emlx`, `${rowid}.partial.emlx`]
      .map((f) => join(dir, f))
      .find((f) => existsSync(f)) ?? null
  );
}

// --- messages ------------------------------------------------------------------------------------

interface Row {
  bulk: number;
  conversation: number;
  globalId: number;
  header: string | null;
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
  mailIdOf(r.header?.replace(/^<|>$/g, "") || r.globalId);

/** Life's id of a mail by its RFC Message-ID (no angle brackets): `mailIdOf`, and back by `messageIdOfMail`. */
export const mailIdOf = (messageId: string | number) => `mail:${messageId}`;
/**
 * The RFC Message-ID an id `read` gives names: Mail's `mail:<Message-ID>`, or a Gmail message's
 * `gmail:<thread>/<Message-ID>` (a thread's own id holds no `/`); none for another id.
 */
export const messageIdOfMail = (id: string) => {
  if (id.startsWith("mail:")) {
    return id.slice(5);
  }
  const gmail = id.startsWith("gmail:") ? id.slice(6) : "";
  const at = gmail.indexOf("/");
  return at > 0 ? gmail.slice(at + 1) : undefined;
};

/** When a mail `readMail` gives as `id` was received; none when Mail has no such message. */
export function readMailAt(
  id: string,
  root = mailRoot()
): MessageAt | undefined {
  const header = messageIdOfMail(id);
  if (!header) {
    return;
  }
  const db = openIndex(root);
  try {
    const row = db
      .query<{ received: number }, [string, string, string]>(
        `select min(m.date_received) as received from messages m
           left join message_global_data g on g.ROWID = m.global_message_id
          where m.deleted = 0 and (g.message_id_header in (?, ?) or m.global_message_id = ?)`
      )
      .get(header, `<${header}>`, header);
    const at = row?.received && new Date(row.received * 1000).toISOString();
    return at ? { first: at, last: at } : undefined;
  } finally {
    db.close();
  }
}

/**
 * The messages Mail first stored from row `from` on (`incoming`): a copy in another mailbox (Gmail's All Mail, a move)
 * shares its global id and is not new. Mail can rebuild its index, renumbering every row: a cursor past its end then
 * starts again at its end (`events.ts`).
 */
export function incomingMail(
  from: number | undefined,
  root = mailRoot()
): { end: number; rows: NewRow[] } {
  const db = openIndex(root);
  try {
    const end = db
      .query<{ end: number }, []>(
        "select coalesce(max(ROWID), 0) + 1 as end from messages"
      )
      .get()?.end as number;
    const rows = db
      .query<
        {
          globalId: number;
          header: string | null;
          received: number;
          row: number;
        },
        [number | null]
      >(
        `select m.ROWID as row, m.date_received as received, m.global_message_id as globalId,
                g.message_id_header as header
           from messages m left join message_global_data g on g.ROWID = m.global_message_id
          where m.ROWID >= ? and m.deleted = 0
            and not exists (select 1 from messages x
              where x.global_message_id = m.global_message_id and x.ROWID < m.ROWID)
          order by m.ROWID`
      )
      .all(from ?? null)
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
  const db = openIndex(root);
  try {
    // Mail's own sorting, on a Mac that sorts mail: category 1 is `SourceEvent.transaction`.
    const sorts = db
      .query(
        "select 1 from pragma_table_info('message_global_data') where name = 'model_category'"
      )
      .get();
    return db
      .query<Row, [number, number | null, number | null]>(
        `select m.ROWID as rowid, m.global_message_id as globalId, m.date_received as received,
                m.conversation_id as conversation, m.subject_prefix as prefix,
                s.subject, a.address as sender, mb.url as mailbox, g.message_id_header as header,
                (coalesce(m.list_id_hash, 0) != 0 or coalesce(m.unsubscribe_type, 0) != 0) as bulk,
                ${sorts ? "coalesce(g.model_category, 0) = 1" : "0"} as "transaction",
                (select group_concat(ra.address, char(10)) from recipients r
                   join addresses ra on ra.ROWID = r.address where r.message = m.ROWID) as recipients
           from messages m
           join mailboxes mb on mb.ROWID = m.mailbox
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

/**
 * Each message file's text and files, read once per process: a file never changes (a partial one is replaced by the
 * whole one, under another name), so `search` reads only new mail after its first call.
 * Whether a partial message's saved attachment exists is read then too: one Mail downloads later shows at the next
 * process. ponytail: keeps every message read (whole: 110 MB of text over the nightly's three years, 9 Nov 2026) for the process's life: the nightly's three years
 * for closeness, and in the server every mail any search's `from` reached; prune it if memory matters.
 */
const parsed = new Map<
  string,
  { date: string | undefined; files: SourceFile[]; words: string }
>();
function parse(path: string, id: string) {
  const message = splitPart(rfc822(readFileSync(path)));
  const read = {
    date: message.headers.get("date"),
    files: filesOf(message, path, id),
    words: wordsOf(message),
  };
  parsed.set(path, read);
  return read;
}

/** Optional `recipients` field from a newline-separated `recipients` column, lower-cased and trimmed. */
export const recipientsFieldOf = (raw: string | null) => {
  const recipients = (raw ?? "")
    .toLowerCase()
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
  return recipients.length ? { recipients } : {};
};

/** A mail he sent only to himself: his words to Life, to keep (a mark). `recipients`: one address a line. */
export const isToSelf = (
  sender: string,
  recipients: string | null,
  mine: Set<string>
) => {
  const to = recipients?.toLowerCase().split("\n") ?? [];
  return mine.has(sender) && to.length > 0 && to.every((a) => mine.has(a));
};

/** A mail's chat: its conversation, else its mailbox and subject. */
const chatOf = (r: Row, subject: string) =>
  r.conversation ? `mail:${r.conversation}` : `${r.mailbox}#${subject}`;

/** His mail since `since`, less the accounts in `gmailReads`: gog reads those (`accountsGmailReads`). */
export function readMail(
  since: Date,
  root = mailRoot(),
  accountsDb = ACCOUNTS_DB,
  before?: Date,
  gmailReads: readonly string[] = []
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
  const rows = messagesSince(since, root, before).filter(
    (r) => !gmail.has(accountOf(r)?.toLowerCase() ?? "")
  );
  // A message in a skipped mailbox is skipped everywhere: Gmail keeps a draft's copy in All Mail too.
  const seen = new Set(
    rows.filter((r) => SKIP.test(mailboxName(r.mailbox))).map(idOf)
  );
  const events: SourceEvent[] = [];
  for (const r of rows) {
    const id = idOf(r);
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const subject = r.subject ?? "";
    const path = emlxPath(root, r.mailbox, r.rowid);
    const read = path ? (parsed.get(path) ?? parse(path, id)) : null;
    const sender = (r.sender ?? "unknown").toLowerCase();
    const account = accountOf(r);
    events.push({
      ...(account ? { account } : {}),
      at: new Date(r.received * 1000).toISOString(),
      bulk: r.bulk === 1,
      chat: chatOf(r, subject),
      ...(subject ? { chatName: subject } : {}),
      ...(r.transaction === 1 ? { transaction: true as const } : {}),
      files: read?.files ?? [],
      fromMe: mine.has(sender),
      id,
      ...(isToSelf(sender, r.recipients, mine)
        ? { marked: true as const }
        : {}),
      ...recipientsFieldOf(r.recipients),
      sender,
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
  const skipped = new Set(
    rows.filter((r) => SKIP.test(mailboxName(r.mailbox))).map(idOf)
  );
  const seen = new Set<string>();
  return rows.flatMap((r) => {
    const id = idOf(r);
    if (
      skipped.has(id) ||
      seen.has(id) ||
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
      date: (path ? (parsed.get(path) ?? parse(path, id)) : undefined)?.date,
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
