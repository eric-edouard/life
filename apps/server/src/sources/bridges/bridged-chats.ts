import type { Database, SQLQueryBindings } from "bun:sqlite";

import type { FilePart } from "../../core/chat-file-token";
import type { StoreShape } from "../../core/sqlite";
import type {
  ChatFile,
  ChatMessage,
  ChatSummary,
} from "../../wire/chat-message";
import {
  ARCHIVE,
  archiveDb,
  archivedMessageId,
  archivedTitleReader,
  shownChatNameOf,
  wordsSqlOf,
} from "../archive/archived";
import {
  BRIDGES,
  OWNER,
  readHomeserverRooms,
  SYNAPSE,
  withHomeserver,
} from "../matrix/matrix-homeserver";
import { isBridgeAdded } from "../matrix/matrix-login";
import type { MessagingReads } from "../shared/chat-contract";
import type { PageSide } from "../shared/chat-reads";
import {
  changedMessagesOf,
  chatListOf,
  mergedSide,
  pageOf,
  parseChatJson,
  readChatsActive,
  readRowsPast,
  readTablesEnd,
  StoredChatPreview,
  textVersionsOf,
} from "../shared/chat-reads";
import type { Network } from "../shared/networks";
import {
  bridgedChatFileOf,
  type Ctx,
  keyOf,
  bridgedChatKeys,
  type MessageRow,
  bridgedMessagesOf,
  readFilesOf,
  readMessageIdOfEvent,
  readReactionsToHim,
  sideSql,
  StickerFile,
  type StickerRow,
  StoredFile,
  storedOf,
  VISIBLE,
  withBridgedReadArchive,
} from "./bridged-chat-format";
import { bridgeContextOf } from "./bridged-copy";
import { bridgedMimeOf } from "./bridged-details";
import {
  isBridgedGroup,
  readBridgedThrough,
  readReadOnlyRooms,
  readRoomMembers,
} from "./bridged-read-through";
import { asReadOf, readBridged } from "./bridged-reads";

// A bridged network's chats as Messaging reads them (glossary "messaging reads"), from its archive: pages over the
// `(chat, at)` index of `messages` (never `LATEST_VERSIONS`), each message's latest version as `read` takes it
// (`asReadOf`), its stickers, chat reactions and details beside it. Read through is `bridged-read-through.ts`'s. A chat
// is its room (an export's chat its own key), with the rooms it had on an earlier homeserver (`roomsNowOf`): a page reads
// every key, and ids keep the key a row was archived under.

/** One keyset read of a chat's rows: its messages and stickers merged by `(at, stream)`. */
function readRows(
  ctx: Ctx,
  db: Database,
  history: string,
  chat: string,
  side: PageSide
) {
  const m = sideSql(side, "m", "id");
  const s = sideSql(side, "s", "stream");
  const bindingsOf = (key: string): SQLQueryBindings[] => [
    key,
    side.cursor?.at ?? null,
    side.cursor ? storedOf(ctx, side.cursor.id).stream : null,
    side.limit,
  ];
  const messages = db.query<MessageRow, SQLQueryBindings[]>(
    `${VISIBLE} and m.chat = ?1 ${m.where} and ${history} order by ${m.order} limit ?4`
  );
  const stickers = db.query<StickerRow, SQLQueryBindings[]>(
    `select s.eventId, s.stream as id, s.chat, s.sender, s.fromMe, s.at, s.alt, s.file from stickers s
        where s.chat = ?1 ${s.where} and s.removed = 0
          and not exists (select 1 from stickers r where r.chat = s.chat and r.eventId = s.eventId and r.removed = 1)
        order by ${s.order} limit ?4`
  );
  return mergedSide<MessageRow | StickerRow>(
    // Each key's own rows, by its index: never one sort over them all.
    bridgedChatKeys(ctx, chat).flatMap((key) => [
      messages.all(...bindingsOf(key)),
      stickers.all(...bindingsOf(key)),
    ]),
    side.direction,
    (r) => r.id,
    side.limit
  );
}

/**
 * One side of a chat's page, everything beside its rows read with them. A notice that only ends a call is dropped
 * after the read, so the side reads on past its last row until `limit` messages are kept or the chat runs out.
 */
