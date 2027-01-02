import type { Database } from "bun:sqlite";

import { z } from "zod";

import { parseJsonWith } from "../../core/json";
import type { StoreShape } from "../../core/sqlite";
import type { SourceEvent } from "../../records/source";
import type { NetworkMarks, ReadThrough } from "../../wire/chat-message";
import { NO_NETWORK_MARKS } from "../../wire/chat-message";
import { archivedMessageId } from "../archive/archived";
import { BRIDGES, withHomeserver } from "../matrix/matrix-homeserver";
import { isBridgeAdded } from "../matrix/matrix-login";
import { recordedGroupOf } from "./bridged";
import { bridgeContextOf } from "./bridged-copy";
import { bridgedHandleOf } from "./bridged-details";

// What a bridged chat's room says beyond its messages, read from the homeserver with his own account, read-only: who is
// in it, where he and they read up to, his unread count (`unread_count`, which still counts once his real-app mute
// becomes a push rule; never `notif_count`), and the network's marks (his tags, marked unread, a muting push rule).

const roomTagContentSchema = z.looseObject({
  order: z.union([z.number(), z.string()]).optional(),
  unread: z.boolean().optional(),
});

const powerLevelsContentSchema = z.looseObject({
  events: z.record(z.string(), z.coerce.number()).optional(),
  events_default: z.coerce.number().optional(),
  users: z.record(z.string(), z.coerce.number()).optional(),
  users_default: z.coerce.number().optional(),
});

const stateEventSchema = z.object({
  content: powerLevelsContentSchema.optional(),
});

const parseRoomJson = <T extends z.ZodType>(
  json: string | null | undefined,
  schema: T,
  fallback: z.infer<T>
): z.infer<T> =>
  json !== null && json !== undefined && json !== ""
    ? parseJsonWith(json, schema, "bridged read-through room json")
    : fallback;

/** What a read-through needs of the homeserver; the room's tags, account data, push rules and receipts are probed (`has`). */
export const SYNAPSE_ROOM_MEMBERS_SHAPE: StoreShape = {
  room_memberships: [
    "room_id",
    "user_id",
    "membership",
    "event_stream_ordering",
  ],
};
export const SYNAPSE_READ_THROUGH_SHAPE: StoreShape = {
  events: ["event_id", "origin_server_ts"],
};

/** Each of `rooms`' people but him and the bridge's bot, as `read` writes senders; none while the bridge isn't added. */
export function readRoomMembers(
  bridge: string,
  synapse: string,
  rooms: readonly string[]
) {
  const members = new Map<string, string[]>();
  if (!isBridgeAdded(bridge)) {
    return members;
  }
  const { bot, mine, prefix } = bridgeContextOf(bridge);
  const rows =
    withHomeserver(
      synapse,
      (hs) =>
        hs
          .query<{ room: string; user: string }, [string]>(
            `select room_id as room, user_id as user from room_memberships r
            where r.room_id in (select value from json_each(?1)) and membership = 'join'
            and event_stream_ordering = (select max(x.event_stream_ordering) from room_memberships x
              where x.room_id = r.room_id and x.user_id = r.user_id)`
          )
          .all(JSON.stringify(rooms)),
      SYNAPSE_ROOM_MEMBERS_SHAPE
    ) ?? [];
  for (const r of rows) {
    if (r.user !== bot && !mine.has(r.user)) {
      members.set(r.room, [
        ...(members.get(r.room) ?? []),
        bridgedHandleOf(r.user, prefix),
      ]);
    }
  }
  return members;
}

/**
 * Rooms among `rooms` where none of his Matrix users (`mine`) hold enough power to send `m.room.message`
 * (e.g. Messenger read-only broadcast channels). Empty when the bridge isn't added or the homeserver lacks state tables.
 */
export function readReadOnlyRooms(
  bridge: string,
  synapse: string,
  rooms: readonly string[]
): Set<string> {
  const readOnly = new Set<string>();
  if (!isBridgeAdded(bridge) || rooms.length === 0) {
    return readOnly;
  }
  const { mine } = bridgeContextOf(bridge);
  withHomeserver(
    synapse,
    (hs) => {
      const has = (table: string) =>
        Boolean(
          hs.query("select 1 from sqlite_master where name = ?").get(table)
        );
      if (!(has("current_state_events") && has("event_json"))) {
        return;
      }
      const rows = hs
        .query<{ json: string; room: string }, [string]>(
          `select c.room_id as room, j.json from current_state_events c
            join event_json j on j.event_id = c.event_id
            where c.room_id in (select value from json_each(?1))
              and c.type = 'm.room.power_levels'`
        )
        .all(JSON.stringify(rooms));
      for (const r of rows) {
        const content = parseRoomJson(r.json, stateEventSchema, {}).content;
        if (!content) {
          continue;
        }
        const required =
          content.events?.["m.room.message"] ?? content.events_default ?? 0;
        const defaultUser = content.users_default ?? 0;
        const mineLevel = Math.max(
          ...[...mine].map((u) => content.users?.[u] ?? defaultUser)
        );
        if (mineLevel < required) {
          readOnly.add(r.room);
        }
      }
    },
    SYNAPSE_ROOM_MEMBERS_SHAPE
  );
  return readOnly;
}

/**
 * Whether a bridged room is a group, from `members`, its people but him. The bridge's own portal decides. A room the
 * bridge has no portal for never counts as 1:1 by that count alone: its one member must also be who the chat is named
 * after, as a bridge titles a 1:1.
 */
