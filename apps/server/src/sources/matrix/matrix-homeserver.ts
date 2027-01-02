import type { Database } from "bun:sqlite";
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { parse } from "yaml";
import { z } from "zod";

import { keptReader } from "../../core/file-read-cache";
import { parseJsonWith } from "../../core/json";
import {
  canDeleteOpenFiles,
  MACHINE_DIR,
  USER_PORT_OFFSET,
} from "../../core/platform";
import { SECRETS } from "../../core/secret";
import type { StoreShape } from "../../core/sqlite";
import {
  openNativeStore,
  readOnlyNativeKept,
  readStoreStamp,
} from "../../core/sqlite";
import type { Picture } from "../shared/contract";
import type { RoomFeatures } from "./matrix-content";
import { chatTakesOf } from "./matrix-content";

// The bridges' local Matrix homeserver (docs/use/bridges.md): its rooms and their features, each bridge's config and
// database, the ghosts a bridge makes, and the one join of a room (`joinRoom`). A bridge's logins are
// `sources/matrix/matrix-login.ts`, the one Matrix send `sources/matrix/matrix-send.ts`; reading the bridges' messages is
// `sources/bridges/bridged.ts`.

/** Each bridge's folder: its config (the provisioning secret), its database (its rooms); and the homeserver's. */
export const BRIDGES = join(MACHINE_DIR, "bridges");
/** The homeserver's name: every user id on it ends `:life.local`. */
export const SERVER = "life.local";
/** His account on the homeserver. */
export const OWNER = `@owner:${SERVER}`;
/** A Matrix user id on the homeserver. */
export const userOn = (localpart: string) => `@${localpart}:${SERVER}`;

/** A bridge bot's word on a message he sent: taken, failed, or (`delivered_to_users`) on the other person's phone. */
export const SEND_STATUS = "com.beeper.message_send_status";

/** A YAML file's content, the one reader of bridge and homeserver configs. */
export const readYaml = (path: string): Record<string, unknown> => {
  const parsed: unknown = parse(readFileSync(path, "utf-8"));
  return typeof parsed === "object" && parsed !== null
    ? Object.fromEntries(Object.entries(parsed))
    : {};
};

const keptYaml = keptReader(readYaml);

/** A bridge's own config (`config.yaml`), the one place its settings are read from (kept until the file changes): never copied. */
export const configOf = (bridge: string, bridges = BRIDGES) =>
  keptYaml(join(bridges, bridge, "config.yaml")) as {
    appservice?: {
      bot?: { username?: string };
      port?: number;
      username_template?: string;
    };
    provisioning?: { shared_secret?: string };
  };
/** The homeserver's address on this Mac. */
export const HOMESERVER_URL = `http://127.0.0.1:${8008 + USER_PORT_OFFSET}`;

const matrixAccountSchema = z.object({
  password: z.string().optional(),
  token: z.string().optional(),
});
const ghostMetadataSchema = z.object({
  username: z.string().optional(),
});
const opt = <T extends z.ZodType>(schema: T) =>
  schema
    .nullable()
    .transform((v) => v ?? undefined)
    .optional();
const roomFeaturesSchema: z.ZodType<RoomFeatures> = z.looseObject({
  allowed_reactions: opt(z.array(z.string())),
  delete: opt(z.number()),
  delete_max_age: opt(z.number()),
  edit: opt(z.number()),
  edit_max_age: opt(z.number()),
  edit_max_count: opt(z.number()),
  file: opt(
    z.record(
      z.string(),
      z.looseObject({
        caption: opt(z.number()),
        max_size: opt(z.number()),
        mime_types: opt(z.record(z.string(), z.number())),
      })
    )
  ),
  formatting: opt(z.record(z.string(), z.number())),
  reaction: opt(z.number()),
  read_receipts: opt(z.boolean()),
  reply: opt(z.number()),
  typing_notifications: opt(z.boolean()),
});
const roomFeaturesEventSchema = z.object({
  content: opt(roomFeaturesSchema),
});
const memberEventSchema = z.object({
  content: opt(z.object({ displayname: opt(z.string()) })),
});
const syncAnswerSchema: z.ZodType<SyncAnswer> = z.looseObject({
  next_batch: z.string(),
  rooms: z
    .looseObject({
      join: z
        .record(
          z.string(),
          z.looseObject({
            ephemeral: z
              .looseObject({
                events: z
                  .array(
                    z.looseObject({
                      content: z.unknown().optional(),
                      type: z.string(),
                    })
                  )
                  .optional(),
              })
              .optional(),
            timeline: z
              .looseObject({
                events: z
                  .array(
                    z.looseObject({
                      event_id: z.string().optional(),
                      type: z.string(),
                    })
                  )
                  .optional(),
              })
              .optional(),
          })
        )
        .optional(),
    })
    .optional(),
});

