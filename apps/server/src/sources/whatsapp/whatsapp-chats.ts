import type { Database } from "bun:sqlite";
import { join } from "node:path";

import type { FilePart } from "../../core/chat-file-token";
import { clock, DAY } from "../../core/clock";
import type {
  ChatFile,
  ChatSummary,
  ReadThrough,
} from "../../wire/chat-message";
import { NO_NETWORK_MARKS } from "../../wire/chat-message";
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
  chatListOf,
  fingerprintOf,
  pageOf,
  parseChatJson,
  readChatsActive,
  readRowsPast,
  readTablesEnd,
  StoredChatPreview,
  textVersionsOf,
} from "../shared/chat-reads";
import {
  fromAppleS,
  idPartsOf,
  toAppleS,
  withoutForwardedLine,
} from "../shared/normalize";
import { isWhatsappGroup, readWhatsapp } from "./whatsapp";
import { WHATSAPP_PORTAL_ROOM_SHAPE } from "./whatsapp-bridge";
import {
  type Ctx,
  fileOfRow,
  latestChatRowOf,
  whatsappMessagesOf,
  STICKER,
  withWhatsappReadArchive,
  withWhatsappStore,
} from "./whatsapp-chat-format";
import {
  phoneOf,
  readWhatsappLidPhones,
  readWhatsappPortals,
  senderOf,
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

/** How far back `inPlace` fingerprints chats. */
const IN_PLACE_MS = 7 * DAY;
/** A mute ending further than this is WhatsApp's "always". */
const ALWAYS_MS = 10 * 365 * DAY;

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
  return whatsappMessagesOf(ctx, db, rows, () => chat, sender);
}

function readPage(
  ctx: Ctx,
  chat: string,
  at: Parameters<MessagingReads["page"]>[1],
  limit: number
) {
  return withWhatsappReadArchive(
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

function readChatList(
  ctx: Ctx,
  since: Date,
  before: Date | undefined,
  { chats: named = [], only }: { chats?: string[]; only?: true } = {}
) {
  return withWhatsappReadArchive(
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
  if (seconds === null || seconds === 0) {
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
  const rows = withWhatsappStore(
    ctx,
    (db) => {
      const hasPush =
        db
          .query<unknown, []>(
            "select 1 from sqlite_master where name = 'ZWACHATPUSHCONFIG'"
          )
          .get() !== null;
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
    (r) => keys.get(r.jid) ?? r.jid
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
  const rows = withWhatsappStore(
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
  return withWhatsappReadArchive(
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
        for (const r of rows) {
          if (r.chat === null) {
            continue;
          }
          const chat = canonical(r.chat);
          chats.add(chat);
          messages.set(
            archivedMessageId(
              "whatsapp",
              r.chat,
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
  return withWhatsappReadArchive(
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
    return undefined;
  }
  return withWhatsappReadArchive(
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
      return id !== undefined && id !== ""
        ? whatsappChatKeyOf(
            id,
            readWhatsappLidPhones(ctx.bridges, ctx.whatsapp)
          )
        : undefined;
    },
    end: () =>
      withWhatsappReadArchive(
        ctx,
        (db) => readTablesEnd(db, changedTablesOf(db)),
        {}
      ),
    fileOf: (_chat, id, part) => readFile(ctx, id, part),
    inPlace: () => readInPlace(ctx, now()),
    inPlaceFiles: [store, `${store}-wal`],
    messagesById: (wanted) =>
      withWhatsappReadArchive(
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
          return whatsappMessagesOf(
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
      withWhatsappReadArchive(ctx, () => {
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
