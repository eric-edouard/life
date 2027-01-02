import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { z } from "zod";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore } from "../../core/sqlite";
import { backfilledTo, backfillRangeOf } from "../archive/archive-checkpoints";
import type {
  BridgedArchive,
  BridgedFiles,
  BridgedVersion,
} from "../archive/archive-store";
import { withBridgedArchive } from "../archive/archive-store";
import { ARCHIVE, archiveCheckpointPath } from "../archive/archived";
import {
  configOf,
  ghostOf,
  localpartOf,
  OWNER,
  SERVER,
  SYNAPSE,
  userOn,
} from "../matrix/matrix-homeserver";
import { isBridgeAdded, loginIdsOf } from "../matrix/matrix-login";
import type { Copied } from "../shared/contract";
import type { DetailsContent, MatrixEvent } from "./bridged-details";
import {
  addChatRowOf,
  bridgedHandleOf,
  COPIED_TYPES,
  matrixEventJsonOf,
  noChatRows,
  storedSenderOf,
  versionDetailsOf,
} from "./bridged-details";

// Bridged network archive copier: copies events from Synapse into each network's archive store.

const ROOM_STATE = "current_state_events";
const EVENTS = `select e.stream_ordering as stream, e.event_id as id, e.room_id as room, e.type, e.sender,
    e.origin_server_ts as ts, j.json
  from events e join event_json j on j.event_id = e.event_id`;

interface Content extends DetailsContent {
  body?: string;
  filename?: string;
  info?: DetailsContent["info"] & { mimetype?: string };
  "m.new_content"?: DetailsContent["m.new_content"] & { body?: string };
  "m.relates_to"?: DetailsContent["m.relates_to"] & {
    event_id?: string;
    rel_type?: string;
  };
  msgtype?: string;
  name?: string;
  redacts?: string;
  url?: string;
}

/**
 * A bridge as its homeserver shows it: its bot, its ghosts' common start (`@<template before its {{.}}>`), and his side
 * (`mine`: his own account, and the ghosts of his logins, his messages from his phone), and `self`, his first login's
 * ghost, the sender his own account's messages are stored as (`storedSenderOf`).
 */
export function bridgeContextOf(bridge: string) {
  const { appservice } = configOf(bridge);
  const ghosts = loginIdsOf(bridge).map((id) =>
    ghostOf(bridge, localpartOf(id))
  );
  return {
    bot: userOn(`${appservice?.bot?.username}`),
    mine: new Set([OWNER, ...ghosts]),
    prefix: ghostOf(bridge, "").slice(0, -`:${SERVER}`.length),
    self: ghosts[0] ?? OWNER,
  };
}

/** A room's name: its own (`m.room.name`), else its other joined members' names, his and the bot's left out. */
export const SYNAPSE_COPY_SHAPE: StoreShape = {
  [ROOM_STATE]: ["room_id", "type", "event_id"],
  event_json: ["event_id", "json"],
  events: [
    "stream_ordering",
    "event_id",
    "room_id",
    "type",
    "sender",
    "origin_server_ts",
    "rejection_reason",
    "outlier",
  ],
  room_memberships: [
    "room_id",
    "user_id",
    "membership",
    "display_name",
    "event_stream_ordering",
  ],
  stream_positions: ["stream_name", "instance_name", "stream_id"],
};

function roomNamer(
  hs: ReturnType<typeof openNativeStore>,
  bot: string,
  mine: Set<string>
) {
  const names = new Map<string, string | null>();
  return (room: string) => {
    if (!names.has(room)) {
      const named = hs
        .query<{ json: string }, [string]>(
          `select j.json from ${ROOM_STATE} c join event_json j on j.event_id = c.event_id
            where c.room_id = ? and c.type = 'm.room.name'`
        )
        .get(room);
      const members = hs
        .query<{ name: string | null; user: string }, [string]>(
          "select user_id as user, display_name as name from room_memberships where room_id = ? and membership = 'join'"
        )
        .all(room)
        .filter(
          (m) =>
            m.user !== bot &&
            !mine.has(m.user) &&
            m.name !== null &&
            m.name !== ""
        );
      const rawRoomName = named
        ? matrixEventJsonOf(named.json).content?.name
        : undefined;
      const roomName = typeof rawRoomName === "string" ? rawRoomName : "";
      const fallback = members.map((m) => m.name).join(", ");
      const resolved = roomName !== "" ? roomName : fallback;
      names.set(room, resolved !== "" ? resolved : null);
    }
    return names.get(room) ?? null;
  };
}

