import { readdirSync } from "node:fs";
import { join } from "node:path";

import { isFileAbsent } from "../../core/file-access";
import { withoutMarks } from "../../core/fold-text";
import { HOME } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import type { MessageAt } from "../shared/contract";
import {
  messageIdOfAppleMail,
  messageIdOfMail,
  normalizeMessageId,
} from "../shared/normalize";

// Apple Mail's store found and read by message: where it lives, its mailboxes' names, one mail by its id. Read-only.

const GLOBAL_DATA = "message_global_data";
const LOOKUP = { [GLOBAL_DATA]: ["ROWID", "message_id_header"] };
const MESSAGE_KEYS = ["deleted", "global_message_id"];
const MAIL = join(HOME, "Library", "Mail");
const VERSION_DIR = /^V\d+$/;
const MAILBOX_URL = /^\w+:\/\/([^/]+)\/(.*)$/;
// Drafts were never sent: read as mail, an unsent draft would pass for something he wrote to someone.
const SKIP =
  /junk|spam|trash|corbeille|deleted|supprim|indesirable|draft|brouillon/i;

/** The newest `~/Library/Mail/V<n>` directory. */
export function mailRoot(base = MAIL): string {
  const versions = readdirSync(base)
    .filter((d) => VERSION_DIR.test(d))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const latest = versions.at(-1);
  if (latest === undefined || latest === "") {
    throw new Error(`no Mail store under ${base}`);
  }
  return join(base, latest);
}

/** True only when Mail's store does not exist on disk (e.g. Mail was never opened), never on FDA refusal (`EPERM`/`EACCES`). */
export function isMailStoreAbsent(base = MAIL): boolean {
  if (isFileAbsent(base)) {
    return true;
  }
  try {
    const versions = readdirSync(base)
      .filter((d) => VERSION_DIR.test(d))
      .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
    const latest = versions.at(-1);
    return (
      latest === undefined || isFileAbsent(mailIndexFileOf(join(base, latest)))
    );
  } catch (error) {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      error.code === "ENOENT"
    );
  }
}

export const MAIL_HOLDING_SHAPE: StoreShape = {
  messages: ["date_received"],
};
export const MAIL_INDEX_SHAPE: StoreShape = {
  mailboxes: ["ROWID", "url"],
  messages: ["ROWID", "date_received", "mailbox"],
};
export const MAIL_AT_SHAPE: StoreShape = {
  ...LOOKUP,
  messages: [...MESSAGE_KEYS, "date_received"],
};
export const MAIL_SKIPPED_SHAPE: StoreShape = {
  ...LOOKUP,
  mailboxes: ["ROWID", "url"],
  messages: [...MESSAGE_KEYS, "mailbox"],
};

export const mailIndexFileOf = (root: string) =>
  join(root, "MailData", "Envelope Index");

// "imap://<uuid>/%5BGmail%5D/Sent%20Mail" -> { account: uuid, path: ["[Gmail]", "Sent Mail"] }
export function parseMailboxUrl(url: string) {
  const m = MAILBOX_URL.exec(url);
  return m?.[1] !== undefined && m[1] !== "" && m[2] !== undefined
    ? { account: m[1], path: m[2].split("/").map(decodeURIComponent) }
    : null;
}
export const mailboxName = (url: string) =>
  withoutMarks(parseMailboxUrl(url)?.path.at(-1) ?? "");
/** Whether Life never reads mail in the mailbox at `url`: junk, trash or drafts. */
export const isSkippedMailbox = (url: string) => SKIP.test(mailboxName(url));

/** Life's id of a mail by its RFC Message-ID (no angle brackets): `mailIdOf`, and back by `messageIdOfMail`. */
export const mailIdOf = (messageId: string | number) => `mail:${messageId}`;

/** When a mail `readMail` gives as `id` was received; none when Mail has no such message. */
export function readMailAt(
  id: string,
  root = mailRoot()
): MessageAt | undefined {
  const header = messageIdOfMail(id);
  if (header === undefined || header === "") {
    return undefined;
  }
  const db = openNativeStore(mailIndexFileOf(root), "mail", MAIL_AT_SHAPE);
  try {
    const row = db
      .query<{ received: number }, [string, string, string]>(
        `select min(m.date_received) as received from messages m
           left join ${GLOBAL_DATA} g on g.ROWID = m.global_message_id
          where m.deleted = 0 and (g.message_id_header in (?, ?) or m.global_message_id = ?)`
      )
      .get(header, `<${header}>`, header);
    if (row === null || row.received === 0) {
      return undefined;
    }
    const at = new Date(row.received * 1000).toISOString();
    return { first: at, last: at };
  } finally {
    db.close();
  }
}

/**
 * Of Mail's ids (`mail:<Message-ID>`), those Mail now keeps in a skipped mailbox (`isSkippedMailbox`: moved to junk or
 * trash since it was read). A copy there skips it everywhere, as `readMail` reads it. Reads only those mailboxes.
 */
export function readSkippedMail(ids: readonly string[], root = mailRoot()) {
  const byHeader = new Map(
    ids.flatMap((id) => {
      const h = messageIdOfAppleMail(id);
      return h !== undefined && h !== "" ? [[h, id] as const] : [];
    })
  );
  const skipped = new Set<string>();
  if (byHeader.size === 0) {
    return skipped;
  }
  const db = openNativeStore(mailIndexFileOf(root), "mail", MAIL_SKIPPED_SHAPE);
  try {
    const boxes = db
      .query<{ id: number; url: string }, []>(
        "select ROWID as id, url from mailboxes"
      )
      .all()
      .filter((m) => isSkippedMailbox(m.url))
      .map((m) => m.id);
    // Only the skipped mailboxes' rows are read (Mail's `deleted, mailbox` index), never the whole store.
    const rows = db
      .query<{ global: number; header: string | null }, [string]>(
        `select g.message_id_header as header, m.global_message_id as global
           from messages m left join ${GLOBAL_DATA} g on g.ROWID = m.global_message_id
          where m.deleted = 0 and m.mailbox in (select value from json_each(?1))`
      )
      .all(JSON.stringify(boxes));
    for (const r of rows) {
      const id =
        byHeader.get(normalizeMessageId(r.header)) ??
        byHeader.get(String(r.global));
      if (id !== undefined && id !== "") {
        skipped.add(id);
      }
    }
    return skipped;
  } finally {
    db.close();
  }
}
