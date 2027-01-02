import type { Database } from "bun:sqlite";
import { existsSync, lstatSync, readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { SECOND } from "../../core/clock";
import { cloneFileAtomically, isThere, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { pathInside } from "../../core/path-inside";
import type { WhatsappArchive } from "../archive/archive-store";
import type { MatrixEvent } from "../bridges/bridged-details";
import { mediaOf, OWNER, SERVER } from "../matrix/matrix-homeserver";
import {
  WHATSAPP_BRIDGE_MESSAGE_SHAPE,
  whatsappAliases,
  whatsappLogin,
  whatsappStanza,
} from "./whatsapp-bridge";

export const WHATSAPP_CAPTURE_SHAPE = {
  ...WHATSAPP_BRIDGE_MESSAGE_SHAPE,
  user_login: ["id", "user_mxid", "metadata"],
  message: ["id", "mxid", "room_id", "room_receiver", "sender_id", "timestamp"],
  portal: ["id", "mxid", "receiver", "name"],
};
export const EVENTS = `select e.stream_ordering as stream,e.event_id as id,e.room_id as room,e.type,e.sender,e.origin_server_ts as ts,j.json
 from events e join event_json j on j.event_id=e.event_id where e.outlier=0 and e.rejection_reason is null
 and e.type in ('m.room.message','m.room.redaction','m.sticker')`;
export const SLICE = 500;
export const EMPTY = { chatRows: 0, messages: 0 };
export const PERSON = /^\d+@(lid|s\.whatsapp\.net)$/;
export const GROUP = /^\d+(?:-\d+)?@g\.us$/;
const EXTENSIONS = new Map(
  Object.entries({
    "audio/ogg": "ogg",
    "audio/mpeg": "mp3",
    "audio/mp4": "m4a",
    "image/jpeg": "jpg",
    "image/png": "png",
    "image/webp": "webp",
    "image/gif": "gif",
    "video/mp4": "mp4",
    "video/lottie+json": "lottie",
    "application/pdf": "pdf",
    "text/plain": "txt",
  })
);
const optionalText = z.string().optional().catch(undefined);
const linkPreview = z.object({
  matched_url: optionalText,
  "og:description": optionalText,
  "og:image": optionalText,
  "og:image:type": optionalText,
  "og:title": optionalText,
  "og:url": optionalText,
});
const messageContent = z.object({
  body: z.string().optional(),
  filename: z.string().optional(),
  info: z
    .object({
      mimetype: z.string().optional(),
      size: z.number().nonnegative().optional().catch(undefined),
      "fi.mau.gif": z.boolean().optional().catch(undefined),
      "fi.mau.loop": z.boolean().optional().catch(undefined),
    })
    .optional(),
  msgtype: z.string().optional(),
  url: z.string().optional(),
  "com.beeper.action_message": z.unknown().optional(),
  "com.beeper.linkpreviews": z.array(linkPreview).optional().catch(undefined),
  "fi.mau.whatsapp.undecryptable": z.unknown().optional(),
});
export type Content = z.infer<typeof messageContent>;
const matrixEvent = z.object({
  redacts: z.string().optional(),
  content: messageContent.extend({
    redacts: z.string().optional(),
    "m.relates_to": z
      .object({
        event_id: z.string().optional(),
        rel_type: z.string().optional(),
        "m.in_reply_to": z
          .object({ event_id: z.string().optional() })
          .optional()
          .catch(undefined),
      })
      .optional(),
    "m.new_content": messageContent.optional(),
  }),
});
export interface Portal {
  id: string;
  receiver: string;
  name: string | null;
}
export interface Mapping {
  id: string;
  sender: string;
  ms: number;
}
const targetSchema = z.object({
  at: z.number(),
  chat: z.string(),
  id: z.string(),
});
type Target = z.infer<typeof targetSchema>;
const targets = z.record(z.string(), targetSchema);
export const whatsappCheckpoint = z.object({
  login: z.string().regex(/^\d+$/),
  linkedAt: z.number().positive(),
  baseline: z.number().int().nonnegative(),
  cutover: z.number().positive().optional(),
  homeserverId: z.string().optional(),
  after: z.number().int(),
  pending: z.array(z.tuple([z.number().int(), z.number()])),
  skipped: z.number().int().nonnegative(),
});
export type Checkpoint = z.infer<typeof whatsappCheckpoint>;
export const preparedSlice = z.object({
  state: whatsappCheckpoint,
  row: z.number().int(),
  chat: z.string(),
  id: z.string(),
  seenAt: z.string(),
});
export interface CaptureIssue {
  reason: string;
  candidate?: Checkpoint;
}

export function jidOf(sender: string) {
  if (/^\d+$/.test(sender)) return `${sender}@s.whatsapp.net`;
  if (/^lid-\d+$/.test(sender)) return `${sender.slice(4)}@lid`;
  return undefined;
}
export function mappedId(
  db: Database,
  portal: Portal,
  m: Mapping,
  authors: string[]
) {
  const id = whatsappStanza(db, portal.id, m.id);
  const jid = jidOf(m.sender);
  return id !== undefined &&
    jid !== undefined &&
    authors.includes(jid) &&
    authors.includes(m.id.split(":")[1] ?? "")
    ? id
    : undefined;
}
export function heldWhatsappVersion(
  a: WhatsappArchive,
  keys: string[],
  id: string
) {
  for (const chat of keys) {
    const row = a.bridgeVersion(chat, id);
    if (row) return { chat, ...row };
  }
  return undefined;
}
/** Only sent direct messages with a verified portal, author and real stanza can establish archive ownership. */
export function* outgoingWhatsappMessages(
  db: Database,
  login: string,
  through = Number.MAX_SAFE_INTEGER
) {
  if (whatsappLogin(db) !== login) return;
  const owner = whatsappAliases(db, `${login}@s.whatsapp.net`);
  const rows = db
    .query<
      Mapping & Portal & { waid: string },
      [string, string, string, string, number]
    >(
      `select p.id,p.receiver,p.name,m.id as waid,m.sender_id as sender,m.timestamp/1000000 as ms
 from message m join portal p on p.id=m.room_id and p.receiver=m.room_receiver
 join user_portal u on u.portal_id=p.id and u.portal_receiver=p.receiver
 where u.login_id=? and u.user_mxid=? and p.receiver=u.login_id and p.mxid<>'' and m.mxid like '$%' and m.sender_id in (?,?)
 and m.timestamp/1000000 <= ? order by m.rowid desc limit 200`
    )
    .iterate(
      login,
      OWNER,
      login,
      owner[1] !== undefined ? `lid-${owner[1].split("@")[0]}` : login,
      through
    );
  for (const row of rows) {
    if (!PERSON.test(row.id) || owner.includes(row.id)) continue;
    const id = mappedId(db, row, { ...row, id: row.waid }, owner);
    if (id === undefined) continue;
    yield { chat: row.id, id, ms: row.ms };
  }
}

export function proven(
  db: Database,
  a: WhatsappArchive,
  login: string,
  last: string
) {
  for (const row of outgoingWhatsappMessages(
    db,
    login,
    Date.parse(last) + SECOND
  )) {
    const match = heldWhatsappVersion(a, whatsappAliases(db, row.chat), row.id);
    if (match?.fromMe === 1 && Math.abs(Date.parse(match.at) - row.ms) < SECOND)
      return true;
  }
  return false;
}
export function parse(e: MatrixEvent) {
  try {
    return matrixEvent.parse(JSON.parse(e.json));
  } catch {
    /* A broken event cannot hold the cursor. */
  }
  return undefined;
}
export const isCall = (c: Content) =>
  z
    .object({ type: z.literal("call") })
    .safeParse(c["com.beeper.action_message"]).success;

/** Whether an earlier copier kept nothing of this original, nor of its edits and deletion. */
export const wasDropped = (e: MatrixEvent, c: Content) =>
  e.type === "m.sticker" ||
  c["com.beeper.action_message"] !== undefined ||
  !["m.text", "m.emote", "m.image", "m.video", "m.audio", "m.file"].includes(
    c.msgtype ?? ""
  );

const CALL_ID = /^fake:(?<who>[^:]+:[^:]+):call-(?<call>[^:]+)$/;
/** A call's bridge id, `fake:<chat>:<caller>:call-<call id>`, as a message's: its call id is the one WhatsApp's own copy gives. */
export function callMappingOf(m: Mapping): Mapping {
  const g = CALL_ID.exec(m.id)?.groups;
  return { ...m, id: g ? `${g.who}:${g.call}` : "" };
}

/** WhatsApp's own type of a file the bridge could not fetch, by the word its notice names it with. */
const FAILED = new Map([
  ["photo", 1],
  ["video", 2],
  ["audio", 3],
  ["voice", 3],
  ["file", 8],
  ["sticker", 15],
]);
const FAILED_FILE = /^(?:Failed to bridge|Old) (?<what>\w+)/;

/**
 * A notice that stands for something a person sent (mautrix-whatsapp v0.2611.0, `msgconv`, `connector/events.go`): a file
 * it could not fetch is a message of that type with no file, its caption kept; anything else it was not given is type
 * 12, `kind` saying why. None for a line of its own (an album's header, a pin).
 */
function noticeOf(c: Content, body: string) {
  const what = FAILED.get(FAILED_FILE.exec(body)?.groups?.what ?? "");
  if (what !== undefined) {
    const caption = body.split("\n\n").slice(1).join("\n\n");
    return { text: caption, type: what === 8 && caption ? 0 : what };
  }
  if (body.startsWith("Started sharing live location")) {
    return { text: "", type: 5 };
  }
  const kind = /^You (?:received|sent) a view once message/.test(body)
    ? "view-once"
    : c["fi.mau.whatsapp.undecryptable"] === true
      ? "undecryptable"
      : body.startsWith("You received a one-time passcode")
        ? "withheld"
        : body.startsWith("Unknown message type")
          ? "unsupported"
          : undefined;
  return kind === undefined ? undefined : { kind, text: "", type: 12 };
}

/** An event's content as WhatsApp's own message type and text, `url` its file; none for what is no message. */
export function nativeOf(
  c: Content,
  event: string
): { kind?: string; text: string; type: number; url?: string } | undefined {
  const { body, filename, msgtype, url } = c;
  if (event === "m.sticker") return { text: "", type: 15, url };
  if (isCall(c)) return { text: "", type: 59 };
  if (c["com.beeper.action_message"] !== undefined || typeof body !== "string")
    return undefined;
  if (msgtype === "m.notice") return noticeOf(c, body);
  if (msgtype === "m.location") return { text: body, type: 5 };
  if (msgtype === "m.text" || msgtype === "m.emote")
    return body ? { text: body, type: 0 } : undefined;
  if (
    !["m.file", "m.image", "m.video", "m.audio"].includes(msgtype ?? "") ||
    typeof url !== "string"
  )
    return undefined;
  const file = msgtype === "m.file";
  const caption =
    typeof filename === "string" && filename !== body && body.length > 0;
  const type = file
    ? caption
      ? 0
      : 8
    : msgtype === "m.image"
      ? 1
      : msgtype === "m.video"
        ? 2
        : 3;
  return { text: caption || file ? body : "", type, url };
}

/** Clones a file of the homeserver into the archive's media folder: its name there, empty when the homeserver has none. */
export function cloneMedia(
  url: string | null | undefined,
  mime: string | undefined,
  dir: string,
  synapse: string
) {
  if (typeof url !== "string" || !url.startsWith(`mxc://${SERVER}/`)) return "";
  const from = mediaOf(url, synapse);
  if (
    from === undefined ||
    lstatSync(from, { throwIfNoEntry: false })?.isFile() !== true ||
    // On case-insensitive APFS, media ids can share differently cased parent directories.
    // Constrain the resolved path to local_content without comparing their spelling.
    pathInside(
      join(realpathSync(dirname(synapse)), "media_store/local_content"),
      realpathSync(from)
    ) === null
  )
    return "";
  const ext = EXTENSIONS.get(mime?.split(";")[0] ?? "");
  const media = `bridge/${digest("sha256", url, 64)}.${ext ?? "bin"}`;
  const to = join(dir, "media", media);
  if (!existsSync(to)) cloneFileAtomically(from, to);
  return media;
}

export function message(
  c: Content,
  event: string,
  dir: string,
  synapse: string
) {
  const native = nativeOf(c, event);
  return (
    native && {
      media: cloneMedia(native.url, c.info?.mimetype, dir, synapse),
      text: native.text,
      type: native.type,
    }
  );
}

// Only relations need old event ids. Page the index by original stream so a tick never rewrites all history.
export function associations(path: string) {
  const pages = new Map<string, Record<string, Target>>();
  const dirty = new Set<string>();
  function page(e: MatrixEvent) {
    const file = `${path}.${Math.floor(e.stream / 4096)}`;
    const found = pages.get(file);
    if (found) return { file, entries: found };
    const entries: Record<string, Target> = isThere(file)
      ? targets.parse(JSON.parse(readFileSync(file, "utf8")))
      : {};
    pages.set(file, entries);
    return { file, entries };
  }
  return {
    get: (e: MatrixEvent) => page(e).entries[e.id],
    set: (e: MatrixEvent, t: Target) => {
      const { file, entries } = page(e);
      entries[e.id] = t;
      dirty.add(file);
    },
    save: () => {
      for (const file of dirty) writeJson(file, pages.get(file));
    },
  };
}
