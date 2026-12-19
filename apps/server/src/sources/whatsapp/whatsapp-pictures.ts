import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import { BRIDGES, ghostPicturesOf } from "../matrix/matrix-homeserver";
import { isBridgeAdded } from "../matrix/matrix-login";
import type { Picture } from "../shared/contract";
import {
  readWhatsappLidPhones,
  senderOf,
  WHATSAPP,
  whatsappJidOf,
} from "./whatsapp-lids";

// WhatsApp profile and group pictures: people's as the bridge keeps them, each group's as the Mac app keeps it.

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
export const WHATSAPP_CHAT_PICTURE_SHAPE: StoreShape = {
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