/** One event as the archive's rows: its version of a message, and its file; none for what changes no message. */
function archivedVersion(
  e: MatrixEvent,
  ctx: {
    bot: string;
    isChat: (room: string) => boolean;
    find: (id: string) => MatrixEvent | null;
    mine: Set<string>;
    nameOf: (room: string) => string | null;
    prefix: string;
    seenAt: string;
    self: string;
    senderName: (room: string, user: string) => string | null;
  }
) {
  const version = versionOf(e, ctx.find);
  // The bridge's own room with him (its commands, its notices) is no conversation.
  if (
    !version ||
    version.original.sender === ctx.bot ||
    !ctx.isChat(version.original.room)
  ) {
    return undefined;
  }
  const { original: o, content: c, deleted } = version;
  const sender = storedSenderOf(o.sender, ctx.self);
  const row: BridgedVersion = {
    at: new Date(o.ts).toISOString(),
    chat: o.room,
    chatName: ctx.nameOf(o.room),
    deleted: deleted ? 1 : 0,
    eventId: o.id,
    fromMe: ctx.mine.has(o.sender) ? 1 : 0,
    id: o.stream,
    seenAt: ctx.seenAt,
    sender: bridgedHandleOf(sender, ctx.prefix),
    senderName: ctx.senderName(o.room, sender),
    text: deleted ? "" : (c["m.new_content"]?.body ?? c.body ?? ""),
    type: c.msgtype ?? "m.text",
  };
  const file = {
    fileName: c.filename ?? c.body,
    id: c.url,
    mimeType: c.info?.mimetype,
  };
  return {
    details: deleted ? undefined : versionDetailsOf(e, o, c, ctx.seenAt),
    files:
      !deleted && c.url !== undefined && c.url !== ""
        ? [{ chat: o.room, eventId: o.id, files: JSON.stringify([file]) }]
        : [],
    row,
  };
}

/** How many events one pass reads (the live copy's, and a backfill slice's): a first copy catches up a few passes in. */
const SLICE = 5000;
/** Overlap window kept before `cutoverTs` on a homeserver generation change so boundary events are deduped, never missed. */
const CUTOVER_OVERLAP_MS = 5000;

const bridgedGenSchema = z.object({
  cutoverTs: z.number().nonnegative().optional(),
  homeserverId: z.string(),
});

/**
 * Deterministic fingerprint of the open Synapse database from its earliest published event (`stream_ordering <= published`).
 * Returns `undefined` when no published event exists yet.
 */
export function homeserverIdOf(
  hs: Database,
  published: number
): string | undefined {
  if (published <= 0) {
    return undefined;
  }
  const first = hs
    .query<{ id: string; room: string; ts: number }, [number]>(
      "select event_id as id, room_id as room, origin_server_ts as ts from events where stream_ordering <= ? order by stream_ordering asc limit 1"
    )
    .get(published);
  return first
    ? digest("sha256", `${first.id}\0${first.room}\0${first.ts}`, 32)
    : undefined;
}

