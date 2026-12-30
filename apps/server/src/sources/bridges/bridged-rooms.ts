import type { StoreShape } from "../../core/sqlite";
import { withReadOnlyDb } from "../../core/sqlite";
import { ARCHIVE, archiveDb } from "../archive/archived";
import {
  BRIDGES,
  bridgeStampOf,
  readHomeserverRooms,
  SYNAPSE,
  withBridgeDb,
  withHomeserver,
} from "../matrix/matrix-homeserver";
import { bridgeContextOf } from "./bridged-copy";
import { bridgedHandleOf } from "./bridged-details";

// A homeserver made again (Life moved to another computer, or repaired) gives every chat a new room, while the archive
// keeps what it read under the old one. This says which old room is which room now, so both are one chat.

export const BRIDGE_ROOM_NAMES_SHAPE: StoreShape = {
  portal: ["mxid", "name"],
};
export const SYNAPSE_ROOM_MESSAGES_SHAPE: StoreShape = {
  event_json: ["event_id", "json"],
  events: ["event_id", "room_id", "type", "sender", "origin_server_ts"],
};

interface Where {
  archive?: string;
  bridges?: string;
  synapse?: string;
}
type Rooms = ReadonlyMap<string, string>;
const NONE: Rooms = new Map();
const kept = new Map<string, { rooms: Rooms; stamp: string }>();

/**
 * Each archived room the homeserver no longer has, with the room its chat is in now. Life sends by this, so it takes
 * proof: a message of someone else's the bridge filled in again (same sender, instant and words) in a chat of the same
 * name, and no second room that fits. An old room with none stays a chat of its own. Read again once the bridge's
 * database moves; a read that fails keeps the last good answer.
 */
export function roomsNowOf(
  bridge: string,
  { archive = ARCHIVE, bridges = BRIDGES, synapse = SYNAPSE }: Where = {}
): Rooms {
  const key = [bridge, archive, bridges, synapse].join("\0");
  const last = kept.get(key);
  try {
    const stamp = bridgeStampOf(bridge, bridges);
    if (last?.stamp === stamp) {
      return last.rooms;
    }
    const rooms = readRoomsNow(bridge, { archive, bridges, synapse });
    kept.set(key, { rooms, stamp });
    return rooms;
  } catch {
    return last?.rooms ?? NONE;
  }
}

/** The archived rooms the homeserver doesn't have. A room's id starts with "!"; an export's chat has a key of its own. */
const readOldRooms = (bridge: string, archive: string, here: string[]) =>
  withReadOnlyDb(
    archiveDb(bridge, archive),
    (db) => {
      const now = new Set(here);
      return db
        .query<{ chat: string }, []>(
          `select distinct chat from messages where chat >= '!' and chat < '"'`
        )
        .all()
        .flatMap((r) => (now.has(r.chat) ? [] : [r.chat]));
    },
    []
  );

function readRoomsNow(
  bridge: string,
  { archive, bridges, synapse }: Required<Where>
): Rooms {
  const here = readHomeserverRooms(synapse);
  // None read: the homeserver can't say which rooms are gone.
  const old = new Set(here.length ? readOldRooms(bridge, archive, here) : []);
  if (!old.size) {
    return NONE;
  }
  const names = new Map(
    withBridgeDb(
      bridge,
      (db) =>
        db
          .query<{ name: string; room: string }, []>(
            "select mxid as room, name from portal where mxid is not null and name <> ''"
          )
          .all()
          .map((p) => [p.room, p.name] as const),
      BRIDGE_ROOM_NAMES_SHAPE,
      bridges
    )
  );
  const { mine, prefix } = bridgeContextOf(bridge);
  const messages =
    withHomeserver(
      synapse,
      (hs) =>
        hs
          .query<
            { body: string; room: string; sender: string; ts: number },
            [string]
          >(
            `select e.room_id as room, e.sender, e.origin_server_ts as ts, json_extract(j.json, '$.content.body') as body
              from events e join event_json j on j.event_id = e.event_id
              where e.room_id in (select value from json_each(?)) and e.type = 'm.room.message'
                and json_extract(j.json, '$.content.body') <> ''`
          )
          .all(JSON.stringify([...names.keys()])),
      SYNAPSE_ROOM_MESSAGES_SHAPE
    ) ?? [];
  const found = new Map<string, Set<string>>();
  withReadOnlyDb(
    archiveDb(bridge, archive),
    (db) => {
      const same = db.query<{ chat: string }, [string, string, string, string]>(
        `select distinct chat from messages
          where at = ? and sender = ? and text = ? and chatName = ? and fromMe = 0 and deleted = 0`
      );
      for (const m of messages.filter((x) => !mine.has(x.sender))) {
        for (const { chat } of same.all(
          new Date(m.ts).toISOString(),
          bridgedHandleOf(m.sender, prefix),
          m.body,
          names.get(m.room) ?? ""
        )) {
          if (old.has(chat)) {
            found.set(chat, (found.get(chat) ?? new Set()).add(m.room));
          }
        }
      }
    },
    undefined
  );
  return new Map(
    [...found].flatMap(([chat, [room, other]]) =>
      room !== undefined && other === undefined ? [[chat, room] as const] : []
    )
  );
}

/** Every key the archive holds a chat under, the one it goes by now first. */
export function bridgedChatKeysOf(chat: string, rooms: Rooms): string[] {
  const now = rooms.get(chat) ?? chat;
  return [now, ...[...rooms].flatMap(([old, r]) => (r === now ? [old] : []))];
}
