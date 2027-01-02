import type { Database } from "bun:sqlite";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock, DAY, MIN, SECOND } from "../../core/clock";
import { isThere, readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { openNativeStore } from "../../core/sqlite";
import { withWhatsappArchive } from "../archive/archive-store";
import type {
  MessageDetail,
  WhatsappArchive,
  WhatsappExportMessage,
} from "../archive/archive-store";
import { ARCHIVE, archiveCheckpointPath } from "../archive/archived";
import { homeserverIdOf, SYNAPSE_COPY_SHAPE } from "../bridges/bridged-copy";
import type { MatrixEvent } from "../bridges/bridged-details";
import { versionDetailsOf } from "../bridges/bridged-details";
import {
  BRIDGES,
  OWNER,
  readYaml,
  SERVER,
  SYNAPSE,
  withBridgeDb,
} from "../matrix/matrix-homeserver";
import { parseChatJson, StoredChatPreview } from "../shared/chat-reads";
import type { Copied } from "../shared/contract";
import { fileWaitMs } from "../shared/file-wait";
import {
  WHATSAPP_PORTALS,
  whatsappAliases,
  whatsappDetailsRefill,
  whatsappIssuePath,
  whatsappLogin,
  whatsappStanza,
} from "./whatsapp-bridge";
import {
  associations,
  callMappingOf,
  type CaptureIssue,
  type Checkpoint,
  cloneMedia,
  type Content,
  EMPTY,
  EVENTS,
  GROUP,
  heldWhatsappVersion,
  isCall,
  jidOf,
  mappedId,
  type Mapping,
  message,
  nativeOf,
  parse,
  PERSON,
  type Portal,
  preparedSlice,
  proven,
  SLICE,
  wasDropped,
  WHATSAPP_CAPTURE_SHAPE,
  whatsappCheckpoint,
} from "./whatsapp-bridge-events";

export {
  outgoingWhatsappMessages,
  WHATSAPP_CAPTURE_SHAPE,
  whatsappCheckpoint,
} from "./whatsapp-bridge-events";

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
          const hs = openNativeStore(
            synapse,
            "synapse:whatsapp",
            SYNAPSE_COPY_SHAPE
          );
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
                  prior.cutover !== undefined &&
                  state.cutover !== undefined &&
                  prior.baseline === state.baseline
                ) {
                  state.cutover = prior.cutover;
                }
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
  const hsId = homeserverIdOf(hs, top);
  const refills = whatsappDetailsRefill(dir);
  if (hsId !== undefined) {
    const isGenerationChange =
      state.homeserverId === undefined
        ? top < state.after
        : state.homeserverId !== hsId;
    if (isGenerationChange) {
      state.after = 0;
      state.pending = [];
      state.homeserverId = hsId;
      writeJson(path, state);
      const openRefill = refills.read();
      if (openRefill && openRefill.to === undefined) {
        refills.write({
          ...openRefill,
          after: openRefill.through,
          to: a.lastBridgeRow(),
        });
      }
    } else if (state.homeserverId === undefined) {
      state.homeserverId = hsId;
      writeJson(path, state);
    } else if (top < state.after) {
      throw new Error(
        `whatsapp: copied past the homeserver's newest event (${state.after} > ${top}): was its database made again?`
      );
    }
  }
  // One time: what an earlier copier left out since the cutover (docs/SCHEMA.md), read again through this one. It has its
  // passes to itself, before anything new: a restored edit never lands after a newer one, and its rows are one range.
  let refill = refills.read();
  if (!refill) {
    const from = a.lastBridgeRow();
    const done = state.after > 0 ? {} : { to: from };
    refill = { after: 0, from, through: state.after, ...done };
    // Written before its first row, so an interrupted pass still knows which rows it restored.
    refills.write(refill);
  }
  const isRefill = refill.to === undefined;
  if (top <= state.after && !state.pending.length && !isRefill) return EMPTY;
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
  const readEvents = (after: number, through: number, since: number) =>
    hs
      .query<MatrixEvent, [number, number, number, string, string]>(
        `${EVENTS} and e.stream_ordering>? and e.stream_ordering<=? and e.origin_server_ts>=? and
      (e.room_id in (select value from json_each(?)) or e.sender glob ?)
      order by e.stream_ordering limit ${SLICE}`
      )
      .all(
        after,
        through,
        since,
        JSON.stringify(rooms.map((r) => r.room)),
        `${prefix}*${suffix}`
      );
  const events = isRefill
    ? readEvents(refill.after, refill.through, state.cutover ?? 0)
    : readEvents(state.after, top, 0);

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
  const details: Omit<MessageDetail, "stream">[] = [];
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
  /** The WhatsApp id of the message an event quotes; none when the bridge maps it to none of this chat's. */
  function quotedOf(event: string, chat: string) {
    const m = mapping.all(event);
    return m.length === 1 && m[0]
      ? (whatsappStanza(db, chat, m[0].id) ?? null)
      : null;
  }
  /** Keeps a version's details as every bridged network's (`versionDetailsOf`), named by WhatsApp's own ids. */
  function addDetails(
    e: MatrixEvent,
    original: MatrixEvent,
    c: Content,
    chat: string,
    id: string
  ) {
    const d = versionDetailsOf(e, original, c, seenAt);
    const preview = parseChatJson(
      d?.preview,
      StoredChatPreview.nullable(),
      null
    );
    const row = {
      chat,
      editedAt: d?.editedAt ?? null,
      key: id,
      kind: nativeOf(c, e.type)?.kind ?? d?.kind ?? null,
      preview:
        preview &&
        JSON.stringify({
          ...preview,
          image:
            cloneMedia(
              preview.image,
              c["com.beeper.linkpreviews"]?.[0]?.["og:image:type"],
              dir,
              synapse
            ) || null,
        }),
      replyTo:
        typeof d?.replyTo === "string" ? quotedOf(d.replyTo, chat) : null,
      seenAt,
      thumbnail: null,
    };
    if (
      row.editedAt !== null ||
      row.kind !== null ||
      row.preview !== null ||
      row.replyTo !== null
    )
      details.push(row);
  }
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
    if (!relation && !nativeOf(c, e.type)) return undefined;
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
      !["m.room.message", "m.sticker"].includes(original.type) ||
      (relation && original.stream >= e.stream)
    )
      return undefined;
    const first = relation ? parse(original)?.content : c;
    if (
      !first ||
      first["m.relates_to"]?.rel_type === "m.replace" ||
      (first["com.beeper.action_message"] !== undefined && !isCall(first))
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
        id = mappedId(
          db,
          portal,
          isCall(first) ? callMappingOf(m) : m,
          authors
        );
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
    const stored = heldWhatsappVersion(a, known ? [known.chat] : keys, id);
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
      const data = message(first, original.type, dir, synapse);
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
    if (!relation) {
      addDetails(e, e, c, chat, id);
      return undefined;
    }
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
      : replacement && message(replacement, e.type, dir, synapse);
    if (!data) return undefined;
    if (edit) {
      const isStored =
        isRefill &&
        (!wasDropped(original, first) ||
          a.hasEdit(chat, id, new Date(e.ts).toISOString()));
      addDetails(e, original, c, chat, id);
      if (isStored) return undefined;
    }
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
  if (isRefill) {
    // What still waits for the bridge's record stays a live arrival; every other event's wait is long over.
    for (const [stream, started] of state.pending) pending.set(stream, started);
    for (const e of events) if (!pending.has(e.stream)) capture(e, true);
    index.save();
    const chatRows = a.appendBridge(versions, details);
    // Written after the rows: an interrupted pass reads its slice again and adds nothing twice.
    refills.write(
      events.length < SLICE
        ? { ...refill, after: refill.through, to: a.lastBridgeRow() }
        : { ...refill, after: events.at(-1)?.stream ?? refill.through }
    );
    return { messages: versions.length, chatRows };
  }
  for (const [stream, started] of state.pending) {
    const e = byStream.get(stream);
    if (e) attempt(e, started);
  }
  for (const e of events) attempt(e, now);
  state.pending = [...pending];
  state.after =
    events.length < SLICE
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
  }
  const chatRows = a.appendBridge(versions, details);
  writeJson(path, state);
  if (first) rmSync(`${path}.next`);
  return { messages: versions.length, chatRows };
}