/** Reads Synapse's newest/published positions, detects generation changes, and throws on same-gen cursor regression. */
export function readSynapseGeneration(
  hs: Database,
  {
    after,
    homeserverId,
    label,
  }: { after: number; homeserverId: string | undefined; label: string }
) {
  const newest =
    hs
      .query<{ n: number | null }, []>(
        "select max(stream_ordering) as n from events"
      )
      .get()?.n ?? 0;
  // Synapse allocates numbers before commit and publishes positions only through finished writes, so a later
  // room's event can show first: the cursor never passes the published one.
  const published =
    hs
      .query<{ n: number | null }, []>(
        "select stream_id as n from stream_positions where stream_name = 'events' and instance_name = 'master'"
      )
      .get()?.n ?? newest;
  const hsId = homeserverIdOf(hs, published);
  const pastNewest = () => {
    throw new Error(
      `${label}: copied past the homeserver's newest event (${after} > ${newest}): was its database made again?`
    );
  };
  if (hsId === undefined) {
    if (newest > 0 && after > newest) pastNewest();
    return {
      homeserverId: undefined,
      isGenerationChange: false,
      newest,
      published,
    };
  }
  const isGenerationChange =
    homeserverId === undefined ? after > newest : homeserverId !== hsId;
  if (!isGenerationChange && after > newest) pastNewest();
  return { homeserverId: hsId, isGenerationChange, newest, published };
}

/**
 * Copies the bridge's new events from the homeserver into the archive, by its event number (`copied`): a message is its
 * own version, an edit a new version of the original, the redaction of a message a deleted version of it (a redacted
 * edit changes nothing); a chat reaction or sticker, and its redaction, a row of its own table, never a message; a
 * version with details its `message_details` row (`sources/bridges/bridged-details.ts`). Then one slice of the one-time
 * backfill of those chat rows, for the events copied before they existed. An event that doesn't parse is skipped and
 * logged.
 */
export function copyBridged(
  bridge: string,
  dir = ARCHIVE,
  now = clock().getTime(),
  synapse = SYNAPSE
): Copied {
  if (!(existsSync(synapse) && isBridgeAdded(bridge))) {
    return { chatRows: 0, messages: 0 };
  }
  const { bot, mine, prefix, self } = bridgeContextOf(bridge);
  const hs = openNativeStore(synapse, `synapse:${bridge}`, SYNAPSE_COPY_SHAPE);
  try {
    return withBridgedArchive(bridge, dir, (archive) =>
      copyPass(archive, hs, { bot, bridge, dir, mine, now, prefix, self })
    );
  } finally {
    hs.close();
  }
}

