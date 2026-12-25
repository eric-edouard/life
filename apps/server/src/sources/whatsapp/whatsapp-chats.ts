import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { join } from "node:path";

import type { FilePart } from "../../core/chat-file-token";
import { clock, DAY } from "../../core/clock";
import type { StoreShape } from "../../core/sqlite";
import { withReadOnlyDb } from "../../core/sqlite";
import type {
  ChatFile,
  ChatMessage,
  ChatSummary,
  ReadThrough,
} from "../../wire/chat-message";
import {
  NO_NETWORK_MARKS,
  stickerFormatOf,
  UnavailableContent,
} from "../../wire/chat-message";
import { messageDetailsOf } from "../archive/archive-store";
import {
  ARCHIVE,
  archiveDb,
  archivedMessageId,
  archivedTitleReader,
  shownChatNameOf,
} from "../archive/archived";
import {
  BRIDGES,
  bridgeDbFile,
  withBridgeDb,
} from "../matrix/matrix-homeserver";
import type { MessagingReads } from "../shared/chat-contract";
import type { PageSide } from "../shared/chat-reads";
import {
  changedMessagesOf,
  chatFileKindOf,
  chatListOf,
  fingerprintOf,
  kindOfFiles,
  pageOf,
  parseChatJson,
  readChatsActive,
  readRowsPast,
  readTablesEnd,
  StoredChatPreview,
  textVersionsOf,
} from "../shared/chat-reads";
import {
  fileMimeOf,
  fromAppleS,
  idPartsOf,
  toAppleS,
  withoutForwardedLine,
} from "../shared/normalize";
import {
  isWhatsappGroup,
  phoneCallOf,
  readWhatsapp,
  SENT_AS,
} from "./whatsapp";
import { WHATSAPP_PORTAL_ROOM_SHAPE } from "./whatsapp-bridge";
import {
  phoneOf,
  readWhatsappLidPhones,
  senderOf,
  readWhatsappPortals,
  whatsappChatKeyOf,
  whatsappChatKeysOf,
} from "./whatsapp-lids";
import {
  readWhatsappReactions,
  withWhatsappReactionsToHim,
} from "./whatsapp-reactions";
import { readWhatsappTicks } from "./whatsapp-receipts";
import type { WhatsappRow } from "./whatsapp-window";
import {
  hasPhoneCallsTable,
  HIDDEN,
  readWhatsappPage,
  whatsappMessagesSqlOf,
} from "./whatsapp-window";

// WhatsApp's chats as Messaging reads them (glossary "messaging reads"): pages from the archive's copy through the
// window query (`whatsapp-window.ts`), marks and active reactions from the linked bridge.
// One 1:1 conversation is filed under its phone JID and each `@lid` WhatsApp later gives it: the chat key is the phone
// JID when one is known for a `@lid` (`readChatKeyOf`), and a page reads every key; ids keep the key a row was archived under.

/** WhatsApp allows an edit for 15 minutes; a version copied later than this after its message was not seen live. */
const EDIT_SEEN_LIVE_MS = 20 * 60 * 1000;
/** How far back `inPlace` fingerprints chats. */
const IN_PLACE_MS = 7 * DAY;
/** A mute ending further than this is WhatsApp's "always". */
const ALWAYS_MS = 10 * 365 * DAY;

// What a row of any other type is comes from its file, if any. Type 1 a photo, 2 a video, 3 a voice note, 7 a link, 8 a document, 11 a GIF, 15 a sticker, 59 a call.
const KINDS: Record<number, ChatMessage["kind"]> = {
  1: "photo",
  2: "video",
  3: "voice",
  7: "link",
  8: "file",
  11: "gif",
  15: "sticker",
  59: "call",
};
const STICKER = 15;
const DOCUMENT = 8;
const CALL = 59;

/**
 * Why a row with nothing to draw can't be shown. Type 5 is a location and 12 a message WhatsApp gave only his phone, its
 * details' kind saying why when the bridge does; the other types' meanings are not proven, so they are not named.
 */
function unavailableOf(
  r: WhatsappRow,
  reason: string | null | undefined
): UnavailableContent {
  if (r.type === STICKER) {
    return { kind: "sticker", reason: "failed" };
  }
  if (r.type === 5) {
    return { kind: "location", reason: "unsupported" };
  }
  return {
    kind: "message",
    reason:
      r.type === 12
        ? UnavailableContent.shape.reason.catch("withheld").parse(reason)
        : "unsupported",
  };
}

