import { join } from "node:path";

import type { StoreShape } from "../../core/sqlite";
import { withReadOnlyDb } from "../../core/sqlite";
import type { ReadThrough } from "../../wire/chat-message";
import { archiveDb, archivedMessageId } from "../archive/archived";
import {
  SEND_STATUS,
  withBridgeDb,
  withHomeserver,
} from "../matrix/matrix-homeserver";
import { isWhatsappGroup } from "./whatsapp";
import { whatsappGhostOf } from "./whatsapp-bridge";
import type { readWhatsappPortals } from "./whatsapp-lids";
import { phoneOf, whatsappChatKeysOf } from "./whatsapp-lids";

// WhatsApp's ticks on what he sent in a 1:1 chat, from the linked bridge: a read receipt is the other person's `m.read`
// in the room; a delivery is a send status by the bridge's bot naming whom the message reached. A group shows neither,
// as its ticks wait for every member.

/** How far back in a room a delivery is looked for: an older one is behind every message a page shows as new. */
const STATUS_EVENTS = 200;

export const SYNAPSE_WHATSAPP_RECEIPTS_SHAPE: StoreShape = {
  event_json: ["event_id", "json"],
  events: ["event_id", "room_id", "stream_ordering", "type"],
};
export const WHATSAPP_MESSAGE_EVENT_SHAPE: StoreShape = {
  message: ["bridge_id", "id", "mxid", "room_id", "room_receiver"],
};

type Portal = ReturnType<typeof readWhatsappPortals>[number];
type Ticks = Pick<ReadThrough, "delivered" | "theirs">;

/** The room events the other person read, and those the bridge says reached them. */
const receiptEventsOf = (portal: Portal, keys: string[], bridges: string) =>
  withHomeserver(
    join(bridges, "synapse", "homeserver.db"),
    (hs) => {
      const ghosts = keys.flatMap(
        (key) => whatsappGhostOf(phoneOf(key) ?? key) ?? []
      );
      const hasReceipts =
        hs
          .query(
            "select 1 from sqlite_master where name = 'receipts_linearized'"
          )
          .get() !== null;
      return {
        delivered: hs
          .query<{ event: string }, [string, string, number]>(
            `select json_extract(j.json, '$.content."m.relates_to".event_id') as event
            from (select event_id, type from events where room_id = ?1 order by stream_ordering desc limit ?3) e
            join event_json j on j.event_id = e.event_id
            where e.type = ?2 and json_array_length(j.json, '$.content.delivered_to_users') > 0`
          )
          .all(portal.room, SEND_STATUS, STATUS_EVENTS)
          .map((r) => r.event),
        theirs: hasReceipts
          ? hs
              .query<{ event: string }, [string, string]>(
                `select event_id as event from receipts_linearized where room_id = ?1
                and receipt_type = 'm.read' and user_id in (select value from json_each(?2))`
              )
              .all(portal.room, JSON.stringify(ghosts))
              .map((r) => r.event)
          : [],
      };
    },
    SYNAPSE_WHATSAPP_RECEIPTS_SHAPE
  );

/** The newest archived message among room `events`: by the bridge's own record of each, never by its time. */
function newestMessageOf(
  portal: Portal,
  keys: string[],
  events: string[],
  { archive, bridges }: { archive: string; bridges: string }
): string | null {
  if (events.length === 0) {
    return null;
  }
  // The bridge's id is `<chat>:<sender>:<stanza>`; the archive files a message by its stanza.
  const stanzas =
    withBridgeDb(
      "whatsapp",
      (db) =>
        db
          .query<{ id: string }, [string, string, string, string]>(
            `select id from message where bridge_id = ?1 and room_id = ?2 and room_receiver = ?3
            and mxid in (select value from json_each(?4))`
          )
          .all(
            portal.bridge,
            portal.id,
            portal.receiver,
            JSON.stringify(events)
          )
          .flatMap((r) => r.id.split(":")[2] ?? []),
      WHATSAPP_MESSAGE_EVENT_SHAPE,
      bridges
    ) ?? [];
  return withReadOnlyDb(
    archiveDb("whatsapp", archive),
    (db) => {
      const row = db
        .query<{ chat: string; id: string }, [string, string]>(
          `select chat, id from messages where chat in (select value from json_each(?1))
          and id in (select value from json_each(?2)) order by at desc, id desc limit 1`
        )
        .get(JSON.stringify(keys), JSON.stringify(stanzas));
      return row && archivedMessageId("whatsapp", row.chat, row.id);
    },
    null
  );
}

/** The newest message of a 1:1 chat the other person read, and the newest that reached them; neither for a group. */
export function readWhatsappTicks(
  portal: Portal,
  stores: { archive: string; bridges: string }
): Ticks {
  const keys = whatsappChatKeysOf(portal.chat, stores.bridges);
  const events = isWhatsappGroup(portal.chat)
    ? undefined
    : receiptEventsOf(portal, keys, stores.bridges);
  return {
    delivered: newestMessageOf(portal, keys, events?.delivered ?? [], stores),
    theirs: newestMessageOf(portal, keys, events?.theirs ?? [], stores),
  };
}