const keptAccount = keptReader((path): { password?: string; token?: string } =>
  existsSync(path)
    ? parseJsonWith(
        readFileSync(path, "utf-8"),
        matrixAccountSchema,
        "matrix account"
      )
    : {}
);

/** His account on the homeserver as `bun life bridge` saved it (`SECRETS.matrix`, kept until it changes); empty before it is set up. */
export const readOwnerAccount = () => keptAccount(SECRETS.matrix);

/** The homeserver's database. */
export const SYNAPSE = join(BRIDGES, "synapse", "homeserver.db");

/** An `mxc://<server>/<id>` file at the homeserver's own copy (`media_store/local_content/<2>/<2>/<rest>`). */
const MXC =
  /^mxc:\/\/[^/]+\/([A-Za-z0-9_-]{2})([A-Za-z0-9_-]{2})([A-Za-z0-9_-]+)$/;
export const mediaOf = (url: string, synapse = SYNAPSE) => {
  const m = MXC.exec(url);
  return m?.[3] !== undefined && m[3] !== ""
    ? join(
        dirname(synapse),
        "media_store/local_content",
        `${m[1]}`,
        `${m[2]}`,
        m[3]
      )
    : undefined;
};

/** What each read of the homeserver's own database names: the tables and columns its SQL uses (`StoreShape`). */
export const SYNAPSE_ROOMS_SHAPE: StoreShape = { rooms: ["room_id"] };
export const SYNAPSE_INVITE_SHAPE: StoreShape = {
  local_current_membership: ["room_id", "user_id", "membership"],
};
export const SYNAPSE_ROOM_FEATURES_SHAPE: StoreShape = {
  current_state_events: ["room_id", "type", "event_id"],
  event_json: ["event_id", "json"],
};
export const SYNAPSE_ROOM_TAKES_SHAPE: StoreShape = {
  ...SYNAPSE_ROOM_FEATURES_SHAPE,
  ...SYNAPSE_INVITE_SHAPE,
};
export const SYNAPSE_EVENT_AT_SHAPE: StoreShape = {
  events: ["event_id", "origin_server_ts"],
};
export const SYNAPSE_OWN_REACTION_SHAPE: StoreShape = {
  event_relations: [
    "event_id",
    "relates_to_id",
    "relation_type",
    "aggregation_key",
  ],
  events: ["event_id", "room_id", "sender", "type", "stream_ordering"],
  redactions: ["redacts"],
};
export const SYNAPSE_ROOM_PEOPLE_SHAPE: StoreShape = {
  current_state_events: ["room_id", "type", "membership", "state_key"],
};
export const SYNAPSE_MEMBER_NAME_SHAPE: StoreShape = {
  current_state_events: ["room_id", "type", "state_key", "event_id"],
  event_json: ["event_id", "json"],
};
/** A bridge's ghosts' pictures (`ghostPicturesOf`) and its group portals' (`chatPicturesOf`). */
export const BRIDGE_GHOST_PICTURE_SHAPE: StoreShape = {
  ghost: ["id", "avatar_mxc", "metadata"],
};
export const BRIDGE_PORTAL_PICTURE_SHAPE: StoreShape = {
  portal: ["mxid", "room_type", "avatar_mxc"],
};

/**
 * The pictures a bridge's ghosts show (their avatars, kept by the homeserver), from the bridge's own record of each:
 * by Life's senders for its network id (`sendersOf`, by default its localpart, as `bridged.ts` reads a sender) and its
 * username when the bridge keeps one (an export names people by it). Throws when the bridge's database is gone: the
 * caller keeps what it had.
 */