interface Ctx {
  archive: string;
  bridges: string;
  whatsapp?: string;
}

interface Details {
  kind: string | null;
  preview: string | null;
  replyTo: string | null;
}

const withArchive = <T>(ctx: Ctx, read: (db: Database) => T, none: T): T =>
  withReadOnlyDb(
    archiveDb("whatsapp", ctx.archive),
    read,
    none,
    messageDetailsOf("id")
  );

export const WHATSAPP_STORE_SHAPE: StoreShape = {
  ZWACHATSESSION: ["Z_PK", "ZCONTACTJID"],
  ZWAMESSAGE: ["Z_PK", "ZCHATSESSION", "ZISFROMME", "ZMESSAGEDATE"],
};

/** The app's own store, read-only; none when it isn't on this Mac. */
const withStore = <T>(ctx: Ctx, read: (db: Database) => T, none: T): T =>
  ctx.whatsapp === undefined
    ? none
    : withReadOnlyDb(
        join(ctx.whatsapp, "ChatStorage.sqlite"),
        read,
        none,
        undefined,
        { shape: WHATSAPP_STORE_SHAPE, store: "whatsapp" }
      );

/** A row's file as the page serves it, the one `read` makes (`readWhatsapp`), with what the chat page needs beside. */
function fileOfRow(
  ctx: Ctx,
  r: WhatsappRow,
  isGif = r.type === 11
): ChatFile | undefined {
  if (r.media === "" && r.type !== DOCUMENT && !(r.type in SENT_AS)) {
    return undefined;
  }
  const mime =
    fileMimeOf(r.media ? Bun.file(r.media).type : SENT_AS[r.type]) || "";
  const path = join(ctx.archive, "media", r.media);
  const present = r.media !== "" && existsSync(path);
  return {
    kind: chatFileKindOf(mime, {
      gif: isGif,
      sticker: r.type === STICKER,
      voice: r.type === 3,
    }),
    mime,
    ...(r.name ? { name: r.name } : {}),
    ...(present ? { path } : {}),
    present,
    ref: `whatsapp:${r.chat}/${r.id}`,
  };
}

/** A message's edit: its text versions counted, at its newest version's copy, approximate when copied too late to be live. */
function editedOf(r: WhatsappRow, rows: { seenAt: string; text: string }[]) {
  if (r.type === DOCUMENT) {
    return null;
  }
  const versions = textVersionsOf(rows);
  const last = versions.at(-1);
  if (!(last && versions.length > 1)) {
    return null;
  }
  return {
    approximate: Date.parse(last.seenAt) > Date.parse(r.at) + EDIT_SEEN_LIVE_MS,
    at: last.seenAt,
    versions: versions.length,
  };
}

/** A call row's line: its length (none when picked up on another device), missed when no one picked up. */
const callOf = (r: WhatsappRow): ChatMessage["call"] => {
  if (r.type !== CALL) {
    return null;
  }
  const call = r.call ? phoneCallOf(r.call) : { video: false };
  const seconds = call.answeredElsewhere ? null : (call.seconds ?? null);
  return { missed: seconds === 0, seconds, video: call.video };
};

/** A row as its chat message, with its details and its deletion read beside it. */
function messageOf(
  ctx: Ctx,
  chat: string,
  sender: (jid: string) => string,
  r: WhatsappRow,
  details: Details[],
  versions: { seenAt: string; text: string }[],
  deletedAt: string | null
): ChatMessage {
  const preview = parseChatJson(
    details.findLast((d) => d.preview)?.preview,
    StoredChatPreview.nullable(),
    null
  );
  const kept = details.find((d) => d.kind !== null)?.kind;
  const isGif = r.type === 11 || kept === "gif";
  const file = fileOfRow(ctx, r, isGif);
  const isSticker = r.type === STICKER;
  const format = stickerFormatOf(file?.mime, r.media);
  const replyTo = details.find((d) => d.replyTo !== null)?.replyTo;
  const files = file && !isSticker ? [file] : [];
  const link = preview && {
    description: preview.description,
    hasImage: preview.image !== null,
    title: preview.title,
    url: preview.url,
  };
  const kind = isGif
    ? "gif"
    : (KINDS[r.type] ?? kindOfFiles(files, link !== null));
  const text = withoutForwardedLine(r.text);
  const isBlank = isSticker
    ? file?.present !== true
    : text === "" && files.length === 0 && link === null && r.type !== CALL;
  return {
    at: r.at,
    call: callOf(r),
    chat,
    deleted: deletedAt ? { at: deletedAt } : null,
    delivery: null,
    edited: editedOf(r, versions),
    files,
    fromMe: r.fromMe === 1,
    id: archivedMessageId("whatsapp", r.chat, r.id),
    kind,
    link,
    reactions: [],
    replyTo: replyTo ? archivedMessageId("whatsapp", r.chat, replyTo) : null,
    sender: r.fromMe ? "me" : sender(r.sender ?? ""),
    senderName: null,
    sticker: isSticker
      ? { alt: null, animated: format !== "image", format }
      : null,
    text,
    ...(isBlank ? { unavailable: unavailableOf(r, kept) } : {}),
  };
}

