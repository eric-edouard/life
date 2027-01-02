import { existsSync } from "node:fs";

import { clock, MIN } from "../../core/clock";
import { readJson } from "../../core/files";
import type { GogRunner } from "../../core/gog";
import {
  GMAIL_SCOPE,
  gogJson,
  hasGrant,
  latestGoogleAccountsIfRead,
} from "../../core/gog";
import { parseJsonWith } from "../../core/json";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { settings } from "../../core/settings";
import type { SourceEvent } from "../../records/source";
import { SourceFile } from "../../records/source";
import type { Row } from "../archive/archived";
import {
  ARCHIVE,
  archiveCheckpointPath,
  archiveDb,
  archivedMessageId,
  newestArchived,
  openArchiveReadOnly,
  readArchived,
} from "../archive/archived";
import type { Newest, SentMail } from "../shared/contract";
import {
  gmailIdOf,
  idPartsOf,
  isSentToAny,
  normalizeMessageId,
} from "../shared/normalize";
import { GMAIL_CALL_MS } from "./gmail-copy";
import { isToSelf, readOwnMailAddresses, recipientsFieldOf } from "./mail";
import { mailWordsOf, mimePart } from "./mail-mime";
import { isNightlyReportMail } from "./mail-nightly-report";

// The Gmail reader: reads `archive/gmail.sqlite` (copied by `gmail-copy.ts`), never from Google (except on-demand file
// bytes via `readGmailFileBytes`).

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

/**
 * The accounts Gmail has finished backfilling (`cursors.done = 1`) and gog still holds: Apple Mail skips these
 * completely (`mail-sources.ts`), while still reading older mail for accounts mid-backfill (deduped by Message-ID via
 * `gmailMessageIds`).
 */
export function accountsGmailBackfilled(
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
  return [
    ...new Set(backfilledAccountsIn(archive).map((a) => a.toLowerCase())),
  ].filter((a) => !held || inGog.has(a));
}

/**
 * Every Gmail account known to gog (including newly connected accounts before their first archive copy), falling back
 * to the archive's accounts before gog's first answer. Used by waits (`gmailSource.ownAccounts`).
 */
export function accountsGmailKnown(
  archive = ARCHIVE,
  on = settings().sources.includes("gmail"),
  held = latestGoogleAccountsIfRead()
) {
  if (!on) {
    return [];
  }
  if (held !== undefined) {
    return [
      ...new Set(
        held
          .filter((a) => hasGrant(a, GMAIL_SCOPE))
          .map((a) => a.address.toLowerCase())
      ),
    ];
  }
  return [...new Set(accountsIn(archive).map((a) => a.toLowerCase()))];
}

const MESSAGE_ID_SKEW_MS = 5 * MIN;

/**
 * Normalized Message-IDs in the Gmail archive around `[since, before)` (with a 5-minute clock-skew margin), so Apple
 * Mail skips any message Gmail already holds across different accounts or during backfill.
 */
export function gmailMessageIds(
  since: Date,
  before?: Date,
  archive = ARCHIVE,
  on = settings().sources.includes("gmail")
): Set<string> {
  if (!(on && existsSync(archiveDb("gmail", archive)))) {
    return new Set();
  }
  const from = new Date(
    Math.max(0, since.getTime() - MESSAGE_ID_SKEW_MS)
  ).toISOString();
  const to = before
    ? new Date(before.getTime() + MESSAGE_ID_SKEW_MS).toISOString()
    : undefined;
  const db = openArchiveReadOnly("gmail", archive);
  try {
    const rows =
      to !== undefined
        ? db
            .query<{ id: string }, [string, string]>(
              "select distinct id from messages where at >= ?1 and at < ?2"
            )
            .all(from, to)
        : db
            .query<{ id: string }, [string]>(
              "select distinct id from messages where at >= ?1"
            )
            .all(from);
    return new Set(rows.map((r) => normalizeMessageId(r.id)).filter(Boolean));
  } finally {
    db.close();
  }
}

const JUNK_LABELS = new Set(["SPAM", "TRASH"]);
const JUNK_CALL_CAP = 20;
const JUNK_BUDGET_MS = 15_000;
const JUNK_CONSECUTIVE_FAILURES_MAX = 3;

/**
 * Of Gmail's ids (`gmail:<thread>/<Message-ID>`), those Gmail now labels `SPAM` or `TRASH` (checked live via gog
 * `--readonly` against the account that archived each message). Bounded by a per-run cap, an overall wall-clock budget,
 * and consecutive-failure bail-out; errors leave the id unskipped so offline or revoked runs never wrongly close a
 * matter.
 */