/** One pass: the live slice and its cursor in one transaction, then a slice of the chat rows' one-time backfill. */
function copyPass(
  archive: BridgedArchive,
  hs: ReturnType<typeof openNativeStore>,
  o: ReturnType<typeof bridgeContextOf> & {
    bridge: string;
    dir: string;
    now: number;
  }
): Copied {
  const { bot, bridge, dir, mine, now, prefix, self } = o;
  {
    const after = archive.copiedStream();
    const genPath = archiveCheckpointPath(`${bridge}-gen`, dir);
    const savedGen = (() => {
      const raw = readJson<unknown>(genPath);
      const parsed = raw === undefined ? null : bridgedGenSchema.safeParse(raw);
      return parsed?.success === true ? parsed.data : undefined;
    })();
    const {
      homeserverId: hsId,
      isGenerationChange,
      published,
    } = readSynapseGeneration(hs, {
      after,
      homeserverId: savedGen?.homeserverId,
      label: bridge,
    });
    if (hsId === undefined) {
      return { chatRows: 0, messages: 0 };
    }
    const cutoverTs = isGenerationChange
      ? archive.maxMessageAt()
      : savedGen?.cutoverTs;
    const readAfter = isGenerationChange ? 0 : after;
    const cutoff =
      cutoverTs !== undefined && cutoverTs > 0
        ? cutoverTs - CUTOVER_OVERLAP_MS
        : undefined;
    const eventsIn = hs.query<MatrixEvent, [number, number, string]>(
      `${EVENTS} where e.stream_ordering > ? and e.stream_ordering <= ? and e.type in ${COPIED_TYPES}
         and e.rejection_reason is null and not e.outlier
         and e.room_id in (select room_id from room_memberships where user_id = ? and membership = 'join')
       order by e.stream_ordering limit ${SLICE}`
    );
    const byId = hs.query<MatrixEvent, [string]>(
      `${EVENTS} where e.event_id = ?`
    );
    const senderName = hs.query<{ name: string | null }, [string, string]>(
      `select display_name as name from room_memberships where room_id = ? and user_id = ?
        order by event_stream_ordering desc limit 1`
    );
    const others = hs.query<{ n: number }, [string, string, string]>(
      "select count(*) as n from room_memberships where room_id = ? and user_id <> ? and user_id <> ?"
    );
    const ctx = {
      bot,
      find: (id: string) => byId.get(id),
      isChat: (room: string) => (others.get(room, bot, OWNER)?.n ?? 0) > 0,
      mine,
      nameOf: roomNamer(hs, bot, mine),
      prefix,
      seenAt: new Date(now).toISOString(),
      self,
      senderName: (room: string, user: string) =>
        senderName.get(room, user)?.name ?? null,
    };
    const rowsOf = (read: MatrixEvent[], skipBefore?: number) => {
      const versions: BridgedVersion[] = [];
      const files: BridgedFiles[] = [];
      const chat = noChatRows();
      for (const e of read) {
        if (skipBefore !== undefined && e.ts < skipBefore) {
          continue;
        }
        try {
          if (addChatRowOf(e, ctx, chat)) {
            continue;
          }
          const v = archivedVersion(e, ctx);
          if (v) {
            versions.push(v.row);
            files.push(...v.files);
            if (v.details) {
              chat.details.push(v.details);
            }
          }
        } catch (error) {
          // Skipped for good: the cursor moves past it, so one event that never parses can't stop the copy.
          log("run.error", {
            error: `${e.id}: ${error instanceof Error ? error.message : String(error)}`,
            step: `archive.${bridge}.event`,
          });
        }
      }
      return { chat, files, versions };
    };
    const events = eventsIn.all(readAfter, published, bot);
    const live = rowsOf(events, cutoff);
    const last = isGenerationChange
      ? events.length === SLICE
        ? (events.at(-1)?.stream ?? published)
        : published
      : events.at(-1)?.stream;
    // One transaction: the versions, their chat rows and how far they were copied land together.
    const copied = archive.commitPass(live, last, {
      dedupeAcrossGenerations: cutoverTs !== undefined,
    });
    if (isGenerationChange || savedGen === undefined) {
      writeJson(genPath, {
        homeserverId: hsId,
        ...(cutoverTs !== undefined ? { cutoverTs } : {}),
      });
    }
    // The backfill writes chat rows only, on its own cursor, up to where the live copier stood when it started.
    const checkpoint = archiveCheckpointPath(`${bridge}-details`, dir);
    if (isGenerationChange) {
      // Reset old homeserver stream_ordering numbers so backfill never replays or stalls against the previous server.
      backfilledTo(checkpoint, last ?? published, last ?? published);
    } else {
      const range = backfillRangeOf(checkpoint, last ?? readAfter);
      if (range) {
        const slice = eventsIn.all(range.after, range.through, bot);
        const { chat } = rowsOf(slice, cutoff);
        copied.chatRows += archive.appendChatRows(chat);
        backfilledTo(
          checkpoint,
          slice.length === SLICE
            ? (slice.at(-1)?.stream ?? range.through)
            : range.through,
          range.through
        );
      }
    }
    return copied;
  }
}

/**
 * What one event makes of a message: its original event, the content of this version, and whether it deletes it. A
 * message is itself; an edit (`m.replace`) a version of its original; a redaction deletes the message it removes, and
 * only a message (never an edit or a reaction). None for anything else.
 */
export function versionOf(
  e: MatrixEvent,
  find: (id: string) => MatrixEvent | null
) {
  const content = (matrixEventJsonOf(e.json).content ?? {}) as Content;
  if (e.type === "m.room.redaction") {
    const target = find(
      matrixEventJsonOf(e.json).redacts ?? content.redacts ?? ""
    );
    const was =
      target && ((matrixEventJsonOf(target.json).content ?? {}) as Content);
    return target?.type === "m.room.message" &&
      was &&
      was["m.relates_to"]?.rel_type !== "m.replace"
      ? { content: was, deleted: true, original: target }
      : undefined;
  }
  const edit = content["m.relates_to"];
  if (edit?.rel_type === "m.replace") {
    const original = find(edit.event_id ?? "");
    return original ? { content, deleted: false, original } : undefined;
  }
  return { content, deleted: false, original: e };
}