export function ghostPicturesOf(
  bridge: string,
  sendersOf = (id: string) => [localpartOf(id)],
  bridges = BRIDGES,
  synapse = SYNAPSE
): Picture[] {
  const pictures = withBridgeDb(
    bridge,
    (db) =>
      db
        .query<{ id: string; metadata: string | null; url: string }, []>(
          "select id, avatar_mxc as url, metadata from ghost where avatar_mxc like 'mxc://%'"
        )
        .all()
        .flatMap((r) => {
          const file = mediaOf(r.url, synapse);
          if (file === undefined || file === "" || !existsSync(file)) {
            return [];
          }
          const { username } = parseJsonWith(
            r.metadata ?? "{}",
            ghostMetadataSchema,
            "ghost metadata"
          );
          return [
            {
              bytes: readFileSync(file),
              handles: [
                ...sendersOf(r.id),
                ...(username !== undefined && username !== ""
                  ? [username]
                  : []),
              ],
            },
          ];
        }),
    BRIDGE_GHOST_PICTURE_SHAPE,
    bridges
  );
  if (!pictures) {
    throw new Error(`${bridge}: no bridge database`);
  }
  return pictures;
}

/**
 * The pictures a bridge's group chats show (chat pictures): each non-DM portal's avatar the homeserver keeps, by its
 * room, the chat key bridged reads use. A portal's `room_type` tells a group from a DM (a bridge sets a DM's avatar
 * too). None when the bridge isn't on this Mac.
 */
export function chatPicturesOf(
  bridge: string,
  bridges = BRIDGES,
  synapse = SYNAPSE
): Picture[] {
  return (
    withBridgeDb(
      bridge,
      (db) =>
        db
          .query<{ room: string; url: string }, []>(
            "select mxid as room, avatar_mxc as url from portal where mxid is not null and room_type != 'dm' and avatar_mxc like 'mxc://%'"
          )
          .all()
          .flatMap((r) => {
            const file = mediaOf(r.url, synapse);
            return file !== undefined && file !== "" && existsSync(file)
              ? [{ bytes: readFileSync(file), chat: r.room, handles: [] }]
              : [];
          }),
      BRIDGE_PORTAL_PICTURE_SHAPE,
      bridges
    ) ?? []
  );
}

/** The homeserver's database (kept open, `readOnlyNativeKept`) for `read`; none when it isn't on this Mac. */
export function withHomeserver<T>(
  synapse: string,
  read: (hs: Database) => T,
  shape: StoreShape
) {
  const hs = readOnlyNativeKept(synapse, "synapse", shape);
  return hs ? read(hs) : undefined;
}

/** A bridge's own database file, `<bridges>/<bridge>/<bridge>.db`. */
export const bridgeDbFile = (bridge: string, bridges = BRIDGES) =>
  join(bridges, bridge, `${bridge}.db`);

/**
 * A bridge's own database (`bridgeDbFile`) for `read`; none when the bridge isn't here. Kept open (`readOnlyNativeKept`)
 * only where `canDeleteOpenFiles`: elsewhere every process of Life that ever read it would block the bridge's removal.
 */
export function withBridgeDb<T>(
  bridge: string,
  read: (db: Database) => T,
  shape: StoreShape,
  bridges = BRIDGES,
  isKept = canDeleteOpenFiles
) {
  if (!isKept) {
    const file = bridgeDbFile(bridge, bridges);
    if (!existsSync(file)) {
      return undefined;
    }
    const opened = openNativeStore(file, `bridge:${bridge}`, shape);
    try {
      return read(opened);
    } finally {
      opened.close();
    }
  }
  const db = readOnlyNativeKept(
    bridgeDbFile(bridge, bridges),
    `bridge:${bridge}`,
    shape
  );
  return db ? read(db) : undefined;
}

/**
 * A bridge's database as a stamp (`readStoreStamp`), for what is kept until it moves. That keeps the file open, so where
 * one can't be deleted (`withBridgeDb`) nothing is opened and the stamp moves each second: a chat list asks once per chat.
 */
export const bridgeStampOf = (
  bridge: string,
  bridges = BRIDGES,
  isKept = canDeleteOpenFiles
) =>
  isKept
    ? readStoreStamp(bridgeDbFile(bridge, bridges))
    : String(Math.floor(performance.now() / 1000));

