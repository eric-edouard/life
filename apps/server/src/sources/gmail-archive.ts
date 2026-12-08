import type { Database, SQLQueryBindings } from "bun:sqlite";
import { existsSync } from "node:fs";
import { clock, DAY, iso, MIN } from "../core/clock";
import { readJson, writeJson } from "../core/files";
import {
  GMAIL_SCOPE,
  type GogRunner,
  gogJson,
  hasGrant,
  latestGoogleAccountsIfRead,
  readGoogleAccounts,
} from "../core/gog";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { settings } from "../core/settings";
import { openReadOnly } from "../core/sqlite";
import type { SourceEvent, SourceFile } from "../records/source";
import {
  ARCHIVE,
  archiveCheckpointPath,
  archiveDb,
  archivedMessageId,
  matrixArchive,
  newestArchived,
  openArchive,
  type Row,
  readArchived,
} from "./archived";
import { isSentToAny, type SentMail } from "./contract";
import {
  isToSelf,
  mimePart,
  ownWordsOf,
  readOwnMailAddresses,
  recipientsFieldOf,
} from "./mail";

// The Gmail source: every account he signed in with Google (`readGoogleAccounts`) copied into `archive/gmail.sqlite` and
// read from there, never from Google. One row a message (Gmail's never change): its Message-ID is its id, so a reply
// finds it again (`rfc822msgid:`, gmail.ts), and its thread its chat. A message deleted in Gmail stays in the copy. The
// store is behind this module alone, so where the copy lives is a one-line change.

/** How often the copier asks Gmail: a new mail is there a minute later, well under its quota. */
const POLL_MS = MIN;
/** A failing account is asked again after a pause that doubles up to this. */
const PAUSE_MAX = 15 * MIN;
/** How long one gog call is given: a page of ids, or one message with its body. */
const CALL_MS = MIN;
/** The whole mailbox he backfills, and so his newer mail: never a draft, never spam. */
const BACKFILL_QUERY = "-in:drafts -in:spam";
/** His newer mail: from a day before the completed checkpoint (clamped to now; Gmail's `after:` takes seconds), else the last 2 days. */
const liveQueryOf = (newest: string | undefined) => {
  const ms = newest ? Date.parse(newest) : Number.NaN;
  const start = Number.isFinite(ms)
    ? `after:${Math.floor((Math.min(clock().getTime(), ms) - DAY) / 1000)}`
    : "newer_than:2d";
  return `${start} ${BACKFILL_QUERY}`;
};
/** gog's words for a message gone between its search and its get: skipped, never a failure. */
const GONE = /not found|404/i;
/** Ids a pass: a full page of the live step, a smaller one of the backfill so a backlog drains without flooding. */
const LIVE_MAX = 100;
const BACKFILL_MAX = 50;
/** Gmail's read scope, which `connectGoogle`'s read-send asks for: a grant carrying it is a mailbox Gmail copies (send alone is not). */

const SCHEMA = `${matrixArchive("account text not null, bulk integer not null default 0, recipients text,")};
  create table if not exists cursors (account text primary key, page text, done integer not null);
  create index if not exists messages_event on messages (eventId);
  create index if not exists messages_at on messages (at);
  create index if not exists messages_id on messages (id)`;

/** The archive's Gmail store, its tables made. */
const openGmail = (dir = ARCHIVE) => openArchive(dir, "gmail", SCHEMA);

interface Part {
  body?: { attachmentId?: string };
  filename?: string;
  mimeType?: string;
  partId?: string;
  parts?: Part[];
}
interface Header {
  name: string;
  value: string;
}
interface Message {
  id: string;
  internalDate?: string | number;
  payload?: { headers?: Header[]; mimeType?: string; parts?: Part[] };
  threadId: string;
}
/** `gog gmail get`'s answer: the decoded body, the headers it names, and the message itself. */
interface GmailMessage {
  body?: string;
  headers?: Record<string, string | undefined>;
  message: Message;
}
/** `gog gmail messages search --ids-only`'s answer. */
interface Page {
  messages?: { id: string; threadId?: string }[];
  nextPageToken?: string;
}

/** The accounts the copier copies: every one gog holds a working Gmail grant for. */
const signedInGmailAccounts = async () =>
  (await readGoogleAccounts())
    .filter((a) => hasGrant(a, GMAIL_SCOPE))
    .map((a) => a.address.toLowerCase());

