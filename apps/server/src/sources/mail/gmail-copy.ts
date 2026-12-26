import { z } from "zod";

import { BoundedCache } from "../../core/cached";
import { clock, DAY, iso, MIN } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import type { GogRunner } from "../../core/gog";
import {
  GMAIL_SCOPE,
  gogJson,
  hasGrant,
  readGoogleAccounts,
} from "../../core/gog";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import type { SourceFile } from "../../records/source";
import type {
  GmailArchive,
  GmailFilesRecord,
  GmailMessageRecord,
} from "../archive/archive-store";
import { withGmailArchive } from "../archive/archive-store";
import { ARCHIVE, archiveCheckpointPath } from "../archive/archived";
import {
  extractMailAddresses,
  normalizeMessageId,
  sourceFile,
} from "../shared/normalize";

// The Gmail copier: every account he signed in with Google (`readGoogleAccounts`) copied into `archive/gmail.sqlite`.
// One row a message (Gmail's never change): its Message-ID is its id, so a reply finds it again (`rfc822msgid:`,
// gmail.ts), and its thread its chat. A message deleted in Gmail stays in the copy.

/** How often the copier asks Gmail: a new mail is there a minute later, well under its quota. */
const POLL_MS = MIN;
/** A failing live read or backfill is tried again after a pause that doubles up to this. */
const PAUSE_MAX = 15 * MIN;
/** How long one gog call is given: a page of ids, or one message with its body. */
export const GMAIL_CALL_MS = MIN;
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
/**
 * Mail taken out of Spam or Trash keeps its old date, behind the newer-mail search: once a day, every id of the last 31
 * days by that date, so what was rescued is copied. Older mail trashed later and then restored is not seen.
 */
const RESCUE_QUERY = `newer_than:31d ${BACKFILL_QUERY}`;
/** Messages currently in Gmail Spam or Trash (auto-purged after 30 days): matched against the archive so junked mail closes its matters. */
const JUNK_QUERY = "newer_than:31d (in:spam OR in:trash)";
/** gog's words for a message gone between its search and its get: skipped, never a failure. */
const GONE = /not found|404/i;
/** Ids a pass: a full page of the live step, a smaller one of the backfill so a backlog drains without flooding. */
const LIVE_MAX = 100;
const BACKFILL_MAX = 50;
/** Pages of newer mail one account copies a pass: a longer gap resumes at its page the next pass, so it never holds up another account's mail. */
const LIVE_PAGES = 2;

interface Part {
  body?: { attachmentId?: string };
  filename?: string;
  mimeType?: string;
  partId?: string;
  parts?: Part[];
}
const PartSchema: z.ZodType<Part> = z.lazy(() =>
  z.object({
    body: z.object({ attachmentId: z.string().optional() }).optional(),
    filename: z.string().optional(),
    mimeType: z.string().optional(),
    partId: z.string().optional(),
    parts: z.array(PartSchema).optional(),
  })
);
const HeaderSchema = z.object({
  name: z.string(),
  value: z.string().optional(),
});
const MessageSchema = z.object({
  id: z.string(),
  internalDate: z.union([z.string(), z.number()]).optional(),
  labelIds: z.array(z.string()).optional(),
  payload: z
    .object({
      headers: z.array(HeaderSchema).optional(),
      mimeType: z.string().optional(),
      parts: z.array(PartSchema).optional(),
    })
    .optional(),
  threadId: z.string(),
});
/** `gog gmail get`'s answer: the decoded body, the headers it names, and the message itself. */
export const GmailMessageSchema = z.object({
  body: z.string().optional(),
  headers: z.record(z.string(), z.string().optional()).optional(),
  message: MessageSchema,
});
type Message = z.infer<typeof MessageSchema>;
type GmailMessage = z.infer<typeof GmailMessageSchema>;
/** `gog gmail messages search --ids-only`'s answer. */
export const GmailPageSchema = z.object({
  messages: z
    .array(z.object({ id: z.string(), threadId: z.string().optional() }))
    .optional(),
  nextPageToken: z.string().optional(),
});
type Page = z.infer<typeof GmailPageSchema>;

/** The accounts the copier copies: every one gog holds a working Gmail grant for. */
const signedInGmailAccounts = async () =>
  (await readGoogleAccounts())
    .filter((a) => hasGrant(a, GMAIL_SCOPE))
    .map((a) => a.address.toLowerCase());

