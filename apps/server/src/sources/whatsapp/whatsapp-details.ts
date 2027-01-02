import type { Database, SQLQueryBindings } from "bun:sqlite";

import { readJson } from "../../core/files";
import { backfilledTo, backfillRangeOf } from "../archive/archive-checkpoints";
import type { MessageDetail, WhatsappArchive } from "../archive/archive-store";
import { archiveCheckpointPath } from "../archive/archived";
import { fieldsOf } from "../formats/protobuf";

// WhatsApp's message details (docs/SCHEMA.md): a link's preview (type 7) and a reply's quoted message, read from the
// app's store read-only and kept in the archive's `message_details`, keyed (chat, id). A sticker, GIF or voice note is
// already a `messages` row of its type, so no kind is copied; chat reactions are read live, never copied.

const LINK = 7;
/** How many store rows one pass of the one-time fill reads. */
const SLICE = 5000;

const DETAILS = `select m.Z_PK as pk, coalesce(m.ZSTANZAID, 'pk:' || m.Z_PK) as id, s.ZCONTACTJID as chat,
    m.ZCHATSESSION as session, m.ZMESSAGETYPE as type, i.ZTITLE as title, i.ZMEDIAURL as url,
    i.ZMEDIALOCALPATH as media, i.ZMETADATA as metadata
  from ZWAMESSAGE m
  join ZWAMEDIAITEM i on i.Z_PK = m.ZMEDIAITEM
  left join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION
  where m.ZMESSAGETYPE not in (6, 14, 59)`;

interface DetailsRow {
  chat: string | null;
  id: string;
  media: string | null;
  metadata: Uint8Array | null;
  pk: number;
  session: number | null;
  title: string | null;
  type: number;
  url: string | null;
}

const UTF8 = new TextDecoder();

/** The quoted stanza is metadata field 5, pinned by a read-only ChatStorage backup probe (10 Dec 2026). */
function quotedOf(
  r: DetailsRow,
  isInChat: (session: number, stanza: string) => boolean
) {
  if (!(r.metadata instanceof Uint8Array && r.session !== null)) {
    return null;
  }
  const field = fieldsOf(r.metadata).get(5);
  const stanza = field instanceof Uint8Array ? UTF8.decode(field) : "";
  return stanza && stanza !== r.id && isInChat(r.session, stanza)
    ? stanza
    : null;
}

/**
 * Writes the details of the store's rows `where` names (`DETAILS`' alias `m`) into the archive, deduped: each row's
 * `stream` is the archive rowid of its message's first version (none yet: skipped). How many were new.
 */
function copyDetails(
  whatsapp: Database,
  archive: WhatsappArchive,
  where: string,
  bindings: SQLQueryBindings[],
  seenAt: string,
  imported?: Map<string, string>
) {
  const inChat = whatsapp.query<{ x: number }, [number, string]>(
    "select 1 as x from ZWAMESSAGE where ZCHATSESSION = ? and ZSTANZAID = ? limit 1"
  );
  const rows = whatsapp
    .query<DetailsRow, SQLQueryBindings[]>(`${DETAILS} ${where}`)
    .all(...bindings);
  const details = rows.flatMap((r): MessageDetail[] => {
    if (imported) {
      const media = imported.get(JSON.stringify([r.chat, r.id]));
      if (media === undefined) return [];
      r.media = media;
    }
    const replyTo = quotedOf(r, (session, stanza) =>
      Boolean(inChat.get(session, stanza))
    );
    const preview =
      r.type === LINK &&
      ((r.url !== null && r.url !== "") || (r.title !== null && r.title !== ""))
        ? JSON.stringify({
            description: null,
            image: r.media !== null && r.media !== "" ? r.media : null,
            title: r.title ?? null,
            url: r.url ?? null,
          })
        : null;
    const stream = archive.firstVersionStream(r.chat, r.id);
    return ((replyTo !== null && replyTo !== "") || preview !== null) &&
      typeof stream === "number" &&
      stream !== 0
      ? [
          {
            chat: r.chat,
            editedAt: null,
            key: r.id,
            kind: null,
            preview,
            replyTo,
            seenAt,
            stream,
            thumbnail: null,
          },
        ]
      : [];
  });
  return archive.appendDetails(details);
}

/** The details of the rows a copy slice read: `Z_PK` in (`afterPk`, `throughPk`], `ZMESSAGEDATE` after `since` (Apple seconds). */
export const copyWhatsappDetails = (
  whatsapp: Database,
  archive: WhatsappArchive,
  slice: { afterPk: number; before?: number; since: number; throughPk: number },
  seenAt: string,
  imported?: Map<string, string>
) =>
  copyDetails(
    whatsapp,
    archive,
    "and m.Z_PK > ? and m.Z_PK <= ? and m.ZMESSAGEDATE > ? and m.ZMESSAGEDATE < ?",
    [
      slice.afterPk,
      slice.throughPk,
      slice.since,
      slice.before ?? Number.MAX_SAFE_INTEGER,
    ],
    seenAt,
    imported
  );

/** Whether the one-time WhatsApp details backfill still has an unfinished range (or has not started yet). */
export function hasOpenWhatsappDetailsFill(dir: string) {
  const stored = readJson<{ after: number; through: number }>(
    archiveCheckpointPath("whatsapp-details", dir)
  );
  return !stored || stored.after < stored.through;
}

/**
 * One slice of the one-time fill: the details of the store's rows by `Z_PK` from the start, up to the newest when it
 * started (what is newer, the routine copy's window covers), on its own cursor beside the copier's. How many were new.
 */
export function fillWhatsappDetails(
  whatsapp: Database,
  archive: WhatsappArchive,
  dir: string,
  seenAt: string
) {
  const checkpoint = archiveCheckpointPath("whatsapp-details", dir);
  const newest =
    whatsapp
      .query<{ n: number | null }, []>("select max(Z_PK) as n from ZWAMESSAGE")
      .get()?.n ?? 0;
  const range = backfillRangeOf(checkpoint, newest);
  if (!range) {
    return 0;
  }
  const last = whatsapp
    .query<{ pk: number | null }, [number, number]>(
      `select max(Z_PK) as pk from (select Z_PK from ZWAMESSAGE where Z_PK > ? and Z_PK <= ? order by Z_PK limit ${SLICE})`
    )
    .get(range.after, range.through)?.pk;
  const added = copyDetails(
    whatsapp,
    archive,
    "and m.Z_PK > ? and m.Z_PK <= ?",
    [range.after, last ?? range.through],
    seenAt
  );
  backfilledTo(
    checkpoint,
    typeof last === "number" && last !== 0 && last < range.through
      ? last
      : range.through,
    range.through
  );
  return added;
}