export async function readSkippedGmail(
  ids: readonly string[],
  { archive = ARCHIVE, run }: { archive?: string; run?: GogRunner } = {}
): Promise<Set<string>> {
  const skipped = new Set<string>();
  const targets = ids.flatMap((id) => {
    const parts = idPartsOf("gmail", id);
    return parts ? [{ chat: parts.chat, id, key: parts.key }] : [];
  });
  if (!(targets.length && existsSync(archiveDb("gmail", archive)))) {
    return skipped;
  }
  const rows: { account: string; eventId: string; id: string }[] = [];
  const db = openArchiveReadOnly("gmail", archive);
  try {
    const find = db.query<
      { account: string; eventId: string | null },
      [string, string]
    >(
      "select account, eventId from messages where id = ?1 and chat = ?2 limit 1"
    );
    for (const t of targets) {
      if (rows.length >= JUNK_CALL_CAP) {
        break;
      }
      const row = find.get(t.key, t.chat);
      if (row !== null && row.eventId !== null && row.eventId !== "") {
        rows.push({
          account: row.account,
          eventId: row.eventId.startsWith("export:")
            ? row.eventId.slice("export:".length)
            : row.eventId,
          id: t.id,
        });
      }
    }
  } finally {
    db.close();
  }
  const deadline = clock().getTime() + JUNK_BUDGET_MS;
  let consecutiveFailures = 0;
  for (const row of rows) {
    const remaining = deadline - clock().getTime();
    if (remaining <= 0) {
      break;
    }
    try {
      const got = await gogJson<{ message?: { labelIds?: string[] } }>(
        "gmail",
        row.account,
        ["get", row.eventId, "--format=metadata", "--readonly"],
        run,
        Math.min(GMAIL_CALL_MS, remaining)
      );
      consecutiveFailures = 0;
      if (got.message?.labelIds?.some((l) => JUNK_LABELS.has(l)) === true) {
        skipped.add(row.id);
      }
    } catch (error) {
      log("source.read", { ...errorOf(error), ok: false, source: "gmail" });
      consecutiveFailures += 1;
      if (consecutiveFailures >= JUNK_CONSECUTIVE_FAILURES_MAX) {
        break;
      }
    }
  }
  return skipped;
}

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
const rowsSql = (
  mine: string[],
  hasBefore = false
) => `with touched as materialized (
    select distinct +id as id from messages where at >= ?1${hasBefore ? " and at < ?2" : ""}
  ),
  ranked as (
    select m.*, row_number() over (partition by m.id order by m.rowid) as n
    from touched t cross join messages m on m.id = t.id
  ),
  latest_files as (
    select f.chat, f.eventId, f.files,
      row_number() over (partition by f.chat, f.eventId order by f.rowid desc) as n
    from ranked r cross join files f on f.chat = r.chat and f.eventId = r.eventId
    where r.n = 1
  )
  select m.id, m.chat, m.chatName, m.sender,
    coalesce(m.sender in (${sqlTextOf(mine)}), 0) as fromMe,
    m.at, m.type, m.text, m.deleted, m.account, m.bulk, m.eventId, m.recipients, lf.files
  from ranked m
  left join latest_files lf on lf.chat = m.chat and lf.eventId = m.eventId and lf.n = 1
  where m.n = 1 and m.at >= ?1`;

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
    return undefined;
  }
  if (lastRaw?.id !== id) {
    const db = openArchiveReadOnly("gmail", archive);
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
    if (account === undefined || account === "") {
      return undefined;
    }
    const got = await gogJson<{ message?: { raw?: string } }>(
      "gmail",
      account,
      ["get", id, "--format=raw", "--readonly"],
      run,
      GMAIL_CALL_MS
    ).catch((error: unknown) => {
      log("file.read", { ...errorOf(error), ok: false, ref });
    });
    if (got?.message?.raw === undefined || got.message.raw === "") {
      return undefined;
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

/** The accounts whose backfill cursor is complete (`done = 1`). */
function backfilledAccountsIn(archive: string) {
  if (!existsSync(archiveDb("gmail", archive))) {
    return [];
  }
  const db = openArchiveReadOnly("gmail", archive);
  try {
    const hasCursors = Boolean(
      db
        .query(
          "select 1 from sqlite_master where type = 'table' and name = 'cursors'"
        )
        .get()
    );
    if (!hasCursors) {
      return [];
    }
    return db
      .query<{ account: string }, []>(
        "select account from cursors where done = 1"
      )
      .all()
      .map((r) => r.account);
  } finally {
    db.close();
  }
}

/** The accounts the archive holds (from its tiny `cursors` PK table, falling back to `messages` only on cursorless fixtures). */
function accountsIn(archive: string) {
  if (!existsSync(archiveDb("gmail", archive))) {
    return [];
  }
  const db = openArchiveReadOnly("gmail", archive);
  try {
    const hasCursors = Boolean(
      db
        .query(
          "select 1 from sqlite_master where type = 'table' and name = 'cursors'"
        )
        .get()
    );
    if (hasCursors) {
      const rows = db
        .query<{ account: string }, []>("select account from cursors")
        .all()
        .map((r) => r.account);
      if (rows.length > 0) {
        return rows;
      }
    }
    return db
      .query<{ account: string }, []>("select distinct account from messages")
      .all()
      .map((r) => r.account);
  } finally {
    db.close();
  }
}

/** Keeps an archived Gmail row's plain-text subject intact while normalizing only its body (`mailWordsOf`). */
const gmailTextOf = (text: string, subject: string | null): string => {
  const lead = (subject ?? "").trimStart();
  const head = lead.trimEnd();
  if (head.length === 0 || text === head) {
    return head.length === 0 ? mailWordsOf(text) : head;
  }
  const prefix = `${lead}\n`;
  if (!text.startsWith(prefix)) {
    return mailWordsOf(text);
  }
  const body = mailWordsOf(text.slice(prefix.length));
  return body.length > 0 ? `${head}\n${body}` : head;
};

/**
 * Its mail since `since`, from the archive's copy, for every account it holds: `bulk` from a
 * list header, its text its own words (the quoted history stays stored), his own mail to himself marked as his words
 * to Life, and Life's own nightly report left out. Whether he wrote a message is his own addresses'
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
  return readArchived<GmailRow>(
    "gmail",
    rowsSql([...mine], before !== undefined),
    since,
    {
      archive,
      before,
      bindings: before === undefined ? [] : [before.toISOString()],
      more: (r) => ({
        account: r.account.toLowerCase(),
        files: parseJsonWith(
          r.files ?? "[]",
          SourceFile.array(),
          "gmail files"
        ),
        text: gmailTextOf(r.text, r.chatName),
        ...(r.bulk ? { bulk: true } : {}),
        ...(isToSelf(r.sender ?? "", r.recipients, mine)
          ? { marked: true as const }
          : {}),
        ...recipientsFieldOf(r.recipients),
        ...(r.eventId !== null && r.eventId !== ""
          ? {
              sendId: `gmail:${r.eventId.startsWith("export:") ? r.eventId.slice("export:".length) : r.eventId}`,
            }
          : {}),
      }),
      sender: (raw) => raw,
    }
  ).filter((e) => !isNightlyReportMail(e, e.chatName ?? ""));
}

/** The id `readGmail` gives the message whose send returned `gmail:<API id>` (its `sendId`); `id` as it is when the copy doesn't hold it. Of a message two accounts hold, its first row, as `rowsSql` reads it. */
export function readGmailIdOfSent(id: string, archive = ARCHIVE): string {
  const eventId = gmailIdOf(id);
  if (eventId === undefined || !existsSync(archiveDb("gmail", archive))) {
    return id;
  }
  const db = openArchiveReadOnly("gmail", archive);
  try {
    const row = db
      .query<{ chat: string; id: string }, [string, string]>(
        `select chat, id from messages
          where id = (select id from messages where eventId in (?, ?) limit 1) order by rowid limit 1`
      )
      .get(eventId, `export:${eventId}`);
    return row ? `gmail:${row.chat}/${row.id}` : id;
  } finally {
    db.close();
  }
}

/** Require Gmail's SENT evidence. Older copies stored zero even for an owner's From address. */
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
  const db = openArchiveReadOnly("gmail", archive);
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
        `with touched as materialized (
            select distinct +id as id from messages where at >= ?1 and recipients is not null and fromMe = 1
          ),
          ranked as (
            select m.id, m.chat, m.at, m.chatName, m.recipients, m.sender,
              row_number() over (partition by m.id order by m.rowid) as n
            from touched t cross join messages m on m.id = t.id
            where m.fromMe = 1
          )
          select id, chat, at, chatName, recipients from ranked
          where n = 1 and at >= ?1 and recipients is not null and sender in (${sqlTextOf(mine)})`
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
export const newestGmail = (dir = ARCHIVE): Newest =>
  newestArchived("gmail", "select max(at) as at from messages", dir);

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
  const byAccount = readJson<Record<string, string[]>>(skippedPath) ?? {};
  const allSkipped = new Set(Object.values(byAccount).flat());
  return new Set(ids.filter((id) => allSkipped.has(id)));
}