/** A message's headers by lower-cased name: the payload's, which carry List-Id and List-Unsubscribe. */
const headersOf = (m: Message) =>
  new Map(
    (m.payload?.headers ?? []).map((h) => [h.name.toLowerCase(), h.value ?? ""])
  );

/** The address between a display name's angle brackets (`Ana <ana@example.com>`). */
const IN_BRACKETS = /<([^>]+)>/;

/** The addresses To, Cc and Bcc hold, one a line (as Mail keeps its `recipients`). */
const recipientsOf = (...headers: (string | undefined)[]) =>
  extractMailAddresses(...headers).join("\n");

/** The one address a From header holds: its last, the one after a display name. */
const addressOf = (value: string) =>
  extractMailAddresses(value).at(-1) ?? value.trim().toLowerCase();

/** The display name a From header gives (`Ana <ana@example.com>` is Ana), unquoted; none for a bare address. */
const displayNameOf = (value: string) => {
  const at = value.search(IN_BRACKETS);
  return (
    (at > 0 ? value.slice(0, at) : "").trim().replaceAll(/^"|"$/g, "") || null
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
          sourceFile({
            mime: p.mimeType,
            name: p.filename,
            ref: `gmail:${id}#${p.partId ?? p.filename}`,
          }),
        ]
      : []),
    ...filesOf(p.parts, id),
  ]);
}

/**
 * A message's row in the archive and its files; none for a message whose date Life can't read. `isExport` writes it as
 * an export row (an old mail a backfill copied, or one an account's first pass copied), which is no arrival.
 * Store Gmail's SENT evidence in fromMe. The general memory read still computes authorship from addresses.
 */
function archivedRowOf(
  account: string,
  got: GmailMessage,
  seenAt: string,
  isExport: boolean
): { files: GmailFilesRecord[]; message: GmailMessageRecord } | undefined {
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
      ? [{ chat: m.threadId, eventId, files: JSON.stringify(files) }]
      : [],
    message: {
      account,
      at,
      bulk: h.has("list-id") || h.has("list-unsubscribe") ? 1 : 0,
      chat: m.threadId,
      chatName: subject,
      eventId,
      fromMe: m.labelIds?.includes("SENT") ? 1 : 0,
      id: normalizeMessageId(header("message_id")) || m.id,
      recipients: recipientsOf(header("to"), header("cc"), header("bcc")),
      seenAt,
      sender: addressOf(from),
      senderName: displayNameOf(from),
      // Whole, its quoted history too: the only copy once Gmail's is gone; its own words are the read's (`readGmail`).
      text: `${subject}\n${got.body ?? ""}`.trim(),
    },
  };
}

/** A walk of one account's newer mail not finished yet: Gmail's page token is its search's, so the query goes with it. */
interface NewerWalk {
  page: string;
  query: string;
  /** When the walk began: its completed checkpoint once its last page is copied. */
  startedAt: string;
}
interface LivePage {
  added: number;
  done: boolean;
}
interface GmailCheckpoint {
  completedAt?: string;
  firstPassDone: boolean;
  newer?: NewerWalk;
}
type GmailCheckpoints = Record<string, GmailCheckpoint>;

/**
 * Per-account completed catch-up state from `LIFE_STATE_DIR`. For an existing archive created before checkpoints
 * existed, an account with a backfill cursor or non-export row already finished its first pass and anchors at its
 * newest stored row; an interrupted first pass with only `export:` rows stays historical until it finishes cleanly.
 */
