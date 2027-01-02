import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import {
  BRIDGES,
  mediaOf,
  SERVER,
  withBridgeDb,
} from "../matrix/matrix-homeserver";
import type { Picture } from "../shared/contract";
import {
  readWhatsappLidPhones,
  readWhatsappPortals,
  senderOf,
  WHATSAPP_READER_SHAPE,
  whatsappGhostJidOf,
} from "./whatsapp-lids";

/** Only avatars from linked portals and their peers or message authors. */
export function readWhatsappPictures(bridges = BRIDGES): Picture[] {
  const portals = readWhatsappPortals(bridges);
  if (!portals.length) return [];
  const sender = senderOf(readWhatsappLidPhones(bridges));
  const pictures: Picture[] = [];
  const add = (url: string, target: Omit<Picture, "bytes">) => {
    if (!url.startsWith(`mxc://${SERVER}/`)) return;
    const file = mediaOf(url, join(bridges, "synapse", "homeserver.db"));
    if (file !== undefined && existsSync(file))
      pictures.push({ ...target, bytes: readFileSync(file) });
  };
  for (const p of portals) {
    if (p.chat.endsWith("@g.us")) add(p.avatar, { chat: p.chat, handles: [] });
    else if (p.avatar) add(p.avatar, { handles: [sender(p.chat)] });
  }
  const ghosts =
    withBridgeDb(
      "whatsapp",
      (db) =>
        db
          .query<{ id: string; avatar: string }, [string]>(
            `with rooms as materialized (select json_extract(value,'$.id') id,json_extract(value,'$.receiver') receiver,
      json_extract(value,'$.bridge') bridge,json_extract(value,'$.peer') peer from json_each(?)),
    people as (select bridge,peer id from rooms union
      select r.bridge,m.sender_id from rooms r join message m on m.bridge_id=r.bridge and m.room_id=r.id and m.room_receiver=r.receiver)
    select g.id,g.avatar_mxc avatar from people p join ghost g on g.bridge_id=p.bridge and g.id=p.id where g.avatar_mxc<>''`
          )
          .all(JSON.stringify(portals)),
      {
        ...WHATSAPP_READER_SHAPE,
        ghost: ["bridge_id", "id", "avatar_mxc"],
        message: ["bridge_id", "room_id", "room_receiver", "sender_id"],
      },
      bridges
    ) ?? [];
  for (const g of ghosts) {
    const jid = whatsappGhostJidOf(g.id);
    if (jid !== undefined) add(g.avatar, { handles: [sender(jid)] });
  }
  return pictures;
}