function readSide(
  ctx: Ctx,
  db: Database,
  history: string,
  chat: string,
  side: PageSide
) {
  const kept: ChatMessage[] = [];
  let next = side;
  for (;;) {
    const rows = readRows(ctx, db, history, chat, next);
    kept.push(...bridgedMessagesOf(ctx, db, history, chat, rows));
    const last = rows.at(-1);
    if (!last || rows.length < next.limit || kept.length >= side.limit) {
      return kept;
    }
    next = {
      cursor: {
        at: last.at,
        id: archivedMessageId(ctx.source, last.chat, last.id),
      },
      direction: side.direction,
      isInclusive: false,
      limit: side.limit - kept.length,
    };
  }
}

/** Where a page around a message starts: that message's (or sticker's) `(at, id)`. */
function cursorOf(ctx: Ctx, db: Database, id: string) {
  const { stored, stream } = storedOf(ctx, id);
  const row =
    db
      .query<{ at: string }, [string, number]>(
        "select at from messages where chat = ? and id = ? limit 1"
      )
      .get(stored, stream) ??
    db
      .query<{ at: string }, [string, number]>(
        "select at from stickers where chat = ? and stream = ? limit 1"
      )
      .get(stored, stream);
  return row ? { at: row.at, id } : undefined;
}

/** The tables `changed` reads, each with how a row names its message: its stream id, or the event it is on. */
const CHANGED_TABLES = [
  ["messages", "id", "null"],
  ["stickers", "stream", "null"],
  ["reactions", "null", "onEventId"],
  ["message_details", "null", "eventId"],
] as const;

/** Rows past `from` in every table a page reads: the chats they moved and their messages, each with its chat. */
function readChanged(ctx: Ctx, from: Record<string, number>) {
  return withBridgedReadArchive(
    ctx,
    (db) => {
      const canonical = keyOf(ctx);
      const chats = new Set<string>();
      const messages = new Map<string, string>();
      const to = { ...from };

      for (const [table, id, eventId] of CHANGED_TABLES) {
        const rows = readRowsPast<{
          chat: string;
          eventId: string | null;
          id: number | null;
        }>(db, table, `chat, ${id} as id, ${eventId} as eventId`, from, to);
        for (const r of rows) {
          chats.add(canonical(r.chat));
          const read =
            r.id === null
              ? readMessageIdOfEvent(ctx, db, r.chat, r.eventId)
              : archivedMessageId(ctx.source, r.chat, r.id);
          if (read !== null && read !== "") {
            messages.set(read, canonical(r.chat));
          }
        }
      }
      return { chats: [...chats], messages: changedMessagesOf(messages), to };
    },
    { chats: [], messages: [], to: from }
  );
}

/** A message's text versions, oldest first: the original at its own instant, each edit at its `editedAt` (stream order). */
function readVersions(ctx: Ctx, id: string) {
  const { stored, stream } = storedOf(ctx, id);
  return withBridgedReadArchive(
    ctx,
    (db) => {
      const event = db
        .query<{ eventId: string }, [string, number]>(
          "select eventId from messages where chat = ? and id = ? limit 1"
        )
        .get(stored, stream)?.eventId;
      if (event === undefined || event === "") {
        return [];
      }
      const texts = textVersionsOf(
        db
          .query<
            { at: string; seenAt: string; text: string },
            [string, string, string | null]
          >(
            `select at, seenAt, ${wordsSqlOf("text", "?3")} as text from messages
              where chat = ?1 and eventId = ?2 and deleted = 0 order by rowid`
          )
          .all(stored, event, readFilesOf(db, stored, event))
      );
      if (texts.length < 2) {
        return [];
      }
      const edits = db
        .query<{ editedAt: string }, [string, string]>(
          "select editedAt from message_details where chat = ? and eventId = ? and editedAt is not null order by stream"
        )
        .all(stored, event);
      return texts.map((t, i) => ({
        at: i === 0 ? t.at : (edits[i - 1]?.editedAt ?? t.seenAt),
        text: t.text,
      }));
    },
    []
  );
}