/** A page's details and versions read together, never one SQLite call per message. */
function messagesOf(
  ctx: Ctx,
  db: Database,
  rows: WhatsappRow[],
  chatOf: (r: WhatsappRow) => string,
  sender: (jid: string) => string
) {
  if (!rows.length) {
    return [];
  }
  const reactions = Map.groupBy(
    readWhatsappReactions(
      ctx.whatsapp,
      {
        wanted: rows.map((r) => ({ chat: r.chat, id: String(r.id) })),
      },
      ctx
    ),
    (r) => JSON.stringify([r.chat, r.onId])
  );
  const wanted = JSON.stringify(
    rows.map((r) => ({
      at: r.at,
      chat: r.chat,
      fromMe: r.fromMe,
      id: String(r.id),
    }))
  );
  const pairOf = (r: { chat: string; id: string | number }) =>
    JSON.stringify([r.chat, String(r.id)]);
  const details = Map.groupBy(
    db
      .query<Details & { chat: string; id: string }, [string]>(
        `select d.chat, d.id, d.replyTo, d.kind, d.preview from json_each(?) w cross join message_details d
      on d.chat = json_extract(w.value, '$.chat') and d.id = json_extract(w.value, '$.id') order by d.stream`
      )
      .all(wanted),
    pairOf
  );
  const versions = Map.groupBy(
    db
      .query<
        { chat: string; id: string; text: string; seenAt: string },
        [string]
      >(
        `select m.chat, m.id, m.text, m.seenAt from json_each(?) w cross join messages m
      on m.chat = json_extract(w.value, '$.chat') and m.id = json_extract(w.value, '$.id')
      where m.type not in (6, 14) order by m.rowid`
      )
      .all(wanted),
    pairOf
  );
  const deleted = new Map(
    rows
      .filter((r) => r.deleted)
      .map((r) => [
        pairOf(r),
        db
          .query<{ at: string | null }, [string, string, string, number]>(
            `select min(seenAt) as at from messages where chat is ? and type = 14 and
              (id = 'bridge-delete:' || ? or (id not glob 'bridge-delete:*' and at = ? and fromMe = ?))`
          )
          .get(r.chat, String(r.id), r.at, r.fromMe)?.at ?? null,
      ])
  );
  return rows.map((r) => ({
    ...messageOf(
      ctx,
      chatOf(r),
      sender,
      r,
      details.get(pairOf(r)) ?? [],
      versions.get(pairOf(r)) ?? [],
      deleted.get(pairOf(r)) ?? null
    ),
    reactions: (reactions.get(pairOf(r))?.[0]?.reactions ?? []).map(
      (reaction) => ({
        fromMe: reaction.fromMe,
        key: reaction.key,
        sender: reaction.fromMe ? "me" : sender(reaction.sender),
      })
    ),
  }));
}

/** One canonical chat's page side, over every key it is kept under. */
function readSide(
  ctx: Ctx,
  db: Database,
  chat: string,
  side: PageSide,
  sender: (jid: string) => string
) {
  // A cursor names a read id; the archive compares the stanza.
  const cursor = side.cursor && {
    at: side.cursor.at,
    id: idPartsOf("whatsapp", side.cursor.id)?.key ?? side.cursor.id,
  };
  const rows = readWhatsappPage(
    db,
    whatsappChatKeysOf(chat, ctx.bridges, ctx.whatsapp),
    side.limit,
    { ...side, cursor }
  );
  return messagesOf(ctx, db, rows, () => chat, sender);
}

