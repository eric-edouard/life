import { existsSync } from "node:fs";
import {
  GMAIL_SCOPE,
  type GogRunner,
  gogJson,
  hasGrant,
  latestGoogleAccountsIfRead,
} from "../core/gog";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { settings } from "../core/settings";
import { openReadOnly } from "../core/sqlite";
import type { SourceEvent, SourceFile } from "../records/source";
import {
  ARCHIVE,
  archiveDb,
  archivedMessageId,
  newestArchived,
  type Row,
  readArchived,
} from "./archived";
import { isSentToAny, type SentMail } from "./contract";
import { GMAIL_CALL_MS } from "./gmail-copy";
import { isToSelf, readOwnMailAddresses, recipientsFieldOf } from "./mail";
import { mimePart, ownWordsOf } from "./mail-mime";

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
      GMAIL_CALL_MS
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