/**
 * The accounts Gmail reads while its source is on: every one its copy holds that gog still holds, lower-cased, Apple
 * Mail's too, so Mail leaves those out (`readMail`) and gog is the one reader of a Google account. Off, none; an
 * account signed out of gog goes back to Mail.
 * ponytail: before gog's first answer in a process, the copy's accounts alone; read gog first if a cold start matters.
 */
export function accountsGmailReads(
  archive = ARCHIVE,
  on = settings().sources.includes("gmail"),
  held = latestGoogleAccountsIfRead()
) {
  if (!on) {
    return [];
  }
  const inGog = new Set(
    held
      ?.filter((a) => hasGrant(a, GMAIL_SCOPE))
      .map((a) => a.address.toLowerCase())
  );
  return [...new Set(accountsIn(archive).map((a) => a.toLowerCase()))].filter(
    (a) => !held || inGog.has(a)
  );
}

/** A message's headers by lower-cased name: the payload's, which carry List-Id and List-Unsubscribe. */
const headersOf = (m: Message) =>
  new Map(
    (m.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value])
  );

/** The address between a display name's angle brackets (`Ana <ana@example.com>`). */
const IN_BRACKETS = /<([^>]+)>/;
/** Each address a header holds, whatever its display names hold (`"Duarte, Ana" <ana@example.com>` holds one). */
const ADDRESSES = /[^\s<>,;"]+@[^\s<>,;"]+/g;

/** The addresses headers hold, lower-cased. */
const addressesOf = (...headers: (string | undefined)[]) =>
  headers.join(",").toLowerCase().match(ADDRESSES) ?? [];

/** The addresses To, Cc and Bcc hold, one a line (as Mail keeps its `recipients`). */
const recipientsOf = (...headers: (string | undefined)[]) =>
  addressesOf(...headers).join("\n");

/** The one address a From header holds: its last, the one after a display name. */
const addressOf = (value: string) =>
  addressesOf(value).at(-1) ?? value.trim().toLowerCase();

/** The display name a From header gives (`Ana <ana@example.com>` is Ana), unquoted; none for a bare address. */
const displayNameOf = (value: string) => {
  const at = value.search(IN_BRACKETS);
  return (
    (at > 0 ? value.slice(0, at) : "").trim().replace(/^"|"$/g, "") || null
  );
};

/** When Gmail says the message is, else its Date header; none when neither is a time. */
function atOf(m: Message, date: string | undefined) {
  const sent = Number(m.internalDate);
  const ms = sent > 0 ? sent : Date.parse(date ?? "");
  return Number.isFinite(ms) ? iso(ms) : undefined;
}

/**
 * The files a message carries, by name: their bytes stay on Google's side and are got on demand later. A part with a
 * file name is a file; a part without one holds its own (`multipart/*`).
 */
function filesOf(parts: Part[] | undefined, id: string): SourceFile[] {
  return (parts ?? []).flatMap((p) => [
    ...(p.filename
      ? [
          {
            mime: p.mimeType ?? "application/octet-stream",
            name: p.filename,
            ref: `gmail:${id}#${p.partId ?? p.filename}`,
          },
        ]
      : []),
    ...filesOf(p.parts, id),
  ]);
}

const INSERT = `insert or ignore into messages
  (id, eventId, chat, chatName, sender, senderName, fromMe, at, type, text, deleted, seenAt, account, bulk, recipients)
  values (?, ?, ?, ?, ?, ?, ?, ?, 'text', ?, 0, ?, ?, ?, ?)`;
const FILE_INSERT =
  "insert or ignore into files (chat, eventId, files) values (?, ?, ?)";

/**
 * A message's row in the archive and its files; none for a message whose date Life can't read. `isExport` writes it as
 * an export row (an old mail a backfill copied, or one an account's first pass copied), which is no arrival.
 * `fromMe` is stored 0, the column being required: the read decides it from his own addresses.
 */
