import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { openNativeStore, type StoreShape } from "../core/sqlite";
import type { Picture } from "./contract";
import {
  BRIDGES,
  ghostOf,
  ghostPicturesOf,
  localpartOf,
  withBridgeDb,
} from "./matrix-homeserver";
import { isBridgeAdded } from "./matrix-login";
import { PHONE_WRITTEN } from "./normalize";
import {
  readWhatsappLidPhones,
  senderOf,
  WHATSAPP,
  whatsappJidOf,
} from "./whatsapp-lids";

// WhatsApp bridge send lookups (portal, event, id, ghost), open links, and profile/group pictures.

/** WhatsApp's own link to a 1:1 chat with a phone, `https://wa.me/<digits>`; none for anything else (a `@lid` holds no phone). */
export const whatsappLinkOf = (handle: string) => {
  const digits = handle.replace(/\D/g, "");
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
  withBridgeDb("whatsapp", (db) => portalOf(db, chat)?.room, bridges);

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

/**
 * The pictures WhatsApp shows: people's as the bridge keeps them, each by Life's sender (a ghost's id, a phone's digits
 * or `lid-<n>`, `whatsappGhostOf`, read back as its WhatsApp id), none while the bridge isn't added; and each group's
 * own (`readWhatsappChatPictures`).
 */
export function readWhatsappPictures(
  whatsapp = WHATSAPP,
  bridges = BRIDGES
): Picture[] {
  const groups = readWhatsappChatPictures(whatsapp);
  if (!isBridgeAdded("whatsapp")) {
    return groups;
  }
  const sender = senderOf(readWhatsappLidPhones(bridges, whatsapp));
  return [
    ...ghostPicturesOf("whatsapp", (id) => [
      sender(id.startsWith("lid-") ? `${id.slice(4)}@lid` : whatsappJidOf(id)),
    ]),
    ...groups,
  ];
}

/**
 * Each group's own picture (a chat picture) as the Mac app keeps it: `ZWAPROFILEPICTUREITEM`'s file for an `@g.us`
 * id (a path under the app's container), by that id, the group's chat key. None without the app's store.
 */
const WHATSAPP_CHAT_PICTURE_SHAPE: StoreShape = {
  ZWAPROFILEPICTUREITEM: ["Z_PK", "ZJID", "ZPATH"],
};

export function readWhatsappChatPictures(whatsapp = WHATSAPP): Picture[] {
  const file = join(whatsapp, "ChatStorage.sqlite");
  if (!existsSync(file)) {
    return [];
  }
  const db = openNativeStore(
    file,
    "whatsapp-pictures",
    WHATSAPP_CHAT_PICTURE_SHAPE
  );
  try {
    return db
      .query<{ chat: string; path: string }, []>(
        "select ZJID as chat, ZPATH as path from ZWAPROFILEPICTUREITEM where ZJID like '%@g.us' and ZPATH is not null order by Z_PK"
      )
      .all()
      .flatMap((r) => {
        const picture = join(whatsapp, r.path);
        return existsSync(picture)
          ? [{ bytes: readFileSync(picture), chat: r.chat, handles: [] }]
          : [];
      });
  } finally {
    db.close();
  }
}