function readPage(
  ctx: Ctx,
  chat: string,
  at: Parameters<MessagingReads["page"]>[1],
  limit: number
) {
  return withArchive(
    ctx,
    (db) => {
      const sender = senderOf(readWhatsappLidPhones(ctx.bridges, ctx.whatsapp));
      return pageOf(
        at,
        limit,
        (side) => readSide(ctx, db, chat, side, sender),
        (id) => {
          const parts = idPartsOf("whatsapp", id);
          const row =
            parts &&
            db
              .query<{ at: string }, [string, string]>(
                "select at from messages where chat is ? and id = ? and type not in (6, 14) order by rowid desc limit 1"
              )
              .get(parts.chat, parts.key);
          return row ? { at: row.at, id } : undefined;
        }
      );
    },
    []
  );
}

const latestChatRowOf = <T extends { at: string; chat: string; row: number }>(
  rows: T[]
) =>
  rows
    .sort(
      (a, b) =>
        Date.parse(b.at) - Date.parse(a.at) ||
        a.chat.localeCompare(b.chat) ||
        a.row - b.row
    )
    .at(0);

function readChatList(
  ctx: Ctx,
  since: Date,
  before: Date | undefined,
  { chats: named = [], only }: { chats?: string[]; only?: true } = {}
) {
  return withArchive(
    ctx,
    (db) => {
      const lids = readWhatsappLidPhones(ctx.bridges, ctx.whatsapp);
      const canonical = (key: string) => whatsappChatKeyOf(key, lids);
      const sender = senderOf(lids);
      const chats = new Set(
        [
          ...(only ? [] : readChatsActive(db, ["messages"], since, before)),
          ...named,
        ].map(canonical)
      );
      const summaryOf = (chat: string): ChatSummary[] => {
        const [last] = readSide(
          ctx,
          db,
          chat,
          { direction: "before", isInclusive: false, limit: 1 },
          sender
        );
        if (!last) {
          return [];
        }
        const keys = whatsappChatKeysOf(chat, ctx.bridges, ctx.whatsapp);
        const incomingQuery = db.query<
          { at: string; chat: string; id: string; row: number },
          [string]
        >(
          `select rowid as row, chat, id, at from messages where chat = ? and fromMe = 0
            and type not in ${HIDDEN} order by at desc, rowid asc limit 1`
        );
        const incoming = latestChatRowOf(
          keys.flatMap((key) => incomingQuery.get(key) ?? [])
        );
        const nameQuery = db.query<
          { at: string; chat: string; name: string | null; row: number },
          [string]
        >(
          "select rowid as row, chat, at, chatName as name from messages where chat = ? and chatName is not null order by at desc, rowid asc limit 1"
        );
        const name = latestChatRowOf(
          keys.flatMap((key) => nameQuery.get(key) ?? [])
        )?.name;
        const isGroup = isWhatsappGroup(chat);
        const members = isGroup
          ? keys.flatMap((key) =>
              db
                .query<{ sender: string }, [string]>(
                  `select distinct sender from messages where chat = ?1
                  and fromMe = 0 and sender is not null`
                )
                .all(key)
                .map((r) => sender(r.sender))
                .filter(
                  (s) =>
                    !isWhatsappGroup(s) &&
                    !s.endsWith("@broadcast") &&
                    !s.endsWith("@newsletter")
                )
            )
          : [phoneOf(chat) ?? chat];
        return [
          {
            chat,
            isGroup,
            last,
            lastIncoming: incoming
              ? {
                  at: incoming.at,
                  id: archivedMessageId("whatsapp", incoming.chat, incoming.id),
                }
              : null,
            members: [...new Set(members)],
            name: shownChatNameOf(name),
            reactionsToHim: [],
          },
        ];
      };
      return withWhatsappReactionsToHim(
        chatListOf(chats, summaryOf),
        ctx.whatsapp,
        ctx
      );
    },
    []
  );
}

/** A mute's end as the network keeps it (Apple seconds): an instant, "always" when it is years away, none once past. */
const mutedUntilOf = (seconds: number | null, now: number) => {
  if (!seconds) {
    return null;
  }
  const until = fromAppleS(seconds).getTime();
  if (until <= now) {
    return null;
  }
  return until - now > ALWAYS_MS ? "always" : new Date(until).toISOString();
};