function archivedRowOf(
  account: string,
  got: GmailMessage,
  seenAt: string,
  isExport: boolean
) {
  const m = got.message;
  const h = headersOf(m);
  const header = (name: string) => got.headers?.[name] ?? h.get(name);
  const subject = header("subject") ?? "";
  const from = header("from") ?? "";
  const at = atOf(m, header("date"));
  if (!at) {
    return;
  }
  const eventId = isExport ? `export:${m.id}` : m.id;
  const files = filesOf(m.payload?.parts, m.id);
  return {
    files: files.length
      ? [[m.threadId, eventId, JSON.stringify(files)] as SQLQueryBindings[]]
      : [],
    row: [
      (header("message_id") ?? "").trim().replace(/^<|>$/g, "") || m.id,
      eventId,
      m.threadId,
      subject,
      addressOf(from),
      displayNameOf(from),
      0,
      at,
      // Whole, its quoted history too: the only copy once Gmail's is gone; its own words are the read's (`readGmail`).
      `${subject}\n${got.body ?? ""}`.trim(),
      seenAt,
      account,
      h.has("list-id") || h.has("list-unsubscribe") ? 1 : 0,
      recipientsOf(header("to"), header("cc"), header("bcc")),
    ],
  };
}

type ArchivedMail = NonNullable<ReturnType<typeof archivedRowOf>>;

interface GmailCheckpoint {
  completedAt?: string;
  firstPassDone: boolean;
}
type GmailCheckpoints = Record<string, GmailCheckpoint>;

/**
 * Per-account completed catch-up state from `LIFE_STATE_DIR`. For an existing archive created before checkpoints
 * existed, an account with a backfill cursor or non-export row already finished its first pass and anchors at its
 * newest stored row; an interrupted first pass with only `export:` rows stays historical until it finishes cleanly.
 */
function readAccountCheckpoint(
  db: Database,
  account: string,
  path: string
): GmailCheckpoint {
  const stored = readJson<GmailCheckpoints>(path)?.[account];
  if (stored) {
    return stored;
  }
  const hasCompletedPrior = Boolean(
    db
      .query<{ x: number }, [string]>(
        "select 1 as x from cursors where account = ? limit 1"
      )
      .get(account) ||
      db
        .query<{ x: number }, [string]>(
          "select 1 as x from messages where account = ? and eventId not like 'export:%' limit 1"
        )
        .get(account)
  );
  if (hasCompletedPrior) {
    const newest = db
      .query<{ at: string | null }, [string]>(
        "select max(at) as at from messages where account = ?"
      )
      .get(account)?.at;
    const baseline: GmailCheckpoint = {
      completedAt: newest ?? undefined,
      firstPassDone: true,
    };
    // Persist the pre-checkpoint baseline before copyNewer inserts page 1 so a page-2 failure cannot jump past it.
    writeAccountCheckpoint(path, account, baseline);
    return baseline;
  }
  return { firstPassDone: false };
}

function writeAccountCheckpoint(
  path: string,
  account: string,
  checkpoint: GmailCheckpoint
) {
  const current = readJson<GmailCheckpoints>(path) ?? {};
  writeJson(path, { ...current, [account]: checkpoint });
}

/**
 * Stores each of `ids` the archive doesn't hold yet for `account` (`get` reads one message): how many were new. A
 * message gone between the search and its get is skipped; any other failure throws, so a revoked token pauses the
 * account before its checkpoint or backfill cursor moves past mail it never stored. `isExport` writes them as export
 * rows. Each message and its file rows commit in a single SQLite transaction.
 */
async function insertNew(
  db: Database,
  account: string,
  ids: string[],
  get: (id: string) => Promise<GmailMessage>,
  isExport: boolean
) {
  // A message may be stored as an arrival or as an export row: already stored is either.
  const isStored = db.prepare<{ x: number }, [string, string, string]>(
    "select 1 as x from messages where eventId in (?, ?) and account = ? limit 1"
  );
  const insertMessage = db.prepare(INSERT);
  const insertFile = db.prepare(FILE_INSERT);
  const saveMessage = db.transaction((made: ArchivedMail) => {
    const changed = insertMessage.run(...made.row).changes;
    for (const file of made.files) {
      insertFile.run(...file);
    }
    return changed;
  });
  const seenAt = iso(clock().getTime());
  let added = 0;
  for (const id of new Set(ids)) {
    if (isStored.get(id, `export:${id}`, account)) {
      continue;
    }
    let got: GmailMessage;
    try {
      // biome-ignore lint/performance/noAwaitInLoops: one get a message, one gog at a time
      got = await get(id);
    } catch (e) {
      if (!GONE.test((e as Error).message)) {
        throw e;
      }
      log("source.read", { ...errorOf(e), ok: false, source: "gmail" });
      continue;
    }
    const made = archivedRowOf(account, got, seenAt, isExport);
    if (made) {
      added += saveMessage.immediate(made);
    }
  }
  return added;
}