/**
 * The rooms on Life's homeserver (a room's id has no server part since room version 12, so only the homeserver can say
 * which are its own). A homeserver made again (Life moved to another computer) has none of the earlier ones (`roomsNowOf`). One read per call, never per event.
 */
export function readHomeserverRooms(synapse = SYNAPSE) {
  return (
    withHomeserver(
      synapse,
      (hs) =>
        hs
          .query<{ room: string }, []>("select room_id as room from rooms")
          .all()
          .map((r) => r.room),
      SYNAPSE_ROOMS_SHAPE
    ) ?? []
  );
}

/** The Matrix user of the bridge's own bot; none while its config can't be read. */
export function botOf(bridge: string) {
  try {
    const name = configOf(bridge).appservice?.bot?.username;
    return name === undefined ? undefined : userOn(name);
  } catch {
    return undefined;
  }
}

/**
 * `chat` when it is a room on Life's homeserver that `bridge` belongs to (its bot or a ghost of its template is a
 * joined member); none when the bridge is not configured or has no member in that room.
 */
export function bridgeRoomOf(bridge: string, chat: string, synapse = SYNAPSE) {
  if (!existsSync(join(BRIDGES, bridge, "config.yaml"))) {
    return undefined;
  }
  const bot = botOf(bridge);
  const prefix = ghostOf(bridge, "").slice(0, -`:${SERVER}`.length);
  return withHomeserver(
    synapse,
    (hs) =>
      hs
        .query<{ room: string }, [string, string, number, string]>(
          `select room_id as room from current_state_events
            where room_id = ? and type = 'm.room.member' and membership = 'join'
              and (state_key = ? or substr(state_key, 1, ?) = ?)
            limit 1`
        )
        .get(chat, bot ?? "", prefix.length, prefix),
    SYNAPSE_ROOM_PEOPLE_SHAPE
  )?.room;
}

/**
 * The rooms `user` is invited to and has not joined, from the homeserver's own memberships (`local_current_membership`),
 * so an invite older than any `/sync` position is still one; none without the homeserver.
 */
export function readInvitedRooms(user: string, synapse = SYNAPSE) {
  return (
    withHomeserver(
      synapse,
      (hs) =>
        hs
          .query<{ room: string }, [string]>(
            "select room_id as room from local_current_membership where user_id = ? and membership = 'invite'"
          )
          .all(user)
          .map((r) => r.room),
      SYNAPSE_INVITE_SHAPE
    ) ?? []
  );
}

/**
 * What the bridge says the room takes: the content of its `com.beeper.room_features` state event, none when it never
 * sent one (a room not opened yet). Read from the homeserver, never from a table of ours.
 */
export function roomFeaturesOf(room: string, synapse = SYNAPSE) {
  return withHomeserver(
    synapse,
    (hs) => featuresIn(hs, room),
    SYNAPSE_ROOM_FEATURES_SHAPE
  );
}

/** A room's `com.beeper.room_features` content in an open homeserver database (`roomFeaturesOf`). */
function featuresIn(hs: Database, room: string) {
  const row = hs
    .query<{ json: string }, [string]>(
      `select j.json from current_state_events c join event_json j on j.event_id = c.event_id
          where c.room_id = ? and c.type = 'com.beeper.room_features' limit 1`
    )
    .get(room);
  return row
    ? parseJsonWith(row.json, roomFeaturesEventSchema, "room features event")
        .content
    : undefined;
}

/**
 * What a room takes now (`chatTakesOf`) from one read of the homeserver: its features, and whether his account joined it
 * (`local_current_membership`), which his typing and read receipts need. Synchronous, over the kept-open store: a
 * send path's `takes` is read per chat row.
 */
export function roomTakesOf(room: string, synapse = SYNAPSE) {
  const read = withHomeserver(
    synapse,
    (hs) => ({
      features: featuresIn(hs, room),
      isJoined:
        hs
          .query<{ n: number }, [string, string]>(
            "select count(*) as n from local_current_membership where room_id = ? and user_id = ? and membership = 'join'"
          )
          .get(room, OWNER)?.n === 1,
    }),
    SYNAPSE_ROOM_TAKES_SHAPE
  );
  return chatTakesOf(read?.features, read?.isJoined);
}

