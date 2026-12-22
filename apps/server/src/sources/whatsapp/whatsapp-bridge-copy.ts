import type { Database } from "bun:sqlite";
import {
  existsSync,
  lstatSync,
  readFileSync,
  realpathSync,
  rmSync,
} from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { clock, DAY, MIN, SECOND } from "../../core/clock";
import {
  cloneFileAtomically,
  isThere,
  readJson,
  writeJson,
} from "../../core/files";
import { digest } from "../../core/hash";
import { pathInside } from "../../core/path-inside";
import { openNativeStore } from "../../core/sqlite";
import { withWhatsappArchive } from "../archive/archive-store";
import type {
  WhatsappArchive,
  WhatsappExportMessage,
} from "../archive/archive-store";
import { ARCHIVE, archiveCheckpointPath } from "../archive/archived";
import { SYNAPSE_COPY_SHAPE } from "../bridges/bridged-copy";
import type { MatrixEvent } from "../bridges/bridged-details";
import {
  BRIDGES,
  mediaOf,
  OWNER,
  SERVER,
  SYNAPSE,
  withBridgeDb,
  readYaml,
} from "../matrix/matrix-homeserver";
import type { Copied } from "../shared/contract";
import { fileWaitMs } from "../shared/file-wait";
import {
  WHATSAPP_BRIDGE_MESSAGE_SHAPE,
  WHATSAPP_PORTALS,
  whatsappAliases,
  whatsappIssuePath,
  whatsappLogin,
  whatsappStanza,
} from "./whatsapp-bridge";

export const WHATSAPP_CAPTURE_SHAPE = {
  ...WHATSAPP_BRIDGE_MESSAGE_SHAPE,
  user_login: ["id", "user_mxid", "metadata"],
  message: ["id", "mxid", "room_id", "room_receiver", "sender_id", "timestamp"],
  portal: ["id", "mxid", "receiver", "name"],
};
const EVENTS = `select e.stream_ordering as stream,e.event_id as id,e.room_id as room,e.type,e.sender,e.origin_server_ts as ts,j.json
 from events e join event_json j on j.event_id=e.event_id where e.outlier=0 and e.rejection_reason is null
 and e.type in ('m.room.message','m.room.redaction')`;
const EMPTY = { chatRows: 0, messages: 0 };
const PERSON = /^\d+@(lid|s\.whatsapp\.net)$/;
const GROUP = /^\d+(?:-\d+)?@g\.us$/;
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
    "application/pdf": "pdf",
    "text/plain": "txt",
  })
);
const messageContent = z.object({
  body: z.string().optional(),
  filename: z.string().optional(),
  info: z
    .object({
      mimetype: z.string().optional(),
      size: z.number().nonnegative().optional().catch(undefined),
    })
    .optional(),
  msgtype: z.string().optional(),
  url: z.string().optional(),
  "com.beeper.action_message": z.unknown().optional(),
});
type Content = z.infer<typeof messageContent>;
const matrixEvent = z.object({
  redacts: z.string().optional(),
  content: messageContent.extend({
    redacts: z.string().optional(),
    "m.relates_to": z
      .object({
        event_id: z.string().optional(),
        rel_type: z.string().optional(),
      })
      .optional(),
    "m.new_content": messageContent.optional(),
  }),
});
interface Portal {
  id: string;
  receiver: string;
  name: string | null;
}
interface Mapping {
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
  after: z.number().int(),
  pending: z.array(z.tuple([z.number().int(), z.number()])),
  skipped: z.number().int().nonnegative(),
});
type Checkpoint = z.infer<typeof whatsappCheckpoint>;
const preparedSlice = z.object({
  state: whatsappCheckpoint,
  row: z.number().int(),
  chat: z.string(),
  id: z.string(),
  seenAt: z.string(),
});
interface CaptureIssue {
  reason: string;
  candidate?: Checkpoint;
}

/** An unverified login is offered only to the explicit Desktop proof. Never use it to authorize capture or sends. */
export function pendingWhatsappAdoption(dir: string) {
  if (isThere(archiveCheckpointPath("whatsapp-bridge", dir))) return undefined;
  return readJson<CaptureIssue>(whatsappIssuePath(dir))?.candidate;
}