interface Options {
  /** The accounts Gmail copies (`signedInGmailAccounts`). */
  accounts?: () => string[] | Promise<string[]>;
  archive?: string;
  /** Where per-account catch-up checkpoints live (defaults to `LIFE_STATE_DIR`). */
  checkpointPath?: string;
  /** How gog is run; a test passes its own (`gogJson`'s own default runs it for real). */
  run?: GogRunner;
}

/**
 * The copier of Gmail into the archive (`AppStore.copy`): at most one pass a minute. Each account's newer mail first,
 * then one page further back through its mailbox until that cursor is done (Gmail searches newest first and its page
 * token walks back), so an old mailbox fills in without flooding. A failing account pauses on its own, a minute
 * doubling to 15, and its error is thrown on each pass of that pause, so a revoked token never stops the other
 * accounts and the archive's incident stays open.
 * ponytail: one get per message; batch gets if the backfill is too slow.
 */
export function gmailCopier({
  archive = ARCHIVE,
  accounts = signedInGmailAccounts,
  checkpointPath = archiveCheckpointPath("gmail", archive),
  run,
}: Options = {}) {
  let next = 0;
  /** Per account: when it may be asked again, how long its pause is, and the error its passes throw meanwhile. */
  const states = new Map<string, { at: number; error?: Error; wait: number }>();
  /** gog's answer to a Gmail read, never a write (`--readonly`). */
  const read = <T = Page>(account: string, args: string[]) =>
    gogJson<T>("gmail", account, [...args, "--readonly"], run, CALL_MS);
  /** One page of a search's ids: `page` the token to start from (none: the first). */
  const searchIds = async (
    account: string,
    query: string,
    max: number,
    page: string
  ) => {
    const r = await read(account, [
      "messages",
      "search",
      query,
      `--max=${max}`,
      "--ids-only",
      ...(page ? [`--page=${page}`] : []),
    ]);
    return {
      ids: (r.messages ?? []).map((m) => m.id),
      next: r.nextPageToken ?? "",
    };
  };
  /**
   * One account's newer mail, newest first, every page of the window until there is no next page:
   * a gap (a Mac asleep, a long pause) is caught up in one pass. The completed checkpoint advances only after every
   * page succeeds, so a mid-pagination failure never skips older pages on the next run.
   */
  const copyNewer = async (
    db: Database,
    account: string,
    get: (id: string) => Promise<GmailMessage>,
    isExport: boolean,
    completedAt: string | undefined
  ) => {
    const query = liveQueryOf(completedAt);
    let added = 0;
    let page = "";
    const seen = new Set<string>();
    // Every page of the window, stored or not: a page of gone or undated mail must not hide the older mail behind it.
    let ids: string[];
    do {
      if (seen.has(page)) {
        throw new Error("Gmail repeated a newer mail page token");
      }
      seen.add(page);
      // biome-ignore lint/performance/noAwaitInLoops: each page follows the one before
      ({ ids, next: page } = await searchIds(account, query, LIVE_MAX, page));
      added += await insertNew(db, account, ids, get, isExport);
    } while (ids.length && page);
    return added;
  };
  /** One account's newer mail, then its next page of backfill: how many messages were new. */
  const copyAccount = async (db: Database, account: string) => {
    const get = (id: string) => read<GmailMessage>(account, ["get", id]);
    const startedAt = iso(clock().getTime());
    const checkpoint = readAccountCheckpoint(db, account, checkpointPath);
    // An account stays historical (`export:`) until its first catch-up pass completes without error.
    let added = await copyNewer(
      db,
      account,
      get,
      !checkpoint.firstPassDone,
      checkpoint.completedAt
    );
    writeAccountCheckpoint(checkpointPath, account, {
      completedAt: startedAt,
      firstPassDone: true,
    });
    const cursor = db
      .query<{ done: number; page: string | null }, [string]>(
        "select page, done from cursors where account = ?"
      )
      .get(account);
    if (cursor?.done) {
      return added;
    }
    const page = cursor?.page ?? "";
    const back = await searchIds(account, BACKFILL_QUERY, BACKFILL_MAX, page);
    added += await insertNew(db, account, back.ids, get, true);
    const token = back.next;
    // A page token that doesn't move would walk the same page forever: the mailbox is done.
    const done = !token || token === page ? 1 : 0;
    db.run(
      `insert into cursors (account, page, done) values (?, ?, ?)
        on conflict (account) do update set page = excluded.page, done = excluded.done`,
      [account, token, done]
    );
    return added;
  };
  /**
   * One account this pass: its new mail, or, while its pause holds, the error kept for the pass's end (and none: it
   * waits). A failure doubles its own pause; the others are asked all the same.
   */
  const copyInTurn = async (
    db: Database,
    account: string,
    now: number,
    failures: Error[]
  ) => {
    const state = states.get(account) ?? { at: 0, wait: 0 };
    states.set(account, state);
    if (now < state.at) {
      if (state.error) {
        failures.push(state.error);
      }
      return 0;
    }
    try {
      const added = await copyAccount(db, account);
      state.wait = 0;
      state.error = undefined;
      state.at = 0;
      return added;
    } catch (e) {
      state.wait = Math.min(state.wait ? state.wait * 2 : POLL_MS, PAUSE_MAX);
      state.error = e as Error;
      state.at = now + state.wait;
      failures.push(state.error);
      return 0;
    }
  };
  return async () => {
    const now = clock().getTime();
    if (now < next) {
      // A paused account's failure stays the archive's incident until it heals (as GitHub's).
      const error = [...states.values()].find((s) => s.error)?.error;
      if (error) {
        throw error;
      }
      return 0;
    }
    next = now + POLL_MS;
    const list = await accounts();
    // An account no longer listed (signed out, its token revoked) keeps no pause nor error: its incident ends.
    for (const account of states.keys()) {
      if (!list.includes(account)) {
        states.delete(account);
      }
    }
    // Made before any account is: the reads find a store, empty until someone signs in.
    const db = openGmail(archive);
    const failures: Error[] = [];
    let added = 0;
    try {
      for (const account of list) {
        // biome-ignore lint/performance/noAwaitInLoops: one account after another, one gog at a time
        added += await copyInTurn(db, account, now, failures);
      }
    } finally {
      db.close();
    }
    if (failures.length) {
      throw failures[0];
    }
    return added;
  };
}

