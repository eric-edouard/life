import { join } from "node:path";

import { keptOver } from "../../core/file-read-cache";
import { digitsOf } from "../../core/phone-digits";
import { HOME } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { readOnlyNativeKept, readStoreStamp } from "../../core/sqlite";
import {
  BRIDGES,
  bridgeDbFile,
  withBridgeDb,
} from "../matrix/matrix-homeserver";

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
  whatsapp = WHATSAPP
) {
  const phone = phoneOf(chat);
  if (!phone) {
    return [chat];
  }
  const lids = [...readWhatsappLidPhones(bridges, whatsapp)].flatMap(
    ([lid, p]) => (p === phone ? [lid] : [])
  );
  return [...new Set([chat, ...lids])];
}

const keptLidPhones = keptOver(
  (bridges: string, whatsapp: string) =>
    `${readStoreStamp(addressBookOf(whatsapp))}/${readStoreStamp(bridgeDbFile("whatsapp", bridges))}`,
  (bridges: string, whatsapp: string) =>
    new Map([
      ...readAddressBookLidPhones(whatsapp),
      ...readBridgeLidPhones(bridges),
    ])
);

/**
 * The phone each `@lid` is, from WhatsApp's address book and the bridge (the bridge's word wins): the one map every
 * reader, the copy and `who.ts` take, so a `@lid` is one phone's everywhere (whatsapp-lid-one-phone). Kept until either
 * store moves (`readStoreStamp`); shared, never mutated.
 */
export const readWhatsappLidPhones = (bridges = BRIDGES, whatsapp = WHATSAPP) =>
  keptLidPhones(bridges, whatsapp);

/** The chat a key is read under, the reverse of `whatsappChatKeysOf` over the same `lids`: a `@lid`'s phone JID when its phone is known, else itself. */
export const whatsappChatKeyOf = (key: string, lids: Map<string, string>) => {
  const phone = key.endsWith("@lid") ? lids.get(key) : undefined;
  return phone ? whatsappJidOf(phone) : key;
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