/** The bridge reports tags, mute changes and a 1:1's receipts, but no exact unread count. */
function readThroughOf(ctx: Ctx, chats: string[], now: number) {
  const through = new Map<string, ReadThrough>();
  if (ctx.whatsapp === undefined) {
    const portals = new Map(
      readWhatsappPortals(ctx.bridges).map((p) => [p.chat, p])
    );
    for (const chat of chats) {
      const p = portals.get(chat);
      const muted = p?.muted ?? 0;
      through.set(chat, {
        ...(p ? readWhatsappTicks(p, ctx) : { delivered: null, theirs: null }),
        mine: null,
        unread: null,
        network: p
          ? {
              archived: p.archived,
              markedUnread: null,
              pinned: p.pinned,
              mutedUntil:
                muted === -1000 || muted > now + ALWAYS_MS
                  ? "always"
                  : muted > now
                    ? new Date(muted).toISOString()
                    : null,
            }
          : NO_NETWORK_MARKS,
      });
    }
    return through;
  }
  const keys = new Map(
    chats.flatMap((chat) =>
      whatsappChatKeysOf(chat, ctx.bridges, ctx.whatsapp).map(
        (k) => [k, chat] as const
      )
    )
  );
  const rows = withStore(
    ctx,
    (db) => {
      const hasPush = db
        .query("select 1 from sqlite_master where name = 'ZWACHATPUSHCONFIG'")
        .get();
      return db
        .query<
          {
            archived: number | null;
            jid: string;
            muted: number | null;
            unread: number | null;
          },
          [string]
        >(
          `select s.ZCONTACTJID as jid, s.ZUNREADCOUNT as unread, s.ZARCHIVED as archived,
              ${hasPush ? "(select max(p.ZMUTEDUNTIL) from ZWACHATPUSHCONFIG p where p.ZJID = s.ZCONTACTJID)" : "null"} as muted
            from ZWACHATSESSION s where s.ZCONTACTJID in (select value from json_each(?1))`
        )
        .all(JSON.stringify([...keys.keys()]));
    },
    []
  );
  for (const [chat, sessions] of Map.groupBy(
    rows,
    (r) => keys.get(r.jid) as string
  )) {
    const muted = Math.max(...sessions.map((s) => s.muted ?? 0));
    through.set(chat, {
      delivered: null,
      mine: null,
      network: {
        archived: sessions.every((s) => s.archived === 1),
        markedUnread: sessions.some((s) => s.unread === -1),
        mutedUntil: mutedUntilOf(muted, now),
        pinned: null,
      },
      theirs: null,
      unread: sessions.reduce((n, s) => n + Math.max(0, s.unread ?? 0), 0),
    });
  }
  for (const chat of chats.filter((c) => !through.has(c))) {
    through.set(chat, {
      delivered: null,
      mine: null,
      network: NO_NETWORK_MARKS,
      theirs: null,
      unread: null,
    });
  }
  return through;
}

/**
 * Keep a fingerprint even when a portal has no reactions, so the first addition and last removal both refresh.
 */