/** When the homeserver took event `event` (its `origin_server_ts`), as an ISO instant; none when it holds no such event. */
export function eventAtOf(event: string, synapse = SYNAPSE) {
  const ts = withHomeserver(
    synapse,
    (hs) =>
      hs
        .query<{ ts: number }, [string]>(
          "select origin_server_ts as ts from events where event_id = ?"
        )
        .get(event)?.ts,
    SYNAPSE_EVENT_AT_SHAPE
  );
  return ts === undefined ? undefined : new Date(ts).toISOString();
}

/**
 * His own chat reaction `key` on event `target` in `room` that no redaction took back, sent by one of `senders` (his
 * account, or a ghost of one of his logins when he reacted in the network's own app): its event and sender, none when
 * there is none.
 */
export function ownReactionOf(
  room: string,
  target: string,
  key: string,
  senders: string[],
  synapse = SYNAPSE
) {
  return withHomeserver(
    synapse,
    (hs) =>
      hs
        .query<
          { id: string; sender: string },
          [string, string, string, string]
        >(
          `select e.event_id as id, e.sender from event_relations r join events e on e.event_id = r.event_id
            where r.relates_to_id = ? and r.relation_type = 'm.annotation' and r.aggregation_key = ?
              and e.room_id = ? and e.sender in (select value from json_each(?)) and e.type = 'm.reaction'
              and not exists (select 1 from redactions x where x.redacts = e.event_id)
            order by e.stream_ordering desc limit 1`
        )
        .get(target, key, room, JSON.stringify(senders)),
    SYNAPSE_OWN_REACTION_SHAPE
  );
}

/**
 * How many people a bridged room holds, him included: its joined ghosts (`ghost`, the bridge's ghost of an empty
 * localpart, gives their common start), so neither his Matrix account nor the bridge's bot counts; none without the
 * homeserver.
 */
export function roomPeopleOf(room: string, ghost: string, synapse = SYNAPSE) {
  const prefix = ghost.slice(0, -`:${SERVER}`.length);
  return withHomeserver(
    synapse,
    (hs) =>
      hs
        .query<{ n: number }, [string, number, string]>(
          `select count(*) as n from current_state_events
            where room_id = ? and type = 'm.room.member' and membership = 'join' and substr(state_key, 1, ?) = ?`
        )
        .get(room, prefix.length, prefix)?.n,
    SYNAPSE_ROOM_PEOPLE_SHAPE
  );
}

/**
 * A Matrix user id's localpart as a bridge writes it from a network id (mautrix's `EncodeUserLocalpart`): lowercase,
 * digits and `-./` kept, an uppercase letter as `_` and itself lowercased, `_` doubled, anything else `=` and its hex.
 */
const KEPT = /[a-z0-9\-./]/;
const UPPER = /[A-Z]/;
export const localpartOf = (id: string) =>
  Array.from(id)
    .map((c) => {
      if (KEPT.test(c)) {
        return c;
      }
      if (UPPER.test(c)) {
        return `_${c.toLowerCase()}`;
      }
      return c === "_"
        ? "__"
        : [...new TextEncoder().encode(c)]
            .map((b) => `=${b.toString(16).padStart(2, "0")}`)
            .join("");
    })
    .join("");

/** The Matrix user a bridge makes for a network user whose id's localpart is `localpart` (its `username_template`, from its own config). */
export const ghostOf = (bridge: string, localpart: string) =>
  userOn(
    (
      configOf(bridge).appservice?.username_template ?? `${bridge}_{{.}}`
    ).replace("{{.}}", localpart)
  );

/** A hung bridge fails a call after 10 s. */
export const CALL_MS = 10_000;

/** A refusal `matrixCall` threw before the homeserver stored anything: a 4xx. A 5xx may come after it stored the event. */
export const REFUSED = /^4\d\d /;