/** The archive's copier: one for the process, so its pauses and cursors hold across passes. */
export const copyGmail = gmailCopier();

/** One message's stored row, as `readGmail` reads it. */
interface GmailRow extends Row {
  account: string;
  bulk: number;
  eventId: string | null;
  files: string | null;
  recipients: string | null;
}

/** Addresses as SQL text literals, escaped. */
const sqlTextOf = (values: string[]) =>
  values.map((v) => `'${v.replaceAll("'", "''")}'`).join(",");

/**
 * One row per message (Gmail's never change), with its files, its account and what marks it: `fromMe` from whether the
 * sender is one of `mine`, and of a message two accounts hold, its first row alone.
 */
const rowsSql = (mine: string[]) => `select m.id, m.chat, m.chatName, m.sender,
    coalesce(m.sender in (${sqlTextOf(mine)}), 0) as fromMe,
    m.at, m.type, m.text, m.deleted, m.account, m.bulk, m.eventId, m.recipients, f.files
  from messages m
  left join files f on f.rowid = (select max(rowid) from files x
    where x.chat = m.chat and x.eventId = m.eventId)
  where m.at >= ?
    and m.rowid = (select min(x.rowid) from messages x where x.id = m.id)`;

/** A file `filesOf` named: `gmail:<Gmail id>#<Gmail part id>`. */
const GMAIL_FILE = /^gmail:([^#/]+)#(\d+(?:\.\d+)*)$/;

/** Whether `ref` is a Gmail message's file, its bytes got from Google on demand (`readGmailFileBytes`). */
export const isGmailFileRef = (ref: string) => GMAIL_FILE.test(ref);

/** The last message `readGmailFileBytes` downloaded, so a mail's several files cost one download. */
let lastRaw: { id: string; raw: string } | undefined;

/**
 * The bytes of a Gmail file (`filesOf`'s ref), read as him through gog from the account the archive copied its message
 * under: the raw message, then its part (Gmail numbers parts from 0, IMAP from 1). Nothing when the archive has no such
 * message, or gog (logged) or the part fails: the file stays a tag and is tried again.
 */
export async function readGmailFileBytes(
  ref: string,
  { archive = ARCHIVE, run }: { archive?: string; run?: GogRunner } = {}
) {
  const [, id = "", partId = ""] = GMAIL_FILE.exec(ref) ?? [];
  if (!(id && existsSync(archiveDb("gmail", archive)))) {
    return;
  }
  if (lastRaw?.id !== id) {
    const db = openReadOnly(archiveDb("gmail", archive));
    const account = (() => {
      try {
        return db
          .query<{ account: string }, [string, string]>(
            "select account from messages where eventId in (?, ?) limit 1"
          )
          .get(id, `export:${id}`)?.account;
      } finally {
        db.close();
      }
    })();
    if (!account) {
      return;
    }
    const got = await gogJson<{ message?: { raw?: string } }>(
      "gmail",
      account,
      ["get", id, "--format=raw", "--readonly"],
      run,
      CALL_MS
    ).catch((error: unknown) => {
      log("file.read", { ...errorOf(error), ok: false, ref });
    });
    if (!got?.message?.raw) {
      return;
    }
    lastRaw = {
      id,
      raw: Buffer.from(got.message.raw, "base64url").toString("latin1"),
    };
  }
  const section = partId
    .split(".")
    .map((n) => Number(n) + 1)
    .join(".");
  return mimePart(lastRaw.raw, section);
}

/** The accounts the archive holds a message of; none before its first copy. */
function accountsIn(archive: string) {
  if (!existsSync(archiveDb("gmail", archive))) {
    return [];
  }
  const db = openReadOnly(archiveDb("gmail", archive));
  try {
    return db
      .query<{ account: string }, []>("select distinct account from messages")
      .all()
      .map((r) => r.account);
  } finally {
    db.close();
  }
}

/**
 * Its mail since `since`, from the archive's copy, for every account it holds: `bulk` from a
 * list header, its text its own words (the quoted history stays stored), his own mail to himself marked as his words
 * to Life. Whether he wrote a message is his own addresses'
 * (Mail's, gog's, and the accounts the copy holds), not the account it was copied under.
 */
export function readGmail(
  since: Date,
  before?: Date,
  { archive = ARCHIVE } = {}
): SourceEvent[] {
  const accounts = accountsIn(archive);
  if (!accounts.length) {
    return [];
  }
  const mine = new Set([...readOwnMailAddresses(), ...accounts]);
  return readArchived<GmailRow>("gmail", rowsSql([...mine]), since, {
    archive,
    before,
    more: (r) => ({
      account: r.account.toLowerCase(),
      files: JSON.parse(r.files ?? "[]") as SourceFile[],
      text: ownWordsOf(r.text),
      ...(r.bulk ? { bulk: true } : {}),
      ...(isToSelf(r.sender ?? "", r.recipients, mine)
        ? { marked: true as const }
        : {}),
      ...recipientsFieldOf(r.recipients),
      ...(r.eventId
        ? {
            sendId: `gmail:${r.eventId.startsWith("export:") ? r.eventId.slice("export:".length) : r.eventId}`,
          }
        : {}),
    }),
    sender: (raw) => raw,
  });
}

/** His own mail since `since`, of every account the copy holds, to any of `addresses` (`SentMail`); none before its first copy. */
export function readGmailSentTo(
  addresses: readonly string[],
  since: Date,
  archive = ARCHIVE
): SentMail[] {
  const accounts = accountsIn(archive);
  if (!accounts.length) {
    return [];
  }
  const mine = [...new Set([...readOwnMailAddresses(), ...accounts])];
  const db = openReadOnly(archiveDb("gmail", archive));
  try {
    return db
      .query<
        {
          at: string;
          chat: string;
          chatName: string | null;
          id: string;
          recipients: string;
        },
        [string]
      >(
        `select m.id, m.chat, m.at, m.chatName, m.recipients from messages m
          where m.at >= ? and m.recipients is not null and m.sender in (${sqlTextOf(mine)})
            and m.rowid = (select min(x.rowid) from messages x where x.id = m.id)`
      )
      .all(since.toISOString())
      .flatMap((r) =>
        isSentToAny(r.recipients, addresses)
          ? [
              {
                at: r.at,
                id: archivedMessageId("gmail", r.chat, r.id),
                subject: r.chatName ?? "",
              },
            ]
          : []
      );
  } finally {
    db.close();
  }
}

/** Its newest message, for its card. */
export const newestGmail = () =>
  newestArchived("gmail", "select at from messages order by at desc limit 1");
