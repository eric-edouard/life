import { join } from "node:path";

import { keptOver } from "../../core/file-read-cache";
import { digitsOf } from "../../core/phone-digits";
import { HOME } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { readOnlyNativeKept, readStoreStamp } from "../../core/sqlite";
import {
  BRIDGES,
  OWNER,
  bridgeStampOf,
  withBridgeDb,
} from "../matrix/matrix-homeserver";
import { matchesWhatsappArchive } from "./whatsapp-bridge";

// The Mac app's own store, opened read-only by its copy into the archive.
export const WHATSAPP = join(
  HOME,
  "Library/Group Containers/group.net.whatsapp.WhatsApp.shared"
);

export const WHATSAPP_CONTACTS_SHAPE: StoreShape = {
  ZWAADDRESSBOOKCONTACT: ["ZLID", "ZPHONENUMBER"],
};
export const WHATSAPP_LID_MAP_SHAPE: StoreShape = {
  whatsmeow_lid_map: ["lid", "pn"],
};

/** The phone behind each `<lid>@lid` WhatsApp's address book knows (`ContactsV2.sqlite`), as `+<digits>`: none without it. */
const addressBookOf = (dir: string) => join(dir, "ContactsV2.sqlite");
function readAddressBookLidPhones(dir: string) {
  const db = readOnlyNativeKept(
    addressBookOf(dir),
    "whatsapp-contacts",
    WHATSAPP_CONTACTS_SHAPE
  );
  return new Map(
    db
      ?.query<{ lid: string; phone: string }, []>(
        "select ZLID as lid, ZPHONENUMBER as phone from ZWAADDRESSBOOKCONTACT where ZLID <> '' and ZPHONENUMBER <> ''"
      )
      .all()
      .map((r) => [r.lid, `+${digitsOf(r.phone)}`] as const)
  );
}

/** The phone behind each WhatsApp `<n>@lid` its bridge knows (`whatsmeow_lid_map`), as `+<digits>`: none while the bridge isn't on this Mac. */
const readBridgeLidPhones = (bridges: string) =>
  withBridgeDb(
    "whatsapp",
    (db) =>
      new Map(
        db
          .query<{ lid: string; pn: string }, []>(
            "select lid, pn from whatsmeow_lid_map"
          )
          .all()
          .map((r) => [`${r.lid}@lid`, `+${r.pn}`] as const)
      ),
    WHATSAPP_LID_MAP_SHAPE,
    bridges
  ) ?? new Map<string, string>();

/**
 * Every key the archive may read a chat under: a 1:1 chat by its phone (`<digits>@s.whatsapp.net`, how a new chat is
 * opened) is also each `@lid` the bridge or the address book maps to that phone, since WhatsApp files a new chat under
 * its `@lid` (#2514). Any other chat is its own key.
 */
export function whatsappChatKeysOf(
  chat: string,
  bridges = BRIDGES,
  whatsapp?: string
) {
  const phone = phoneOf(chat);
  if (phone === undefined || phone === "") {
    return [chat];
  }
  const lids = [...readWhatsappLidPhones(bridges, whatsapp)].flatMap(
    ([lid, p]) => (p === phone ? [lid] : [])
  );
  return [...new Set([chat, ...lids])];
}

const keptLidPhones = keptOver(
  (bridges: string, whatsapp?: string) =>
    `${whatsapp === undefined ? "" : readStoreStamp(addressBookOf(whatsapp))}/${bridgeStampOf("whatsapp", bridges)}`,
  (bridges: string, whatsapp?: string) =>
    new Map([
      ...(whatsapp !== undefined ? readAddressBookLidPhones(whatsapp) : []),
      ...readBridgeLidPhones(bridges),
    ])
);

/**
 * The phone each `@lid` is, from WhatsApp's address book and the bridge (the bridge's word wins): the one map every
 * reader, the copy and `who.ts` take, so a `@lid` is one phone's everywhere (whatsapp-lid-one-phone). Kept until either
 * store moves (`bridgeStampOf`); shared, never mutated.
 */
export const readWhatsappLidPhones = (bridges = BRIDGES, whatsapp?: string) =>
  keptLidPhones(bridges, whatsapp);

/** The chat a key is read under, the reverse of `whatsappChatKeysOf` over the same `lids`: a `@lid`'s phone JID when its phone is known, else itself. */
export const whatsappChatKeyOf = (key: string, lids: Map<string, string>) => {
  const phone = key.endsWith("@lid") ? lids.get(key) : undefined;
  return phone !== undefined && phone !== "" ? whatsappJidOf(phone) : key;
};

/** A phone's WhatsApp id: `<digits>@s.whatsapp.net`. */
export const whatsappJidOf = (phone: string) =>
  `${digitsOf(phone)}@s.whatsapp.net`;

