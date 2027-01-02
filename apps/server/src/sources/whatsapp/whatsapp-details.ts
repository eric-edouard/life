import type { Database, SQLQueryBindings } from "bun:sqlite";

import type { MessageDetail, WhatsappArchive } from "../archive/archive-store";
import { fieldsOf } from "../formats/protobuf";

// WhatsApp's message details (docs/SCHEMA.md): a link's preview (type 7) and a reply's quoted message, read from the
// app's store read-only and kept in the archive's `message_details`, keyed (chat, id). A sticker, GIF or voice note is
// already a `messages` row of its type, so no kind is copied; chat reactions are read live, never copied.

const LINK = 7;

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