/** The file a token names: a sticker's, a message's nth, or its link preview's image (the newest). */
function readFile(ctx: Ctx, id: string, part: FilePart) {
  const { stored, stream } = storedOf(ctx, id);
  return withBridgedReadArchive(
    ctx,
    (db): ChatFile | undefined => {
      if (part === "sticker") {
        const f = parseChatJson(
          db
            .query<{ file: string }, [string, number]>(
              "select file from stickers where chat = ? and stream = ? limit 1"
            )
            .get(stored, stream)?.file,
          StickerFile,
          {}
        );
        return f.url !== null && f.url !== undefined && f.url !== ""
          ? bridgedChatFileOf(
              ctx,
              {
                fileName: f.name ?? undefined,
                id: f.url,
                mimeType: f.mime ?? undefined,
              },
              { sticker: true }
            )
          : undefined;
      }
      const message = db
        .query<{ eventId: string; type: string }, [string, number]>(
          "select eventId, type from messages where chat = ? and id = ? limit 1"
        )
        .get(stored, stream);
      const event = message?.eventId;
      if (message && typeof part === "object") {
        const files = readFilesOf(db, stored, message.eventId);
        const f = parseChatJson(files, StoredFile.array(), [])[part.file];
        return (
          f &&
          bridgedChatFileOf(ctx, {
            ...f,
            mimeType: bridgedMimeOf(message.type, f.mimeType),
          })
        );
      }
      const preview =
        event !== undefined && event !== ""
          ? db
              .query<{ preview: string }, [string, string]>(
                "select preview from message_details where chat = ? and eventId = ? and preview is not null order by stream desc limit 1"
              )
              .get(stored, event)?.preview
          : undefined;
      const url = parseChatJson(preview, StoredChatPreview.partial(), {}).image;
      return url !== null && url !== undefined && url !== ""
        ? bridgedChatFileOf(ctx, { id: url })
        : undefined;
    },
    undefined
  );
}

/** The homeserver's memberships `isPortalRoom` counts. */
export const SYNAPSE_PORTAL_ROOM_SHAPE: StoreShape = {
  room_memberships: ["room_id", "user_id", "membership"],
};

/**
 * Whether a room on the shared homeserver is this bridge's chat, as `copyBridged` copies it: its bot joined, and someone
 * but the bot and him in it (not the bot's own DM). Every bridge shares one homeserver, so its room list alone can't say.
 */
function isPortalRoom(ctx: Ctx, room: string) {
  if (!isBridgeAdded(ctx.source)) {
    return false;
  }
  const { bot } = bridgeContextOf(ctx.source);
  const row = withHomeserver(
    ctx.synapse,
    (hs) =>
      hs
        .query<{ bot: number; others: number }, [string, string, string]>(
          `select (select count(*) from room_memberships where room_id = ?1 and user_id = ?2 and membership = 'join') as bot,
          (select count(*) from room_memberships where room_id = ?1 and user_id <> ?2 and user_id <> ?3) as others`
        )
        .get(room, bot, OWNER),
    SYNAPSE_PORTAL_ROOM_SHAPE
  );
  return (
    row !== null &&
    row !== undefined &&
    row.bot > 0 &&
    row.others > 0 &&
    !readReadOnlyRooms(ctx.source, ctx.synapse, [room]).has(room)
  );
}

/** The newest of the rows each of a chat's keys gave. */
const newestOf = <T extends { at: string }>(rows: (T | null)[]) =>
  rows
    .filter((r) => r !== null)
    .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at))[0];

