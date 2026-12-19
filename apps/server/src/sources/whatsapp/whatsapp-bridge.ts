import type { Database } from "bun:sqlite";

import { digitsOf } from "../../core/phone-digits";
import type { StoreShape } from "../../core/sqlite";
import {
  BRIDGES,
  ghostOf,
  localpartOf,
  withBridgeDb,
} from "../matrix/matrix-homeserver";
import { PHONE_WRITTEN } from "../shared/normalize";

// WhatsApp bridge send lookups (portal, event, id, ghost), open links.

/** WhatsApp's own link to a 1:1 chat with a phone, `https://wa.me/<digits>`; none for anything else (a `@lid` holds no phone). */
export const whatsappLinkOf = (handle: string) => {
  const digits = digitsOf(handle);
  return PHONE_WRITTEN.test(handle) && digits.length >= 7
    ? `https://wa.me/${digits}`
    : undefined;
};

const PHONE_JID = /@s\.whatsapp\.net$/;
const PERSON_JID = /^\d+@(s\.whatsapp\.net|lid)$/;
/** The id the bridge opens a 1:1 chat by: the chat's own id when it is a person's (a phone's or a `@lid`), none for a group. */
export const whatsappHandleOf = (chat: string) =>
  PERSON_JID.test(chat) ? chat : undefined;

/**
 * A chat's portal in the WhatsApp bridge: its id and room, by the chat's id, a `<phone>@s.whatsapp.net` one through the
 * bridge's own map of phones to WhatsApp's `@lid` ids. None when the bridge never saw the chat.
 */
/** The WhatsApp bridge's portals, its map of phones to `@lid`s, and its messages. */
export const WHATSAPP_PORTAL_ROOM_SHAPE: StoreShape = {
  portal: ["id", "mxid"],
};
export const WHATSAPP_PORTAL_SHAPE: StoreShape = {
  ...WHATSAPP_PORTAL_ROOM_SHAPE,
  whatsmeow_lid_map: ["lid", "pn"],
};
export const WHATSAPP_BRIDGE_MESSAGE_SHAPE: StoreShape = {
  ...WHATSAPP_PORTAL_SHAPE,
  message: ["id", "mxid", "room_id"],
};
const portalOf = (db: Database, chat: string) => {
  const portals = db
    .query<{ id: string; room: string }, [string, string]>(
      `select id, mxid as room from portal where mxid is not null
        and id = coalesce((select lid || '@lid' from whatsmeow_lid_map where pn = ?), ?) limit 2`
    )
    .all(chat.replace(PHONE_JID, ""), chat);
  return portals.length === 1 ? portals[0] : undefined;
};

/** A chat's room in the WhatsApp bridge (his send path); none when the bridge isn't on this Mac or never saw the chat. */
export const whatsappRoomOf = (chat: string, bridges = BRIDGES) =>
  withBridgeDb(
    "whatsapp",
    (db) => portalOf(db, chat)?.room,
    WHATSAPP_PORTAL_SHAPE,
    bridges
  );

/**
 * The Matrix event of a message id of Life's, `whatsapp:<chat>/<stanza>`: the bridge's one message in that chat's portal
 * whose own id ends `:<stanza>` (it is `<chat>:<sender>:<stanza>`, mautrix-whatsapp's `waid`). None for a `pk:` id (a
 * message with no stanza id), another chat's, or a stanza the bridge holds not once.
 */
export function whatsappEventOf(chat: string, id: string, bridges = BRIDGES) {
  const prefix = `whatsapp:${chat}/`;
  const stanza = id.startsWith(prefix) ? id.slice(prefix.length) : "";
  if (!stanza || stanza.startsWith("pk:")) {
    return;
  }
  return withBridgeDb(
    "whatsapp",
    (db) => {
      const portal = portalOf(db, chat);
      const rows = db
        .query<{ mxid: string }, [string, number, string]>(
          "select mxid from message where room_id = ? and substr(id, -?) = ? limit 2"
        )
        .all(portal?.id ?? "", stanza.length + 1, `:${stanza}`);
      return portal && rows.length === 1 ? rows[0]?.mxid : undefined;
    },
    WHATSAPP_BRIDGE_MESSAGE_SHAPE,
    bridges
  );
}

/** Life's id for a message the bridge sent as Matrix event `event`, as the Mac app's copy will give it; the event when the bridge doesn't say. */
export const whatsappIdOf = (
  chat: string,
  event: string,
  bridges = BRIDGES
) => {
  const id = withBridgeDb(
    "whatsapp",
    (db) =>
      db
        .query<{ id: string }, [string]>(
          "select id from message where mxid = ?"
        )
        .get(event)?.id,
    WHATSAPP_BRIDGE_MESSAGE_SHAPE,
    bridges
  );
  return id ? `whatsapp:${chat}/${id.split(":").at(-1)}` : event;
};

/** The Matrix user a sender is on the WhatsApp bridge, by its user id (`waid.MakeUserID`): a phone's digits, or `lid-<n>`; none for another. */
export function whatsappGhostOf(sender: string) {
  const id = sender.startsWith("+")
    ? sender.slice(1)
    : sender.endsWith("@lid") && `lid-${sender.slice(0, -4)}`;
  return id ? ghostOf("whatsapp", localpartOf(id)) : undefined;
}