/**
 * The phone a `<number>@s.whatsapp.net` id holds (a 1:1 chat's key too); none in a group's id or a `@lid`.
 * ponytail: a `@lid` 1:1 chat has no handle in its key (nor has a bridge's), so its older facts keep their author.
 */
export const phoneOf = (jid: string) =>
  jid.endsWith("@s.whatsapp.net") ? `+${jid.split("@")[0]}` : undefined;

/** A sender as Life reads it from a WhatsApp id (`phones` from `readWhatsappLidPhones`): its phone when known, else the id. */
export const senderOf = (phones: Map<string, string>) => (jid: string) =>
  phones.get(jid) ?? phoneOf(jid) ?? jid;

export const WHATSAPP_READER_SHAPE: StoreShape = {
  ...WHATSAPP_LID_MAP_SHAPE,
  user_login: ["bridge_id", "user_mxid", "id"],
  user_portal: [
    "bridge_id",
    "user_mxid",
    "login_id",
    "portal_id",
    "portal_receiver",
  ],
  portal: [
    "bridge_id",
    "id",
    "receiver",
    "mxid",
    "avatar_mxc",
    "other_user_id",
  ],
};

interface Portal {
  bridge: string;
  login: string;
  id: string;
  receiver: string;
  room: string;
  avatar: string;
  peer: string | null;
}

/** Only an owner's single login and unambiguous rooms can decorate the archive. */
const keptWhatsappPortals = keptOver(
  (bridges: string) => bridgeStampOf("whatsapp", bridges),
  (bridges: string) => {
    const phones = readWhatsappLidPhones(bridges);
    const rows =
      withBridgeDb(
        "whatsapp",
        (db) =>
          db
            .query<Portal, [string]>(
              `select p.bridge_id bridge, l.id login, p.id, p.receiver, p.mxid room, p.avatar_mxc avatar, p.other_user_id peer
     from user_login l join user_portal u on u.bridge_id=l.bridge_id and u.login_id=l.id and u.user_mxid=l.user_mxid
     join portal p on p.bridge_id=u.bridge_id and p.id=u.portal_id and p.receiver=u.portal_receiver
     where l.user_mxid=? and (select count(*) from user_login)=1 and p.mxid <> ''
       and (p.receiver=l.id or (p.receiver='' and p.id like '%@g.us'))`
            )
            .all(OWNER),
        WHATSAPP_READER_SHAPE,
        bridges
      ) ?? [];
    // Whatsmeow keys settings by device JID and stores mute times in seconds.
    const login = rows[0]?.login;
    if (login === undefined) return [];
    const settings = withBridgeDb(
      "whatsapp",
      (db) => {
        if (
          db
            .query(
              "select 1 from sqlite_master where name='whatsmeow_chat_settings'"
            )
            .get() === null
        )
          return undefined;
        return Map.groupBy(
          db
            .query<
              {
                chat: string;
                muted: number;
                pinned: number;
                archived: number;
              },
              [string]
            >(
              `select chat_jid chat, muted_until muted, pinned, archived from whatsmeow_chat_settings
         where our_jid = ?1 || '@s.whatsapp.net' or our_jid glob ?1 || ':[0-9]*@s.whatsapp.net'`
            )
            .all(login),
          (r) => whatsappChatKeyOf(r.chat, phones)
        );
      },
      WHATSAPP_READER_SHAPE,
      bridges
    );
    const portals = rows
      .filter(
        (p) =>
          /^\d+$/.test(p.login) &&
          /^(?:\d+@(s\.whatsapp\.net|lid)|\d+(-\d+)?@g\.us)$/.test(p.id)
      )
      .map((p) => {
        const chat = whatsappChatKeyOf(p.id, phones);
        const matches = settings?.get(chat);
        const local = matches?.length === 1 ? matches[0] : undefined;
        return {
          ...p,
          chat,
          archived: local ? Boolean(local.archived) : null,
          pinned: local?.pinned === 1 ? 0 : null,
          muted: local ? local.muted * 1000 : null,
        };
      });
    const rooms = Map.groupBy(portals, (p) => p.room);
    const chats = Map.groupBy(portals, (p) => p.chat);
    return portals.filter(
      (p) => rooms.get(p.room)?.length === 1 && chats.get(p.chat)?.length === 1
    );
  }
);

// A proof can change without another bridge write. Never cache authorization with the room list.
export function readWhatsappPortals(bridges: string) {
  const portals = keptWhatsappPortals(bridges);
  const first = portals[0];
  return first && matchesWhatsappArchive(first.login, bridges) ? portals : [];
}

export const whatsappGhostJidOf = (id: string) =>
  /^lid-\d+$/.test(id)
    ? `${id.slice(4)}@lid`
    : /^\d+$/.test(id)
      ? whatsappJidOf(id)
      : undefined;