function readAccountCheckpoint(
  db: GmailArchive,
  account: string,
  path: string
): GmailCheckpoint {
  const stored = readJson<GmailCheckpoints>(path)?.[account];
  if (stored) {
    return stored;
  }
  if (db.hasCompletedPrior(account)) {
    const newest = db.newestAt(account);
    const baseline: GmailCheckpoint = {
      completedAt: newest,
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

/** Whether an account's newer mail was copied once; its older mail fills in for days (`AppStore.hasFirstCopy`). */
export const hasCopiedGmail = (
  path = archiveCheckpointPath("gmail", ARCHIVE)
) =>
  Object.values(readJson<GmailCheckpoints>(path) ?? {}).some(
    (c) => c.firstPassDone
  );

type GmailSkipped = Record<string, string[]>;

/**
 * Which of `ids` (`gmail:<thread>/<Message-ID>`) Gmail's archive copier last saw in Spam or Trash (`closeJunkedMatters`).
 */
export function readSkippedGmailCopy(
  ids: readonly string[],
  {
    archive = ARCHIVE,
    skippedPath = archiveCheckpointPath("gmail-skipped", archive),
  }: { archive?: string; skippedPath?: string } = {}
): Set<string> {
  if (ids.length === 0) {
    return new Set();
  }
  const byAccount = readJson<GmailSkipped>(skippedPath) ?? {};
  const allSkipped = new Set(Object.values(byAccount).flat());
  return new Set(ids.filter((id) => allSkipped.has(id)));
}

/** Undated messages remembered per copier so an unreadable date is not re-fetched every minute. */
const UNDATED_CACHE_MAX = 1000;

/**
 * Stores each of `ids` the archive doesn't hold yet for `account` (`get` reads one message): how many were new. A
 * gone, malformed or undated message is logged/remembered and skipped; other failures throw, so a revoked token pauses that walk
 * before its checkpoint or backfill cursor moves past mail it never stored. `isExport` writes them as export
 * rows. Each message and its file rows commit in a single SQLite transaction.
 */
async function insertNew(
  writer: GmailArchive,
  account: string,
  ids: string[],
  opts: {
    get: (id: string) => Promise<GmailMessage>;
    isExport: boolean;
    undated: BoundedCache<string, true>;
  }
) {
  const seenAt = iso(clock().getTime());
  let added = 0;
  for (const id of new Set(ids)) {
    const undatedKey = `${account}\0${id}`;
    if (writer.has(account, id) || opts.undated.get(undatedKey) === true) {
      continue;
    }
    let got: GmailMessage;
    try {
      got = await opts.get(id);
    } catch (error) {
      if (
        !(error instanceof z.ZodError || GONE.test((error as Error).message))
      ) {
        throw error;
      }
      log("source.read", { ...errorOf(error), ok: false, source: "gmail" });
      continue;
    }
    // A draft can later be sent with the same id. Keep it out of both the archive and the undated cache.
    const isDraft = got.message.labelIds?.includes("DRAFT");
    const made = isDraft
      ? undefined
      : archivedRowOf(account, got, seenAt, opts.isExport);
    if (made) {
      added += writer.save(made);
    } else if (!isDraft) {
      opts.undated.set(undatedKey, true);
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
  /** Where per-account junked/trashed archived message ids are recorded (`readSkippedGmailCopy`). */
  skippedPath?: string;
}

/**
 * The copier of Gmail into the archive (`AppStore.copy`): at most one pass a minute. Each account's newer mail first,
 * at most `LIVE_PAGES` pages a pass (a long gap resumes where it stopped, so every account's new mail lands each pass),
 * then one page further back through its mailbox until that cursor is done (Gmail searches newest first and its page
 * token walks back), so an old mailbox fills in without flooding. Live and backfill reads pause independently per account, a minute
 * doubling to 15, and its error is thrown on each pass of that pause, so a revoked token never stops the other
 * accounts and the archive's incident stays open.
 * ponytail: one get per message; batch gets if the backfill is too slow.
 */
export function gmailCopier({
  archive = ARCHIVE,
  accounts = signedInGmailAccounts,
  checkpointPath = archiveCheckpointPath("gmail", archive),
  run,
  skippedPath = archiveCheckpointPath("gmail-skipped", archive),
}: Options = {}) {
  let next = 0;
  interface Pause {
    at: number;
    error: Error;
    wait: number;
  }
  const live = new Map<string, Pause>();
  const backfill = new Map<string, Pause>();
  const undated = new BoundedCache<string, true>(UNDATED_CACHE_MAX);
  const rescue = new Map<string, Pause>();
  const junk = new Map<string, Pause>();
  /** Each account's look back under way: its next page, and when the next one starts. */
  const rescues = new Map<string, { due: number; page: string }>();
  /** Each account's Spam/Trash scan under way: collected Gmail ids so far, next page, and next due instant. */
  const junkScans = new Map<
    string,
    { due: number; ids: string[]; page: string }
  >();
  /** gog's answer to a Gmail read, never a write (`--readonly`). */
  const read = <T = Page>(account: string, args: string[]): Promise<T> =>
    gogJson<T>("gmail", account, [...args, "--readonly"], run, GMAIL_CALL_MS);
  /** One page of a search's ids: `page` the token to start from (none: the first). */
  const searchIds = async (
    account: string,
    query: string,
    max: number,
    page: string
  ): Promise<{ ids: string[]; next: string }> => {
    const r = GmailPageSchema.parse(
      await read(account, [
        "messages",
        "search",
        query,
        `--max=${max}`,
        "--ids-only",
        ...(page ? [`--page=${page}`] : []),
      ])
    );
    return {
      ids: (r.messages ?? []).map((m) => m.id),
      next: r.nextPageToken ?? "",
    };
  };
  /**
   * One account's newer mail, newest first, up to `LIVE_PAGES` pages of `walk` this pass: a gap (a Mac asleep, a long
   * pause) is caught up over passes, its next page kept (`keep`) after each page is stored. `done` once there is no next
   * page; the completed checkpoint advances only then, so a mid-walk failure or a pass's end never skips older pages.
   */
  const copyNewer = async (
    db: GmailArchive,
    account: string,
    get: (id: string) => Promise<GmailMessage>,
    isExport: boolean,
    walk: NewerWalk,
    keep: (walk: NewerWalk) => void
  ): Promise<LivePage> => {
    let added = 0;
    let { page } = walk;
    const seen = new Set<string>();
    // Every page of the window, stored or not: a page of gone or undated mail must not hide the older mail behind it.
    for (let pages = 0; pages < LIVE_PAGES; pages += 1) {
      if (seen.has(page)) {
        throw new Error("Gmail repeated a newer mail page token");
      }
      seen.add(page);
      const got = await searchIds(account, walk.query, LIVE_MAX, page);
      added += await insertNew(db, account, got.ids, {
        get,
        isExport,
        undated,
      });
      if (!(got.ids.length && got.next)) {
        return { added, done: true };
      }
      page = got.next;
      keep({ ...walk, page });
    }
    return { added, done: false };
  };
  const copyLive = async (
    db: GmailArchive,
    account: string,
    get: (id: string) => Promise<GmailMessage>
  ): Promise<LivePage> => {
    const checkpoint = readAccountCheckpoint(db, account, checkpointPath);
    const walk = checkpoint.newer ?? {
      page: "",
      query: liveQueryOf(checkpoint.completedAt),
      startedAt: iso(clock().getTime()),
    };
    // An account stays historical (`export:`) until its first catch-up pass completes without error.
    const newer = await copyNewer(
      db,
      account,
      get,
      !checkpoint.firstPassDone,
      walk,
      (resume) =>
        writeAccountCheckpoint(checkpointPath, account, {
          ...checkpoint,
          newer: resume,
        })
    );
    if (newer.done) {
      writeAccountCheckpoint(checkpointPath, account, {
        completedAt: walk.startedAt,
        firstPassDone: true,
      });
    }
    return newer;
  };
  const copyBackfill = async (
    db: GmailArchive,
    account: string,
    get: (id: string) => Promise<GmailMessage>
  ): Promise<number> => {
    const cursor = db.readCursor(account);
    if (cursor?.done) {
      return 0;
    }
    const page = cursor?.page ?? "";
    const back = await searchIds(account, BACKFILL_QUERY, BACKFILL_MAX, page);
    const added = await insertNew(db, account, back.ids, {
      get,
      isExport: true,
      undated,
    });
    const token = back.next;
    // A page token that doesn't move would walk the same page forever: the mailbox is done.
    const done = !token || token === page ? 1 : 0;
    db.saveCursor(account, token, done);
    return added;
  };
  /** One page a pass of `RESCUE_QUERY`; a restart or a failure starts it over. */
  const copyRescued = async (
    db: GmailArchive,
    account: string,
    get: (id: string) => Promise<GmailMessage>,
    now: number
  ): Promise<number> => {
    const { due, page } = rescues.get(account) ?? { due: 0, page: "" };
    if (now < due) {
      return 0;
    }
    rescues.delete(account);
    const found = await searchIds(account, RESCUE_QUERY, LIVE_MAX, page);
    const added = await insertNew(db, account, found.ids, {
      get,
      isExport: false,
      undated,
    });
    rescues.set(
      account,
      found.next !== "" && found.next !== page
        ? { due, page: found.next }
        : { due: now + DAY, page: "" }
    );
    return added;
  };
  /** One page a pass of `JUNK_QUERY`; once finished, records archived ids currently in Spam or Trash (`readSkippedGmailCopy`). */
  const syncJunked = async (
    db: GmailArchive,
    account: string,
    now: number
  ): Promise<void> => {
    const scan = junkScans.get(account) ?? { due: 0, ids: [], page: "" };
    if (now < scan.due) {
      return;
    }
    junkScans.delete(account);
    const found = await searchIds(account, JUNK_QUERY, LIVE_MAX, scan.page);
    const ids = [...scan.ids, ...found.ids];
    if (found.next !== "" && found.next !== scan.page) {
      junkScans.set(account, { due: scan.due, ids, page: found.next });
      return;
    }
    const skipped = db.messageIdsForEvents(account, ids);
    const current = readJson<GmailSkipped>(skippedPath) ?? {};
    if (skipped.length > 0 || current[account] !== undefined) {
      writeJson(skippedPath, { ...current, [account]: skipped });
    }
    junkScans.set(account, { due: now + DAY, ids: [], page: "" });
  };
  // A bad backfill token must never hold up newer mail.
  const copyInTurn = async <T>(
    pauses: Map<string, Pause>,
    account: string,
    now: number,
    copy: () => Promise<T>
  ): Promise<T | undefined> => {
    const paused = pauses.get(account);
    if (paused && now < paused.at) {
      return undefined;
    }
    try {
      const result = await copy();
      pauses.delete(account);
      return result;
    } catch (error) {
      const wait = Math.min(paused ? paused.wait * 2 : POLL_MS, PAUSE_MAX);
      pauses.set(account, { at: now + wait, error: error as Error, wait });
      return undefined;
    }
  };
  const copyAccount = async (
    db: GmailArchive,
    account: string,
    now: number
  ): Promise<number> => {
    const get = async (id: string): Promise<GmailMessage> =>
      GmailMessageSchema.parse(await read<unknown>(account, ["get", id]));
    const newer = await copyInTurn(live, account, now, () =>
      copyLive(db, account, get)
    );
    if (newer?.done !== true) {
      return newer?.added ?? 0;
    }
    const older = await copyInTurn(backfill, account, now, () =>
      copyBackfill(db, account, get)
    );
    // Only once the mailbox is whole: before that, an unknown old id is just mail the backfill has not reached.
    const rescued =
      (db.readCursor(account)?.done ?? 0) > 0
        ? await copyInTurn(rescue, account, now, () =>
            copyRescued(db, account, get, now)
          )
        : 0;
    await copyInTurn(junk, account, now, () => syncJunked(db, account, now));
    return newer.added + (older ?? 0) + (rescued ?? 0);
  };
  const reportFailure = (): void => {
    const failure = [live, backfill, rescue, junk]
      .flatMap((pauses) => [...pauses.values()])
      .at(0);
    if (failure) {
      throw failure.error;
    }
  };
  return async (): Promise<number> => {
    const now = clock().getTime();
    if (now < next) {
      reportFailure();
      return 0;
    }
    next = now + POLL_MS;
    const list = await accounts();
    // An account no longer listed (signed out, its token revoked) keeps no pause nor error: its incident ends.
    const paused = new Set([
      ...live.keys(),
      ...backfill.keys(),
      ...rescue.keys(),
      ...junk.keys(),
    ]);
    for (const account of list) {
      paused.delete(account);
    }
    for (const account of paused) {
      live.delete(account);
      backfill.delete(account);
      rescue.delete(account);
      junk.delete(account);
    }
    // Made before any account is: the reads find a store, empty until someone signs in.
    const added = await withGmailArchive(archive, async (db) => {
      let n = 0;
      for (const account of list) {
        n += await copyAccount(db, account, now);
      }
      return n;
    });
    reportFailure();
    return added;
  };
}

/** The archive's copier: one for the process, so its pauses and cursors hold across passes. */
export const copyGmail = gmailCopier();