/** A call to the homeserver or a bridge as `auth`; throws `<status> <error>`, its `errcode` as the cause, when it refuses or answers nothing readable. */
export async function matrixCall(
  url: string,
  auth: string,
  init: RequestInit = {}
): Promise<Record<string, unknown>> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(CALL_MS),
    ...init,
    headers: {
      Authorization: `Bearer ${auth}`,
      "Content-Type": "application/json",
    },
  });
  let body: unknown;
  try {
    body = await res.json();
  } catch {
    // Unreadable: failed.
  }
  const obj =
    typeof body === "object" && body !== null && !Array.isArray(body)
      ? Object.fromEntries(Object.entries(body))
      : undefined;
  if (!(res.ok && obj !== undefined)) {
    const errcode: unknown = obj?.errcode;
    const errText =
      typeof obj?.error === "string" && obj.error !== ""
        ? obj.error
        : typeof errcode === "string" && errcode !== ""
          ? errcode
          : url;
    throw new Error(`${res.status} ${errText}`, {
      cause: errcode,
    });
  }
  return obj;
}

/**
 * Joins `room` as him (his `token` on the homeserver at `homeserver`): he is only invited to most rooms the bridges
 * made, and joining is the same call whether or not he is in. The one join (`scripts/gates/imports.test.ts`).
 */
export const joinRoom = (
  room: string,
  { homeserver, token }: { homeserver: string; token: string }
) =>
  matrixCall(
    `${homeserver}/_matrix/client/v3/join/${encodeURIComponent(room)}`,
    token,
    { body: "{}", method: "POST" }
  );

/** What `/sync` answers that `chat-sync` reads: per joined room its typing and receipts and whether its timeline moved. */
export interface SyncAnswer {
  next_batch: string;
  rooms?: {
    join?: Record<
      string,
      {
        ephemeral?: { events?: { content?: unknown; type: string }[] };
        timeline?: { events?: { event_id?: string; type?: string }[] };
      }
    >;
  };
}

/** Typing and receipts, and at most one timeline event per room (enough to know it moved); no state, presence or account data. */
const SYNC_FILTER = JSON.stringify({
  account_data: { types: [] },
  presence: { types: [] },
  room: {
    account_data: { types: [] },
    ephemeral: { types: ["m.typing", "m.receipt"] },
    state: { types: [] },
    timeline: { limit: 1 },
  },
});

/** How long `/sync` holds when nothing happens. */
export const SYNC_HOLD_MS = 30_000;

/**
 * One `/sync` long poll as him, from `since` (none: an initial sync), held up to `SYNC_HOLD_MS`. The one `/sync`
 * (`scripts/gates/imports.test.ts`); `chat-sync` alone calls it.
 */
export const readSync = async (
  since: string | undefined,
  { homeserver, token }: { homeserver: string; token: string }
): Promise<SyncAnswer> =>
  syncAnswerSchema.parse(
    await matrixCall(
      `${homeserver}/_matrix/client/v3/sync?${new URLSearchParams({
        filter: SYNC_FILTER,
        timeout: String(SYNC_HOLD_MS),
        ...(since !== undefined && since !== "" ? { since } : {}),
      })}`,
      token,
      { signal: AbortSignal.timeout(SYNC_HOLD_MS + CALL_MS) }
    )
  );

/** The names `users` show in `room` (their member event's `displayname`, else the id's localpart), in their order. */
export function memberNamesOf(
  room: string,
  users: readonly string[],
  synapse = SYNAPSE
) {
  const shown =
    withHomeserver(
      synapse,
      (hs) => {
        const read = hs.query<{ json: string }, [string, string]>(
          `select j.json from current_state_events c join event_json j on j.event_id = c.event_id
          where c.room_id = ? and c.type = 'm.room.member' and c.state_key = ? limit 1`
        );
        return new Map(
          users.map((u) => {
            const row = read.get(room, u);
            const name = row
              ? parseJsonWith(row.json, memberEventSchema, "room member event")
                  .content?.displayname
              : undefined;
            return [u, name];
          })
        );
      },
      SYNAPSE_MEMBER_NAME_SHAPE
    ) ?? new Map<string, string | undefined>();
  return users.map((u) => {
    const name = shown.get(u);
    if (name !== undefined && name !== "") {
      return name;
    }
    const local = u.slice(1).split(":")[0];
    return local !== undefined && local !== "" ? local : u;
  });
}