function readInPlace(ctx: Ctx, now: number) {
  const lids = readWhatsappLidPhones(ctx.bridges, ctx.whatsapp);
  const canonical = (key: string) => whatsappChatKeyOf(key, lids);
  const rows = withStore(
    ctx,
    (db) =>
      db
        .query<
          {
            archived: number | null;
            jid: string;
            statuses: string | null;
            unread: number | null;
          },
          [number]
        >(
          `select s.ZCONTACTJID as jid, s.ZUNREADCOUNT as unread, s.ZARCHIVED as archived,
              (select group_concat(st || ':' || n) from (select m.ZMESSAGESTATUS as st, count(*) as n from ZWAMESSAGE m
                where m.ZCHATSESSION = s.Z_PK and m.ZISFROMME = 1 and m.ZMESSAGEDATE >= ?1
                group by m.ZMESSAGESTATUS order by m.ZMESSAGESTATUS)) as statuses
            from ZWACHATSESSION s where s.ZLASTMESSAGEDATE >= ?1 and s.ZCONTACTJID is not null`
        )
        .all(toAppleS(now - IN_PLACE_MS)),
    []
  );
  const reactions = Map.groupBy(
    readWhatsappReactions(
      ctx.whatsapp,
      { since: new Date(now - IN_PLACE_MS) },
      ctx
    ),
    (r) => canonical(r.chat)
  );
  const prints = new Map<string, string>();
  if (ctx.whatsapp === undefined) {
    for (const { chat, archived, pinned, muted } of readWhatsappPortals(
      ctx.bridges
    )) {
      prints.set(
        chat,
        fingerprintOf({
          archived,
          pinned,
          muted,
          reactions: reactions.get(chat) ?? [],
        })
      );
    }
    return prints;
  }
  for (const [chat, sessions] of Map.groupBy(rows, (r) => canonical(r.jid))) {
    prints.set(
      chat,
      fingerprintOf({
        reactions: reactions.get(chat) ?? [],
        sessions: sessions.toSorted((a, b) => a.jid.localeCompare(b.jid)),
      })
    );
  }
  for (const [chat, active] of reactions) {
    if (!prints.has(chat)) {
      prints.set(chat, fingerprintOf(active));
    }
  }
  return prints;
}

/** The tables `changed` reads: a call's length lands as a new `phone_calls` row, its message unchanged. */
const changedTablesOf = (db: Database) =>
  hasPhoneCallsTable(db)
    ? ["messages", "message_details", "phone_calls"]
    : ["messages", "message_details"];

function readChanged(ctx: Ctx, from: Record<string, number>) {
  return withArchive(
    ctx,
    (db) => {
      const lids = readWhatsappLidPhones(ctx.bridges, ctx.whatsapp);
      const canonical = (key: string) => whatsappChatKeyOf(key, lids);
      const chats = new Set<string>();
      const messages = new Map<string, string>();
      const to = { ...from };
      for (const table of changedTablesOf(db)) {
        const rows = readRowsPast<{ chat: string | null; id: string }>(
          db,
          table,
          "chat, id",
          from,
          to
        );
        for (const r of rows.filter((x) => x.chat !== null)) {
          const chat = canonical(r.chat as string);
          chats.add(chat);
          messages.set(
            archivedMessageId(
              "whatsapp",
              r.chat as string,
              r.id.replace(/^bridge-delete:/, "")
            ),
            chat
          );
        }
      }
      return { chats: [...chats], messages: changedMessagesOf(messages), to };
    },
    { chats: [], messages: [], to: from }
  );
}

function readVersions(ctx: Ctx, id: string) {
  const parts = idPartsOf("whatsapp", id);
  if (!parts) {
    return [];
  }
  return withArchive(
    ctx,
    (db) => {
      const rows = db
        .query<
          { at: string; seenAt: string; text: string; type: number },
          [string, string]
        >(
          "select at, seenAt, text, type from messages where chat is ? and id = ? and type not in (6, 14) order by rowid"
        )
        .all(parts.chat, parts.key);
      const texts = rows.some((r) => r.type === 8) ? [] : textVersionsOf(rows);
      return texts.length < 2
        ? []
        : texts.map((t, i) => ({
            at: i === 0 ? t.at : t.seenAt,
            text: withoutForwardedLine(t.text),
          }));
    },
    []
  );
}

/** The file a token names: the message's own (a document, a photo), its link's preview image, or the sticker it is. */
function readFile(ctx: Ctx, id: string, part: FilePart) {
  const parts = idPartsOf("whatsapp", id);
  if (!parts) {
    return;
  }
  return withArchive(
    ctx,
    (db): ChatFile | undefined => {
      const row = db
        .query<WhatsappRow, [string, string]>(
          `select id, chat, type, media, iif(type = 8, text, '') as name from messages
            where chat is ? and id = ? and type not in (6, 14) order by (media <> '') desc, rowid desc limit 1`
        )
        .get(parts.chat, parts.key);
      // The bridge's preview picture is the details' own; Desktop's is the link row's media.
      if (row && part === "preview" && row.type !== 7) {
        const image = parseChatJson(
          db
            .query<{ preview: string }, [string, string]>(
              "select preview from message_details where chat is ? and id = ? and preview is not null order by rowid desc limit 1"
            )
            .get(parts.chat, parts.key)?.preview,
          StoredChatPreview.partial(),
          {}
        ).image;
        return typeof image === "string"
          ? fileOfRow(ctx, { ...row, media: image })
          : undefined;
      }
      const isPart =
        (part === "preview" && row?.type === 7) ||
        (part === "sticker" && row?.type === STICKER) ||
        (typeof part === "object" &&
          part.file === 0 &&
          row?.type !== 7 &&
          row?.type !== STICKER);
      return row && isPart ? fileOfRow(ctx, row) : undefined;
    },
    undefined
  );
}

