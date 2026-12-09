import type { Database, SQLQueryBindings } from "bun:sqlite";
import { eachField } from "../core/protobuf";
import {
  archiveCheckpointPath,
  backfilledTo,
  backfillRangeOf,
  insertDetails,
} from "./archived";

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

const STANZA = /^[0-9A-Za-z]{8,64}$/;
const UTF8 = new TextDecoder("utf-8", { fatal: false });

/** The text fields of a protobuf message, its nested messages' too (two levels down). */
function* textsOf(buf: Uint8Array, depth = 0): Generator<string> {
  for (const [, value] of eachField(buf)) {
    if (value instanceof Uint8Array) {
      const text = UTF8.decode(value);
      if (STANZA.test(text)) {
        yield text;
      } else if (depth < 2) {
        yield* textsOf(value, depth + 1);
      }
    }
  }
}

/**
 * The stanza id a reply quotes, from its media item's metadata: the text field naming another message of its chat.
 * ponytail: the field is not pinned (no probe of his store yet); matched against the chat's own messages, so a field
 * that names none gives no quote (replies then show none). Pin the field once a read-only probe names it.
 */
function quotedOf(
  r: DetailsRow,
  isInChat: (session: number, stanza: string) => boolean
) {
  if (!(r.metadata instanceof Uint8Array && r.session !== null)) {
    return null;
  }
  for (const text of textsOf(r.metadata)) {
    if (text !== r.id && isInChat(r.session, text)) {
      return text;
    }
  }
  return null;
}

/**
 * Writes the details of the store's rows `where` names (`DETAILS`' alias `m`) into the archive, deduped: each row's
 * `stream` is the archive rowid of its message's first version (none yet: skipped). How many were new.
 */
function copyDetails(
  whatsapp: Database,
  archive: Database,
  where: string,
  bindings: SQLQueryBindings[],
  seenAt: string
) {
  const inChat = whatsapp.query<{ x: number }, [number, string]>(
    "select 1 as x from ZWAMESSAGE where ZCHATSESSION = ? and ZSTANZAID = ? limit 1"
  );
  const firstVersion = archive.query<
    { stream: number | null },
    [string | null, string]
  >("select min(rowid) as stream from messages where chat is ? and id = ?");
  const rows = whatsapp
    .query<DetailsRow, SQLQueryBindings[]>(`${DETAILS} ${where}`)
    .all(...bindings);
  const details = rows.flatMap((r) => {
    const replyTo = quotedOf(r, (session, stanza) =>
      Boolean(inChat.get(session, stanza))
    );
    const preview =
      r.type === LINK && (r.url || r.title)
        ? JSON.stringify({
            description: null,
            image: r.media || null,
            title: r.title ?? null,
            url: r.url ?? null,
          })
        : null;
    const stream = firstVersion.get(r.chat, r.id)?.stream;
    return (replyTo || preview) && stream
      ? [[r.chat, r.id, stream, null, replyTo, null, preview, null, seenAt]]
      : [];
  });
  return insertDetails(archive, "id", details);
}

/** The details of the rows a routine copy read (`ZMESSAGEDATE` after `since`, Apple seconds). */
export const copyWhatsappDetails = (
  whatsapp: Database,
  archive: Database,
  since: number,
  seenAt: string
) => copyDetails(whatsapp, archive, "and m.ZMESSAGEDATE > ?", [since], seenAt);

/**
 * One slice of the one-time fill: the details of the store's rows by `Z_PK` from the start, up to the newest when it
 * started (what is newer, the routine copy's window covers), on its own cursor beside the copier's. How many were new.
 */
export function fillWhatsappDetails(
  whatsapp: Database,
  archive: Database,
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
    last && last < range.through ? last : range.through,
    range.through
  );
  return added;
}