/** One bridged network's messaging reads, over its archive and the homeserver, both read-only. */
export function bridgedMessaging(
  network: Network,
  { archive = ARCHIVE, synapse = SYNAPSE, bridges = BRIDGES } = {}
): MessagingReads {
  const ctx: Ctx = {
    archive,
    bridges,
    callOf: network.callOf,
    linkTitleOf: network.linkTitleOf,
    source: network.name,
    synapse,
    unavailableOf: network.unavailableOf,
  };
  return {
    changed: (from) => readChanged(ctx, from),
    changeStores: [archiveDb(network.name, archive)],
    chatList: (since, before, { chats: named = [], only } = {}) =>
      withBridgedReadArchive(
        ctx,
        (db) => {
          const history = asReadOf(readHomeserverRooms(ctx.synapse));
          const chats = new Set(
            [
              ...(only
                ? []
                : readChatsActive(db, ["messages", "stickers"], since, before)),
              ...named,
            ].map(keyOf(ctx))
          );
          if (!only) {
            for (const room of readReadOnlyRooms(ctx.source, ctx.synapse, [
              ...chats,
            ])) {
              chats.delete(room);
            }
          }
          const rooms = readRoomMembers(ctx.source, ctx.synapse, [...chats]);
          const summaryOf = (chat: string): ChatSummary[] => {
            const [last] = readSide(ctx, db, history, chat, {
              direction: "before",
              isInclusive: false,
              limit: 1,
            });
            if (!last) {
              return [];
            }
            const keys = bridgedChatKeys(ctx, chat);
            const nameOf = db.query<
              { at: string; chatName: string | null },
              [string]
            >(
              "select at, chatName from messages where chat = ? order by at desc limit 1"
            );
            const incomingOf = db.query<
              { at: string; chat: string; id: number },
              [string]
            >(
              `select m.id, m.at, m.chat from messages m where m.chat = ? and m.fromMe = 0 and ${history}
              order by m.at desc, m.id desc limit 1`
            );
            const name = newestOf(keys.map((k) => nameOf.get(k)))?.chatName;
            const incoming = newestOf(keys.map((k) => incomingOf.get(k)));
            const members =
              rooms.get(chat) ??
              db
                .query<{ sender: string }, [string]>(
                  "select distinct sender from messages where chat = ? and fromMe = 0 and sender is not null"
                )
                .all(chat)
                .map((r) => r.sender);
            return [
              {
                chat,
                isGroup: isBridgedGroup(ctx.source, db, chat, members, bridges),
                last,
                lastIncoming: incoming
                  ? {
                      at: incoming.at,
                      id: archivedMessageId(
                        ctx.source,
                        incoming.chat,
                        incoming.id
                      ),
                    }
                  : null,
                members,
                name: shownChatNameOf(name),
                reactionsToHim: keys
                  .flatMap((k) => readReactionsToHim(ctx, db, k, last.at))
                  .sort((a, b) => Date.parse(b.at) - Date.parse(a.at)),
              },
            ];
          };
          return chatListOf(chats, summaryOf);
        },
        []
      ),
    chatOfRoom: (room) => (isPortalRoom(ctx, room) ? room : undefined),
    end: () =>
      withBridgedReadArchive(
        ctx,
        (db) =>
          readTablesEnd(
            db,
            CHANGED_TABLES.map(([t]) => t)
          ),
        {}
      ),
    fileOf: (_chat, id, part) => readFile(ctx, id, part),
    messagesById: (wanted) =>
      withBridgedReadArchive(
        ctx,
        (db) => {
          const history = asReadOf(readHomeserverRooms(synapse));
          const canonical = keyOf(ctx);
          const pairs = JSON.stringify(
            wanted.map((r) => {
              const { stored, stream } = storedOf(ctx, r.id);
              return { chat: stored, id: stream };
            })
          );
          const rows = db
            .query<MessageRow, [string]>(
              `${VISIBLE} and (m.chat, m.id) in (select json_extract(value, '$.chat'), json_extract(value, '$.id') from json_each(?1)) and ${history}`
            )
            .all(pairs);
          return [...Map.groupBy(rows, (r) => r.chat)].flatMap(
            ([stored, group]) =>
              bridgedMessagesOf(ctx, db, history, canonical(stored), group)
          );
        },
        []
      ),
    page: (chat, at, limit) =>
      withBridgedReadArchive(
        ctx,
        (db) => {
          const history = asReadOf(readHomeserverRooms(synapse));
          return pageOf(
            at,
            limit,
            (side) => readSide(ctx, db, history, chat, side),
            (id) => cursorOf(ctx, db, id)
          );
        },
        []
      ),
    readChatKeyOf: () => keyOf(ctx),
    readEvents: (chat, since, before) =>
      withBridgedReadArchive(
        ctx,
        () =>
          bridgedChatKeys(ctx, chat)
            .flatMap((key) =>
              readBridged(network, since, before, {
                archive,
                chat: key,
                synapse,
              })
            )
            .sort((a, b) => Date.parse(a.at) - Date.parse(b.at)),
        []
      ),
    readThrough: (chats) =>
      withBridgedReadArchive(
        ctx,
        (db) =>
          readBridgedThrough(ctx.source, db, synapse, chats, bridges, (chat) =>
            bridgedChatKeys(ctx, chat)
          ),
        new Map()
      ),
    titleBefore: archivedTitleReader({
      archive,
      chatsOf: (chat: string) => bridgedChatKeys(ctx, chat),
      extraSqlOf: (): string => asReadOf(readHomeserverRooms(synapse)),
      source: ctx.source,
    }),
    versions: (_chat, id) => readVersions(ctx, id),
  };
}
