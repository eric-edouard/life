import type { Database } from "bun:sqlite";
import { join } from "node:path";

import { readJson, isThere, writeJson } from "../../core/files";
import { digitsOf } from "../../core/phone-digits";
import type { StoreShape } from "../../core/sqlite";
import type { ArrivalRule } from "../archive/archived";
import {
  ARCHIVE,
  archiveCheckpointPath,
  incomingArchived,
} from "../archive/archived";
import {
  BRIDGES,
  ghostOf,
  localpartOf,
  OWNER,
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

const PERSON_JID = /^\d+@(s\.whatsapp\.net|lid)$/;
/** The id the bridge opens a 1:1 chat by: the chat's own id when it is a person's (a phone's or a `@lid`), none for a group. */
export const whatsappHandleOf = (chat: string) =>
  PERSON_JID.test(chat) ? chat : undefined;

export const WHATSAPP_PORTAL_ROOM_SHAPE: StoreShape = {
  portal: ["id", "mxid"],
};
export const WHATSAPP_PORTAL_SHAPE: StoreShape = {
  portal: ["id", "mxid", "receiver"],
  user_login: ["id", "user_mxid"],
  user_portal: ["login_id", "user_mxid", "portal_id", "portal_receiver"],
  whatsmeow_lid_map: ["lid", "pn"],
};
export const WHATSAPP_BRIDGE_MESSAGE_SHAPE: StoreShape = {
  ...WHATSAPP_PORTAL_SHAPE,
  message: ["id", "mxid", "room_id", "room_receiver"],
};

export const WHATSAPP_PORTALS = `from portal p join user_portal u on u.portal_id=p.id and u.portal_receiver=p.receiver
 where u.login_id=? and u.user_mxid=? and (p.receiver=u.login_id or (p.receiver='' and p.id like '%@g.us'))
 and p.mxid <> ''`;

export function whatsappAliases(db: Database, chat: string) {
  if (!PERSON_JID.test(chat)) return [chat];
  const phone = chat.endsWith("@s.whatsapp.net");
  const rows = db
    .query<{ alias: string }, [string]>(
      phone
        ? "select lid || '@lid' as alias from whatsmeow_lid_map where pn=? limit 2"
        : "select pn || '@s.whatsapp.net' as alias from whatsmeow_lid_map where lid=? limit 2"
    )
    .all(chat.slice(0, chat.indexOf("@")));
  if (rows.length > 1) return [];
  return rows[0] ? [chat, rows[0].alias] : [chat];
}

export function whatsappLogin(db: Database) {
  const rows = db
    .query<{ id: string; user_mxid: string }, []>(
      "select id,user_mxid from user_login limit 2"
    )
    .all();
  const user = rows[0];
  return rows.length === 1 && user?.user_mxid === OWNER && /^\d+$/.test(user.id)
    ? user.id
    : undefined;
}

export const whatsappIssuePath = (dir: string) =>
  archiveCheckpointPath("whatsapp-bridge-issue", dir);

/** Whether the bridge writes the WhatsApp archive: its checkpoint exists, so nothing else live may. */
export const isWhatsappBridgeWriting = (dir = ARCHIVE) =>
  isThere(archiveCheckpointPath("whatsapp-bridge", dir));

export const readWhatsappCaptureIssue = (dir = ARCHIVE) =>
  readJson<{ reason: string }>(whatsappIssuePath(dir))?.reason;

/** The one-time re-read of what an earlier copier left out: its range of events, and of the rows it added (`from`, `to`], `to` once done. */
interface DetailsRefill {
  after: number;
  from: number;
  through: number;
  to?: number;
}
export function whatsappDetailsRefill(archive: string) {
  const path = archiveCheckpointPath("whatsapp-bridge-details", archive);
  return {
    read: () => readJson<DetailsRefill>(path),
    write: (refill: DetailsRefill) => writeJson(path, refill),
  };
}

/** Once the bridge writes the archive, an arrival is a row past its baseline, written since the cutover (or the link), no system row and none the re-read restored: that is history. */
const readWhatsappArrivalRule = (archive: string): ArrivalRule | undefined => {
  const path = archiveCheckpointPath("whatsapp-bridge", archive);
  if (!isThere(path)) {
    return undefined;
  }
  const checkpoint = readJson<{
    baseline: number;
    cutover?: number;
    linkedAt: number;
  }>(path);
  const refill = whatsappDetailsRefill(archive).read();
  return {
    sql: "and m.rowid > ? and m.at >= ? and m.type not in (6,14,59) and not (m.rowid > ? and m.rowid <= ?)",
    values: [
      checkpoint?.baseline ?? 0,
      new Date(
        checkpoint?.cutover ?? checkpoint?.linkedAt ?? Number.NaN
      ).toISOString(),
      refill?.from ?? 0,
      refill ? (refill.to ?? Number.MAX_SAFE_INTEGER) : 0,
    ],
  };
};

/** WhatsApp's `incoming`: the archive's first-written messages, under its own arrival rule. */
export const incomingWhatsapp = (
  from?: number,
  archive?: string,
  limit?: number
) =>
  incomingArchived(
    "whatsapp",
    "id",
    from,
    archive,
    limit,
    readWhatsappArrivalRule
  );

export function matchesWhatsappArchive(login: string, bridges: string) {
  const dir = join(bridges, "..", "archive");
  const path = archiveCheckpointPath("whatsapp-bridge", dir);
  return (
    !isThere(whatsappIssuePath(dir)) &&
    (!isThere(path) || readJson<{ login: string }>(path)?.login === login)
  );
}

const destinationOf = (db: Database, chat: string, bridges: string) => {
  const login = whatsappLogin(db);
  if (
    login === undefined ||
    !(PERSON_JID.test(chat) || /^\d+(?:-\d+)?@g\.us$/.test(chat))
  )
    return undefined;
  if (!matchesWhatsappArchive(login, bridges)) return undefined;
  const aliases = whatsappAliases(db, chat);
  if (!aliases.length) return undefined;
  const portals = db
    .query<
      { id: string; room: string; receiver: string },
      [string, string, string, string]
    >(
      `select p.id,p.mxid as room,p.receiver ${WHATSAPP_PORTALS} and p.id in (?,?) limit 2`
    )
    .all(login, OWNER, chat, aliases[1] ?? chat);
  if (!portals.length && PERSON_JID.test(chat)) return { handle: chat };
  return portals.length === 1 && portals[0]
    ? { ...portals[0], login }
    : undefined;
};

function portalOf(db: Database, chat: string, bridges: string) {
  const destination = destinationOf(db, chat, bridges);
  return destination && "room" in destination ? destination : undefined;
}

/** Only an unseen direct chat may be provisioned. Ambiguous portals and account changes must never fall through. */
export const whatsappNewChatHandleOf = (chat: string, bridges = BRIDGES) =>
  withBridgeDb(
    "whatsapp",
    (db) => destinationOf(db, chat, bridges)?.handle,
    WHATSAPP_PORTAL_SHAPE,
    bridges
  );

export function whatsappStanza(db: Database, chat: string, id: string) {
  const [peer, sender, stanza, ...rest] = id.split(":");
  return peer !== undefined &&
    sender !== undefined &&
    PERSON_JID.test(sender) &&
    stanza !== undefined &&
    stanza.length > 0 &&
    !rest.length &&
    !/[\s/]/.test(stanza) &&
    whatsappAliases(db, chat).includes(peer)
    ? stanza
    : undefined;
}

function sendStanza(db: Database, chat: string, id: string, login: string) {
  const sender = id.split(":")[1];
  if (
    sender === undefined ||
    (PERSON_JID.test(chat) &&
      !whatsappAliases(db, chat).includes(sender) &&
      !whatsappAliases(db, `${login}@s.whatsapp.net`).includes(sender))
  )
    return undefined;
  return whatsappStanza(db, chat, id);
}

/** A chat's room in the WhatsApp bridge (his send path); none when the bridge isn't on this Mac or never saw the chat. */
export const whatsappRoomOf = (chat: string, bridges = BRIDGES) =>
  withBridgeDb(
    "whatsapp",
    (db) => portalOf(db, chat, bridges)?.room,
    WHATSAPP_PORTAL_SHAPE,
    bridges
  );

/**
 * The Matrix event of a message id of Life's, `whatsapp:<chat>/<stanza>`: the bridge's one message in that chat's portal
 * whose own id ends `:<stanza>` (it is `<chat>:<sender>:<stanza>`, mautrix-whatsapp's `waid`). None for a `pk:` id (a
 * message with no stanza id), another chat's, or a stanza the bridge holds not once. The id may name the chat by its phone
 * or its `@lid`: one chat's messages hold both, since WhatsApp moves chats to `@lid`.
 */
export function whatsappEventOf(chat: string, id: string, bridges = BRIDGES) {
  const [, named, stanza] = /^whatsapp:([^/]+)\/([^:]+)$/.exec(id) ?? [];
  if (named === undefined || stanza === undefined) {
    return undefined;
  }
  return withBridgeDb(
    "whatsapp",
    (db) => {
      const portal = portalOf(db, chat, bridges);
      if (!portal || !whatsappAliases(db, chat).includes(named))
        return undefined;
      const rows = db
        .query<{ mxid: string; id: string }, [string, string, number, string]>(
          "select mxid,id from message where room_id = ? and room_receiver=? and mxid like '$%' and substr(id, -?) = ? and id not like 'fake:%' limit 2"
        )
        .all(portal.id, portal.receiver, stanza.length + 1, `:${stanza}`);
      const row = rows[0];
      return rows.length === 1 &&
        row &&
        sendStanza(db, chat, row.id, portal.login) === stanza
        ? row.mxid
        : undefined;
    },
    WHATSAPP_BRIDGE_MESSAGE_SHAPE,
    bridges
  );
}

/**
 * Life's id for a message the bridge sent as Matrix event `event`, by its scoped stanza; the event when the bridge doesn't
 * say. It names the chat as the bridge does, never as the draft did: the archive files the message under that id
 * (`copyWhatsappBridge`), and a page finds the card that sent it by it (`sentByCard`).
 */
export const whatsappIdOf = (chat: string, event: string, bridges = BRIDGES) =>
  withBridgeDb(
    "whatsapp",
    (db) => {
      const portal = portalOf(db, chat, bridges);
      if (!portal || !event.startsWith("$")) return undefined;
      const rows = db
        .query<{ id: string }, [string, string, string]>(
          "select id from message where mxid=? and room_id=? and room_receiver=? limit 2"
        )
        .all(event, portal.id, portal.receiver);
      const stanza =
        rows.length === 1 &&
        rows[0] &&
        sendStanza(db, chat, rows[0].id, portal.login);
      return stanza ? `whatsapp:${portal.id}/${stanza}` : undefined;
    },
    WHATSAPP_BRIDGE_MESSAGE_SHAPE,
    bridges
  ) ?? event;

/** The Matrix user a sender is on the WhatsApp bridge, by its user id (`waid.MakeUserID`): a phone's digits, or `lid-<n>`; none for another. */
export function whatsappGhostOf(sender: string) {
  const id = sender.startsWith("+")
    ? sender.slice(1)
    : sender.endsWith("@lid") && `lid-${sender.slice(0, -4)}`;
  return id ? ghostOf("whatsapp", localpartOf(id)) : undefined;
}
