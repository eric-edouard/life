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
 * name, and no second room that fits. An old room with none stays a chat of its own. Read whole again
 * once the bridge's database moves (a few ms, `end` below); a read that fails keeps the last good answer.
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

/** What a read gave; throws when its store couldn't be read, so "no answer" is never kept as "no rooms". */
function readable<T>(read: T | undefined, store: string): T {
  if (read === undefined) {
    throw new Error(`${store} can't be read now`);
  }
  return read;
}

/** The archive's rooms, each with its newest instant. A room's id starts with "!"; an export's chat has a key of its own. */
const readArchivedRooms = (bridge: string, archive: string) =>
  withReadOnlyDb<{ chat: string; last: string }[] | undefined>(
    archiveDb(bridge, archive),
    (db) =>
      db
        .query<{ chat: string; last: string }, []>(
          `select chat, max(at) as last from messages where chat >= '!' and chat < '"' group by chat`
        )
        .all(),
    undefined
  );

function readRoomsNow(
  bridge: string,
  { archive, bridges, synapse }: Required<Where>
): Rooms {
  // None read: the homeserver can't say which rooms are gone.
  const rooms = readHomeserverRooms(synapse);
  const here = new Set(
    readable(rooms.length ? rooms : undefined, "homeserver")
  );
  const gone = readable(readArchivedRooms(bridge, archive), "archive").filter(
    (r) => !here.has(r.chat)
  );
  if (!gone.length) {
    return NONE;
  }
  const old = new Set(gone.map((r) => r.chat));
  // Nothing written after the old rooms ended can be in them: a chat that goes on costs no more to read.
  const end = Math.max(...gone.map((r) => Date.parse(r.last)));
  const names = new Map(
    readable(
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
      ),
      "bridge"
    )
  );
  const { mine, prefix } = bridgeContextOf(bridge);
  const messages = readable(
    withHomeserver(
      synapse,
      (hs) =>
        hs
          .query<
            { body: string; room: string; sender: string; ts: number },
            [string, number]
          >(
            `select e.room_id as room, e.sender, e.origin_server_ts as ts, json_extract(j.json, '$.content.body') as body
              from events e join event_json j on j.event_id = e.event_id
              where e.room_id in (select value from json_each(?)) and e.type = 'm.room.message' and e.origin_server_ts <= ?
                and json_extract(j.json, '$.content.body') <> ''`
          )
          .all(JSON.stringify([...names.keys()]), end),
      SYNAPSE_ROOM_MESSAGES_SHAPE
    ),
    "homeserver"
  );
  const found = withReadOnlyDb<Map<string, Set<string>> | undefined>(
    archiveDb(bridge, archive),
    (db) => {
      const fits = new Map<string, Set<string>>();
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
            fits.set(chat, (fits.get(chat) ?? new Set()).add(m.room));
          }
        }
      }
      return fits;
    },
    undefined
  );
  return new Map(
    [...readable(found, "archive")].flatMap(([chat, [room, other]]) =>
      room !== undefined && other === undefined ? [[chat, room] as const] : []
    )
  );
}

/** Every key the archive holds a chat under, the one it goes by now first. */
export function bridgedChatKeysOf(chat: string, rooms: Rooms): string[] {
  const now = rooms.get(chat) ?? chat;
  return [now, ...[...rooms].flatMap(([old, r]) => (r === now ? [old] : []))];
}