/** WhatsApp's messaging reads, over the archive's copy and the app's own store (both read-only). */
export function whatsappMessaging({
  archive = ARCHIVE,
  bridges = BRIDGES,
  whatsapp,
  now = () => clock().getTime(),
}: Partial<Ctx> & { now?: () => number } = {}): MessagingReads {
  const ctx: Ctx = { archive, bridges, whatsapp };
  const store =
    whatsapp !== undefined
      ? join(whatsapp, "ChatStorage.sqlite")
      : bridgeDbFile("whatsapp", bridges);
  return {
    changed: (from) => readChanged(ctx, from),
    changeStores: [archiveDb("whatsapp", archive)],
    chatList: (...args) => readChatList(ctx, ...args),
    chatOfRoom: (room) => {
      if (whatsapp === undefined)
        return readWhatsappPortals(bridges).find((p) => p.room === room)?.chat;
      const id = withBridgeDb(
        "whatsapp",
        (db) =>
          db
            .query<{ id: string }, [string]>(
              "select id from portal where mxid = ? limit 1"
            )
            .get(room)?.id,
        WHATSAPP_PORTAL_ROOM_SHAPE,
        bridges
      );
      return id
        ? whatsappChatKeyOf(
            id,
            readWhatsappLidPhones(ctx.bridges, ctx.whatsapp)
          )
        : undefined;
    },
    end: () =>
      withArchive(ctx, (db) => readTablesEnd(db, changedTablesOf(db)), {}),
    fileOf: (_chat, id, part) => readFile(ctx, id, part),
    inPlace: () => readInPlace(ctx, now()),
    inPlaceFiles: [store, `${store}-wal`],
    messagesById: (wanted) =>
      withArchive(
        ctx,
        (db) => {
          const sender = senderOf(
            readWhatsappLidPhones(ctx.bridges, ctx.whatsapp)
          );
          const canonical = new Map(wanted.map((r) => [r.id, r.chat]));
          const pairs = wanted.flatMap((r) => {
            const parts = idPartsOf("whatsapp", r.id);
            return parts ? [{ chat: parts.chat, id: parts.key }] : [];
          });
          const rows = db
            .query<WhatsappRow, [string]>(whatsappMessagesSqlOf(db))
            .all(JSON.stringify(pairs));
          return messagesOf(
            ctx,
            db,
            rows,
            (r) =>
              canonical.get(archivedMessageId("whatsapp", r.chat, r.id)) ??
              r.chat,
            sender
          );
        },
        []
      ),
    page: (chat, at, limit) => readPage(ctx, chat, at, limit),
    readChatKeyOf: () => {
      const lids = readWhatsappLidPhones(ctx.bridges, ctx.whatsapp);
      return (key) => whatsappChatKeyOf(key, lids);
    },
    readEvents: (chat, since, before) =>
      withArchive(ctx, () => {
        const canonical = whatsappChatKeyOf(
          chat,
          readWhatsappLidPhones(ctx.bridges, ctx.whatsapp)
        );
        return readWhatsapp(since, before, {
          archive: ctx.archive,
          bridges: ctx.bridges,
          chats: whatsappChatKeysOf(canonical, ctx.bridges, ctx.whatsapp),
          whatsapp: ctx.whatsapp,
        });
      }, []),
    readThrough: (chats) => readThroughOf(ctx, chats, now()),
    titleBefore: archivedTitleReader({
      archive: ctx.archive,
      chatsOf: (chat: string): readonly string[] => {
        const canonical = whatsappChatKeyOf(
          chat,
          readWhatsappLidPhones(ctx.bridges, ctx.whatsapp)
        );
        return whatsappChatKeysOf(canonical, ctx.bridges, ctx.whatsapp);
      },
      source: "whatsapp",
    }),
    versions: (_chat, id) => readVersions(ctx, id),
  };
}