function blocked(dir: string, reason: string, candidate?: Checkpoint) {
  const prior = readJson<CaptureIssue>(whatsappIssuePath(dir));
  if (
    prior?.reason !== reason ||
    prior.candidate?.login !== candidate?.login ||
    prior.candidate?.linkedAt !== candidate?.linkedAt ||
    prior.candidate?.baseline !== candidate?.baseline
  )
    writeJson(whatsappIssuePath(dir), { reason, candidate });
  return EMPTY;
}

function jidOf(sender: string) {
  if (/^\d+$/.test(sender)) return `${sender}@s.whatsapp.net`;
  if (/^lid-\d+$/.test(sender)) return `${sender.slice(4)}@lid`;
  return undefined;
}
function mappedId(db: Database, portal: Portal, m: Mapping, authors: string[]) {
  const id = whatsappStanza(db, portal.id, m.id);
  const jid = jidOf(m.sender);
  return id !== undefined &&
    jid !== undefined &&
    authors.includes(jid) &&
    authors.includes(m.id.split(":")[1] ?? "")
    ? id
    : undefined;
}
function held(a: WhatsappArchive, keys: string[], id: string) {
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

function proven(db: Database, a: WhatsappArchive, login: string, last: string) {
  for (const row of outgoingWhatsappMessages(
    db,
    login,
    Date.parse(last) + SECOND
  )) {
    const match = held(a, whatsappAliases(db, row.chat), row.id);
    if (match?.fromMe === 1 && Math.abs(Date.parse(match.at) - row.ms) < SECOND)
      return true;
  }
  return false;
}
function parse(e: MatrixEvent) {
  try {
    return matrixEvent.parse(JSON.parse(e.json));
  } catch {
    /* A broken event cannot hold the cursor. */
  }
  return undefined;
}
function message(c: Content, dir: string, synapse: string) {
  if (
    c["com.beeper.action_message"] !== undefined ||
    typeof c.body !== "string"
  )
    return undefined;
  const { body, filename, msgtype, url } = c;
  if (msgtype === "m.text" || msgtype === "m.emote")
    return body ? { type: 0, text: body, media: "" } : undefined;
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
  const text = caption || file ? body : "";
  let media = "";
  const from = url.startsWith(`mxc://${SERVER}/`)
    ? mediaOf(url, synapse)
    : undefined;
  if (
    from !== undefined &&
    lstatSync(from, { throwIfNoEntry: false })?.isFile() === true &&
    // On case-insensitive APFS, media ids can share differently cased parent directories.
    // Constrain the resolved path to local_content without comparing their spelling.
    pathInside(
      join(realpathSync(dirname(synapse)), "media_store/local_content"),
      realpathSync(from)
    ) !== null
  ) {
    const mime = c.info?.mimetype;
    const ext =
      typeof mime === "string"
        ? EXTENSIONS.get(mime.split(";")[0] ?? "")
        : undefined;
    media = `bridge/${digest("sha256", url, 64)}.${ext ?? "bin"}`;
    const to = join(dir, "media", media);
    if (!existsSync(to)) cloneFileAtomically(from, to);
  }
  return { media, text, type };
}

// Only relations need old event ids. Page the index by original stream so a tick never rewrites all history.
function associations(path: string) {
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

export function copyWhatsappBridge(
  dir = ARCHIVE,
  now = clock().getTime(),
  synapse = SYNAPSE,
  bridges = BRIDGES
): Copied {
  if (!existsSync(synapse)) return EMPTY;
  return (
    withBridgeDb(
      "whatsapp",
      (db) =>
        db.transaction(() => {
          const login = whatsappLogin(db);
          if (login === undefined)
            return blocked(dir, "Link one WhatsApp account to resume capture.");
          if (!whatsappAliases(db, `${login}@s.whatsapp.net`).length)
            return blocked(
              dir,
              "WhatsApp has conflicting identities for the linked account."
            );
          const path = archiveCheckpointPath("whatsapp-bridge", dir);
          const saved: Checkpoint | undefined = isThere(path)
            ? whatsappCheckpoint.parse(JSON.parse(readFileSync(path, "utf8")))
            : undefined;
          if (saved && saved.login !== login)
            return blocked(
              dir,
              "Link the WhatsApp account used by this archive."
            );
          const hs = openNativeStore(synapse, "synapse:whatsapp", {
            ...SYNAPSE_COPY_SHAPE,
            stream_positions: ["stream_name", "instance_name", "stream_id"],
          });
          try {
            return withWhatsappArchive(dir, (a) => {
              let state = saved;
              if (!state) {
                const linkedAt =
                  Number(
                    db
                      .query<{ at: number }, []>(
                        "select json_extract(metadata,'$.logged_in_at') as at from user_login"
                      )
                      .get()?.at
                  ) * SECOND;
                if (
                  !Number.isSafeInteger(linkedAt) ||
                  linkedAt < 1_000_000_000_000 ||
                  linkedAt > now + MIN
                )
                  return blocked(dir, "WhatsApp link time is unavailable.");
                const { last } = a.nativeSpan();
                state = {
                  login,
                  linkedAt,
                  baseline: a.lastBridgeRow(),
                  ...(last !== undefined ? { cutover: now } : {}),
                  after: 0,
                  pending: [],
                  skipped: 0,
                };
                // Keep arrivals during the proof wait, even if a later history sync supplies the match.
                const prior = pendingWhatsappAdoption(dir);
                if (
                  prior?.login === login &&
                  prior.linkedAt === linkedAt &&
                  prior.baseline === state.baseline &&
                  prior.cutover !== undefined &&
                  state.cutover !== undefined
                )
                  state.cutover = prior.cutover;
                if (last !== undefined && !proven(db, a, login, last))
                  return blocked(
                    dir,
                    "Life couldn’t match a sent message to your saved chats. Open Life on your Mac and choose WhatsApp, then Import older chats to verify the account.",
                    state
                  );
                writeJson(path, state);
              }
              if (isThere(whatsappIssuePath(dir)))
                rmSync(whatsappIssuePath(dir));
              const prepared = `${path}.next`;
              // The slice inserts in one transaction. Its first row proves the entire slice landed even after a crash before cursor publication.
              if (isThere(prepared)) {
                const next = preparedSlice.parse(
                  JSON.parse(readFileSync(prepared, "utf8"))
                );
                if (
                  next.state.login === login &&
                  a.bridgeCommit(next.row, next.chat, next.id, next.seenAt)
                ) {
                  state = next.state;
                  writeJson(path, state);
                }
                rmSync(prepared);
              }
              return copySlice({
                a,
                db,
                hs,
                now,
                dir,
                synapse,
                bridges,
                path,
                state,
              });
            });
          } finally {
            hs.close();
          }
        })(),
      WHATSAPP_CAPTURE_SHAPE,
      bridges
    ) ?? EMPTY
  );
}

function copySlice({
  a,
  db,
  hs,
  now,
  dir,
  synapse,
  bridges,
  path,
  state,
}: {
  a: WhatsappArchive;
  db: Database;
  hs: Database;
  now: number;
  dir: string;
  synapse: string;
  bridges: string;
  path: string;
  state: Checkpoint;
}): Copied {
  // Synapse allocates IDs before commit. Its single SQLite writer only publishes positions
  // through finished writes, even when a later room's event becomes visible first.
  const top =
    hs
      .query<{ n: number | null }, []>(
        "select stream_id n from stream_positions where stream_name='events' and instance_name='master'"
      )
      .get()?.n ?? state.after;
  if (top <= state.after && !state.pending.length) return EMPTY;
  const config = z
    .object({
      username_template: z.string().optional(),
      bot: z.object({ username: z.string().optional() }).optional(),
    })
    .optional()
    .parse(readYaml(join(bridges, "whatsapp", "config.yaml")).appservice);
  const [start, end] = (config?.username_template ?? "whatsapp_{{.}}").split(
    "{{.}}"
  );
  const prefix = `@${start}`;
  const suffix = `${end ?? ""}:${SERVER}`;
  // Only page through this login's rooms. Keep WhatsApp ghosts even while a new portal is being written.
  const rooms = db
    .query<{ room: string }, [string, string]>(
      `select p.mxid room ${WHATSAPP_PORTALS}`
    )
    .all(state.login, OWNER);
  const events = hs
    .query<MatrixEvent, [number, number, string, string]>(
      `${EVENTS} and e.stream_ordering>? and e.stream_ordering<=? and
      (e.room_id in (select value from json_each(?)) or e.sender glob ?)
      order by e.stream_ordering limit 500`
    )
    .all(
      state.after,
      top,
      JSON.stringify(rooms.map((r) => r.room)),
      `${prefix}*${suffix}`
    );

  const owner = `${state.login}@s.whatsapp.net`;
  const mine = whatsappAliases(db, owner);

  function author(mxid: string) {
    if (typeof mxid !== "string") return undefined;
    if (mxid === OWNER) return owner;
    if (
      mxid === `@${config?.bot?.username}:${SERVER}` ||
      !mxid.startsWith(prefix) ||
      !mxid.endsWith(suffix)
    )
      return undefined;
    return jidOf(mxid.slice(prefix.length, -suffix.length));
  }
  const index = associations(path);
  const seenAt = new Date(now).toISOString();
  const versions: WhatsappExportMessage[] = [];
  const originals = new Map<string, WhatsappExportMessage>();
  const byStream = hs.query<MatrixEvent, [number]>(
    `${EVENTS} and e.stream_ordering=?`
  );
  const byId = hs.query<MatrixEvent, [string]>(`${EVENTS} and e.event_id=?`);
  const portals = db.query<Portal, [string, string, string]>(
    `select p.id,p.receiver,p.name ${WHATSAPP_PORTALS} and p.mxid=? limit 2`
  );
  const mapping = db.query<
    Mapping & { room: string; receiver: string },
    [string]
  >(
    "select id,room_id as room, room_receiver as receiver,sender_id as sender,timestamp/1000000 as ms from message where mxid=? limit 2"
  );
  const pending = new Map<number, number>();
  const deleted = new Set<string>();
  function capture(e: MatrixEvent, expired: boolean) {
    if (
      typeof e.id !== "string" ||
      !e.id.startsWith("$") ||
      !Number.isSafeInteger(e.ts) ||
      e.ts <= 0 ||
      e.ts > 8_640_000_000_000_000
    )
      return undefined;
    const parsed = parse(e);
    const c = parsed?.content;
    if (!parsed || !c) return undefined;
    const redaction = e.type === "m.room.redaction";
    const edit = c["m.relates_to"]?.rel_type === "m.replace";
    const relation = redaction || edit;
    const target = redaction
      ? (parsed.redacts ?? c.redacts)
      : c["m.relates_to"]?.event_id;
    if (relation && (typeof target !== "string" || !target.startsWith("$")))
      return undefined;
    if (
      !relation &&
      ![
        "m.text",
        "m.emote",
        "m.image",
        "m.video",
        "m.audio",
        "m.file",
      ].includes(c.msgtype ?? "")
    )
      return undefined;
    const sender = author(e.sender);
    if (sender === undefined) return undefined;
    const rooms = portals.all(state.login, OWNER, e.room);
    const portal = rooms[0];
    if (rooms.length !== 1 || !portal) return "retry";
    const keys = whatsappAliases(db, portal.id);
    if (!keys.length || (!PERSON.test(portal.id) && !GROUP.test(portal.id)))
      return undefined;
    const original = relation ? byId.get(target ?? "") : e;
    if (!original) return "retry";
    if (
      original.room !== e.room ||
      original.type !== "m.room.message" ||
      (relation && original.stream >= e.stream)
    )
      return undefined;
    const first = relation ? parse(original)?.content : c;
    if (
      !first ||
      first["m.relates_to"]?.rel_type === "m.replace" ||
      first["com.beeper.action_message"] !== undefined
    )
      return undefined;
    const who = author(original.sender);
    if (who === undefined) return undefined;
    const authors = whatsappAliases(db, who);
    const fromMe = Number(mine.includes(who));
    if (
      !authors.length ||
      (!fromMe && !GROUP.test(portal.id) && !keys.includes(who))
    )
      return undefined;
    if (
      relation &&
      !authors.includes(sender) &&
      !(redaction && mine.includes(sender))
    )
      return undefined;
    // Give the original its full mapping window before minting a non-actionable redacted id.
    if (relation && pending.has(original.stream)) return "held";
    const known = index.get(original);
    if (known && !keys.includes(known.chat)) return undefined;
    if (!relation && known && a.bridgeVersion(known.chat, known.id))
      return undefined;
    let id = known?.id;
    let at = known?.at ?? original.ts;
    if (id === undefined) {
      if (edit) return "retry";
      const matches = mapping.all(original.id);
      if (matches.length) {
        const m = matches[0];
        if (
          !m ||
          matches.length !== 1 ||
          m.room !== portal.id ||
          m.receiver !== portal.receiver
        )
          return undefined;
        id = mappedId(db, portal, m, authors);
        if (id === undefined) return undefined;
        at = m.ms;
      } else if (
        redaction &&
        expired &&
        !fromMe &&
        (state.cutover === undefined || original.ts >= state.cutover)
      ) {
        id = `bridge-redacted:${digest("sha256", original.id, 40)}`;
      } else return "retry";
    }
    if (!Number.isFinite(at) || at <= 0 || at > 8_640_000_000_000_000)
      return undefined;
    const stored = held(a, known ? [known.chat] : keys, id);
    const chat = stored?.chat ?? known?.chat ?? portal.id;
    const key = `${chat}/${id}`;
    const current = originals.get(key);
    if (
      current &&
      (current.fromMe !== fromMe ||
        current.sender === null ||
        !authors.includes(current.sender))
    )
      return undefined;
    if (
      stored &&
      (stored.fromMe !== fromMe ||
        (!fromMe &&
          GROUP.test(chat) &&
          stored.sender !== null &&
          !authors.includes(stored.sender) &&
          !authors.includes(
            stored.sender.replace(/^\+(\d+)$/, "$1@s.whatsapp.net")
          )))
    )
      return undefined;
    if (!stored && !current) {
      const data = message(first, dir, synapse);
      if (!data) return undefined;
      const version = {
        ...data,
        chat,
        id,
        at: new Date(at).toISOString(),
        chatName: portal.name,
        fromMe,
        sender: who,
        senderName: null,
        seenAt,
      };
      originals.set(key, version);
      versions.push(version);
    }
    if (!known) index.set(original, { chat, id, at });
    if (!relation) return undefined;
    const base = stored ?? originals.get(key);
    if (!base) return undefined;
    const deleteId = `bridge-delete:${id}`;
    if (deleted.has(key) || a.firstVersionStream(chat, deleteId) !== undefined)
      return undefined;
    if (
      edit &&
      stored &&
      stored.stream <= state.baseline &&
      state.cutover !== undefined &&
      e.ts < state.cutover
    )
      return undefined;
    const replacement = c["m.new_content"];
    const data = redaction
      ? { type: 14, text: "", media: "" }
      : replacement && message(replacement, dir, synapse);
    if (!data) return undefined;
    if (redaction) {
      deleted.add(key);
      pending.delete(original.stream);
    }
    versions.push({
      ...data,
      at: base.at,
      chat,
      chatName: portal.name,
      id: redaction ? deleteId : id,
      fromMe,
      sender: base.sender,
      senderName: null,
      seenAt,
    });
    return undefined;
  }
  /** How long an event waits for the bridge's record. The bridge writes his own file's only once it is uploaded, on any line: a day and its upload on a slow one. Waiting holds nothing else back. */
  function recordWaitOf(e: MatrixEvent) {
    const c = e.sender === OWNER ? parse(e)?.content : undefined;
    return c?.url === undefined ? MIN : fileWaitMs(DAY, c.info?.size ?? 0);
  }
  function attempt(e: MatrixEvent, started: number) {
    const expired = now - started >= recordWaitOf(e);
    const left = capture(e, expired);
    // An edit or a deletion waits as long as its original does.
    if (left === undefined) return;
    if (left === "held" || !expired) pending.set(e.stream, started);
    else state.skipped++;
  }
  for (const [stream, started] of state.pending) {
    const e = byStream.get(stream);
    if (e) attempt(e, started);
  }
  for (const e of events) attempt(e, now);
  state.pending = [...pending];
  state.after =
    events.length < 500
      ? Math.max(top, state.after)
      : (events.at(-1)?.stream ?? state.after);
  index.save();
  const first = versions[0];
  if (first) {
    writeJson(`${path}.next`, {
      state,
      row: a.lastBridgeRow() + 1,
      chat: first.chat,
      id: first.id,
      seenAt,
    });
    a.appendBridge(versions);
  }
  writeJson(path, state);
  if (first) rmSync(`${path}.next`);
  return { messages: versions.length, chatRows: 0 };
}