export function isBridgedGroup(
  bridge: string,
  archive: Database,
  chat: string,
  members: readonly string[],
  bridges = BRIDGES
) {
  const recorded = recordedGroupOf(bridge, chat, bridges);
  if (recorded !== undefined) {
    return recorded;
  }
  const [only, ...others] = members;
  if (only === undefined || others.length > 0) {
    return only !== undefined;
  }
  const isNamedAfter = archive
    .query(
      "select 1 from messages where chat = ? and sender = ? and fromMe = 0 and senderName = chatName limit 1"
    )
    .get(chat, only);
  return isNamedAfter === null;
}

/** The network's own marks on a room, from his account data: favourite (pinned), low priority (archived), marked unread, a muting push rule. */
function networkMarksOf(
  hs: Database,
  has: (table: string) => boolean,
  room: string,
  his: string
): NetworkMarks {
  const tags = has("room_tags")
    ? hs
        .query<{ content: string; tag: string }, [string, string]>(
          "select tag, content from room_tags where room_id = ?1 and user_id in (select value from json_each(?2))"
        )
        .all(room, his)
    : [];
  const favourite = tags.find((t) => t.tag === "m.favourite");
  const unread = has("room_account_data")
    ? hs
        .query<{ content: string }, [string, string]>(
          `select content from room_account_data where room_id = ?1 and user_id in (select value from json_each(?2))
            and account_data_type in ('m.marked_unread', 'com.famedly.marked_unread') order by stream_id desc limit 1`
        )
        .get(room, his)
    : null;
  const isMuted =
    has("push_rules") &&
    hs
      .query<{ actions: string; enabled: number | null }, [string, string]>(
        `select p.actions, e.enabled from push_rules p
          left join push_rules_enable e on e.user_name = p.user_name and e.rule_id = p.rule_id
          where p.user_name in (select value from json_each(?2)) and (p.rule_id = ?1 or instr(p.conditions, ?1) > 0)`
      )
      .all(room, his)
      .some((r) => r.enabled !== 0 && !r.actions.includes('"notify"'));
  return {
    archived: tags.some((t) => t.tag === "m.lowpriority") ? true : null,
    markedUnread: unread
      ? Boolean(parseRoomJson(unread.content, roomTagContentSchema, {}).unread)
      : null,
    mutedUntil: isMuted ? "always" : null,
    pinned: favourite
      ? Number(
          parseRoomJson(favourite.content, roomTagContentSchema, {}).order ?? 0
        )
      : null,
  };
}

/**
 * Read through of each room given (`MessagingReads.readThrough`): `archive` the network's archive, open. His read point
 * and theirs (1:1 only) are the newest message, under any of the chat's keys, at or before the event each receipt names.
 */
export function readBridgedThrough(
  bridge: SourceEvent["source"],
  archive: Database,
  synapse: string,
  chats: string[],
  bridges = BRIDGES,
  keysOf = (chat: string): readonly string[] => [chat]
) {
  const through = new Map<string, ReadThrough>(
    chats.map((chat) => [
      chat,
      {
        delivered: null,
        mine: null,
        network: NO_NETWORK_MARKS,
        theirs: null,
        unread: null,
      },
    ])
  );
  if (!isBridgeAdded(bridge)) {
    return through;
  }
  const rooms = readRoomMembers(bridge, synapse, chats);
  const his = JSON.stringify([...bridgeContextOf(bridge).mine]);
  withHomeserver(
    synapse,
    (hs) => {
      const has = (table: string) =>
        Boolean(
          hs.query("select 1 from sqlite_master where name = ?").get(table)
        );
      const tsOf = hs.query<{ ts: number }, [string]>(
        "select origin_server_ts as ts from events where event_id = ?"
      );
      const newest = archive.query<
        { at: string; chat: string; id: number },
        [string, string, number]
      >(
        `select id, at, chat from messages where chat = ?1 and at <= ?2 and (?3 = 0 or fromMe = 1)
        order by at desc, id desc limit 1`
      );
      // The newest message (his alone with `isHisOnly`) at or before an event of the room.
      const newestTo = (chat: string, event: string, isHisOnly: boolean) => {
        const ts = tsOf.get(event)?.ts;
        const to = ts === undefined ? "" : new Date(ts).toISOString();
        const [row] = keysOf(chat)
          .flatMap((key) => newest.get(key, to, isHisOnly ? 1 : 0) ?? [])
          .toSorted((a, b) => Date.parse(b.at) - Date.parse(a.at));
        return (
          row && { at: row.at, id: archivedMessageId(bridge, row.chat, row.id) }
        );
      };
      const receipts = has("receipts_linearized")
        ? hs.query<{ event: string; isHis: number }, [string, string]>(
            `select event_id as event, user_id in (select value from json_each(?2)) as isHis from receipts_linearized
            where room_id = ?1 and receipt_type in ('m.read', 'm.read.private') order by stream_id`
          )
        : undefined;
      const unread = has("event_push_summary")
        ? hs.query<{ n: number | null }, [string, string]>(
            "select sum(unread_count) as n from event_push_summary where room_id = ?1 and user_id in (select value from json_each(?2))"
          )
        : undefined;
      for (const chat of chats) {
        const read = receipts?.all(chat, his) ?? [];
        const hisRead = read.findLast((r) => r.isHis);
        const theirRead = read.findLast((r) => !r.isHis);
        const isGroup = isBridgedGroup(
          bridge,
          archive,
          chat,
          rooms.get(chat) ?? [],
          bridges
        );
        const n = unread?.get(chat, his)?.n;
        through.set(chat, {
          delivered: null,
          mine: (hisRead && newestTo(chat, hisRead.event, false)) ?? null,
          network: networkMarksOf(hs, has, chat, his),
          theirs:
            theirRead !== undefined && !isGroup
              ? (newestTo(chat, theirRead.event, true)?.id ?? null)
              : null,
          unread: typeof n === "number" ? n : null,
        });
      }
    },
    SYNAPSE_READ_THROUGH_SHAPE
  );
  return through;
}
