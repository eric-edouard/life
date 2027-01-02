import { clock, MIN } from "../../core/clock";
import {
  mayHaveGone,
  mayHaveHappened,
  notDoneLower,
  notSent,
  Refused,
} from "../../core/refused";
import type { StoreShape } from "../../core/sqlite";
import { thrownErrorOf } from "../../core/thrown-error";
import type { Outgoing, SendPath } from "../shared/chat-contract";
import { laterPartFailed, windowProblemOf } from "../shared/chat-takes";
import { fileWaitMs } from "../shared/file-wait";
import { syntaxOfChannel } from "../shared/format-message";
import type { RoomFeatures } from "./matrix-content";
import {
  chatTakesOf,
  contentOf,
  editContentOf,
  featureProblemOf,
  partsOf,
} from "./matrix-content";
import {
  botOf,
  BRIDGES,
  CALL_MS,
  eventAtOf,
  ghostOf,
  HOMESERVER_URL,
  joinRoom,
  localpartOf,
  matrixCall,
  OWNER,
  ownReactionOf,
  REFUSED,
  readOwnerAccount,
  roomFeaturesOf,
  roomPeopleOf,
  roomTakesOf,
  SYNAPSE,
  withBridgeDb,
  withHomeserver,
} from "./matrix-homeserver";
import {
  isBridgeAdded,
  loginIdsOf,
  provision,
  readBlock,
} from "./matrix-login";
import { deleteLineOf, redactMatrixEvent } from "./matrix-redact";

// The one Matrix send into a bridged chat (`matrixSend`): a card's draft, an edit of his message, and his chat acts
// (removing his reaction, a read receipt, typing, an unsend).

/** The bridge's own record of a message it bridged, by its Matrix event. */
/** What a send's confirmations read of the bridge's and the homeserver's databases (`StoreShape`). */
export const BRIDGE_MESSAGE_SHAPE: StoreShape = { message: ["mxid"] };
export const BRIDGE_REACTION_SHAPE: StoreShape = { reaction: ["mxid"] };
export const BRIDGE_EDIT_COUNT_SHAPE: StoreShape = {
  message: ["mxid", "edit_count"],
};
export const SYNAPSE_EVENT_ORDER_SHAPE: StoreShape = {
  events: ["event_id", "room_id", "stream_ordering"],
};
export const SYNAPSE_BRIDGE_ANSWER_SHAPE: StoreShape = {
  event_json: ["event_id", "json"],
  events: ["event_id", "room_id", "type", "sender", "stream_ordering"],
};
/** The notice a bridge answers an event it couldn't send with, when that failure asks for one (mautrix's `ToNoticeEvent`, `SendNotice`): whether it is certain, and why. */
const FAILED_NOTICE =
  /^\u26A0\uFE0F Your \w+ (?<how>was not|may not have been) bridged: (?<why>.+)$/su;
const MESSAGE_OF = "select 1 from message where mxid = ?";
/** A file's upload to the homeserver, on this machine: 60 s, then its size at 10 MB/s, a slow disk's. */
const uploadWaitOf = (size: number) => 60_000 + Math.ceil(size / 10_000);
/** How often a wait asks the bridge whether it still works, and after how many blocks in a row it ends. */
const BLOCK_MS = MIN;
const BLOCKS_TO_END = 3;

/** Where a send reaches, and how long it waits: only a test changes it (a send with a file waits 60 s, then its size's own time, `fileWaitMs`; else 20 s). */
interface SendAt {
  blockMs: number;
  bridges: string;
  confirmMs: number;
  homeserver: string;
  synapse: string;
  token?: string;
}

/**
 * Sends `d` as him into `room` through `bridge`, once per `txn`: joins, uploads its files, then puts each of its parts
 * (`partsOf`) in order, each waited for until the bridge's own record of it (`message`, or `reaction` for a reaction);
 * their events, once the bridge confirmed each. `target` is the event replied or reacted to, `users` the Matrix users
 * mentioned: both only on the first part.
 */
async function sendEvent(
  bridge: string,
  room: string,
  d: Outgoing,
  ctx: { features?: RoomFeatures; target?: string; users: string[] },
  txn: string,
  at: SendAt,
  onHanded?: (event: string, isLast: boolean) => void,
  onBody?: (body: string) => void
) {
  if (at.token === undefined || at.token === "") {
    throw notSent("the homeserver holds no account of his");
  }
  const authedAt: SendAt & { token: string } = { ...at, token: at.token };
  const id = encodeURIComponent(room);
  await joinRoom(room, {
    homeserver: authedAt.homeserver,
    token: authedAt.token,
  }).catch((e: unknown) => {
    throw notSent(`${bridge} room not joined: ${thrownErrorOf(e).message}`);
  });
  // Uploads alone send nothing: whatever fails there, nothing went.
  const mxcs: string[] = [];
  for (const file of d.files ?? []) {
    mxcs.push(await upload(file, authedAt));
  }
  const parts = partsOf(d);
  const events: string[] = [];
  const syntax = syntaxOfChannel(bridge);
  for (const [i, part] of parts.entries()) {
    const content = contentOf(part, {
      ...(i === 0 ? ctx : { users: [] }),
      features: ctx.features,
      mxc: mxcs[i],
      syntax,
    });
    if (
      i === 0 &&
      typeof part.text === "string" &&
      part.text.length > 0 &&
      "body" in content &&
      typeof content.body === "string"
    ) {
      onBody?.(content.body);
    }
    const event = await putEvent(bridge, id, part, content, {
      at: authedAt,
      onHanded: (e) => onHanded?.(e, i === parts.length - 1),
      txn: i === 0 ? txn : `${txn}.f${i}`,
    }).catch((e: unknown) => {
      throw i === 0
        ? e
        : laterPartFailed(thrownErrorOf(e), events, parts.length);
    });
    events.push(event);
  }
  return events;
}

/** Puts one event of a draft (`part`, as `content`) once per `txn`, tells `onHanded` its event once the homeserver took it, and waits for the bridge to confirm it: its event id. */
/** A send's call failed: refused, nothing went (`not sent:`); else it may have gone. */
const throwSendFailure = (e: Error): never => {
  throw REFUSED.test(e.message)
    ? notSent(`the homeserver refused it: ${e.message}`)
    : mayHaveGone(`the homeserver didn't answer (${e.message}): read the chat`);
};

/**
 * What the bridge's own bot says in the room of `event` it couldn't send, as the send's error: its `notice`, with whether
 * that is certain; or only its failed `status`, which many failures come with alone (all of Telegram's, most of LINE's)
 * and which is written first. Nobody else's words count.
 */
function bridgeFailureOf(bridge: string, event: string, synapse: string) {
  const bot = botOf(bridge);
  const answers =
    bot === undefined
      ? undefined
      : withHomeserver(
          synapse,
          (hs) =>
            hs
              .query<
                { body: string | null; status: string | null },
                [string, string, string, string]
              >(
                `select coalesce(json_extract(j.json, '$.content.body'), json_extract(j.json, '$.content.message')) as body,
                      json_extract(j.json, '$.content.status') as status
                 from events sent join events e on e.room_id = sent.room_id and e.stream_ordering > sent.stream_ordering
                 join event_json j on j.event_id = e.event_id
                where sent.event_id = ? and e.sender = ?
                  and ((e.type = 'm.room.message' and json_extract(j.json, '$.content.msgtype') = 'm.notice'
                        and json_extract(j.json, '$.content."m.relates_to"."m.in_reply_to".event_id') = ?)
                    or (e.type = 'com.beeper.message_send_status'
                        and json_extract(j.json, '$.content."m.relates_to".event_id') = ?))`
              )
              .all(event, bot, event, event),
          SYNAPSE_BRIDGE_ANSWER_SHAPE
        );
  let status: Error | undefined;
  for (const answer of answers ?? []) {
    const { how, why } = FAILED_NOTICE.exec(answer.body ?? "")?.groups ?? {};
    if (how !== undefined) {
      const notice =
        how === "was not"
          ? notSent(`the ${bridge} bridge couldn't send it: ${why}`)
          : mayHaveGone(
              `the ${bridge} bridge isn't sure it went (${why}): read the chat`
            );
      return { notice };
    }
    if (answer.status?.startsWith("FAIL_") === true) {
      status = mayHaveGone(
        `the ${bridge} bridge says it failed (${answer.body ?? "no reason given"}): read the chat`
      );
    }
  }
  return { status };
}

async function putEvent(
  bridge: string,
  room: string,
  part: Outgoing,
  content: ReturnType<typeof contentOf>,
  {
    at,
    onHanded,
    txn,
  }: {
    at: SendAt & { token: string };
    onHanded?: (event: string) => void;
    txn: string;
  }
) {
  const isReaction = part.reaction !== undefined && part.reaction !== "";
  const sent = await matrixCall(
    `${at.homeserver}/_matrix/client/v3/rooms/${room}/send/${isReaction ? "m.reaction" : "m.room.message"}/${encodeURIComponent(txn)}`,
    at.token,
    { body: JSON.stringify(content), method: "PUT" }
  ).catch(throwSendFailure);
  const event = String(sent.event_id);
  onHanded?.(event);
  const confirmed = () =>
    withBridgeDb(
      bridge,
      (db) =>
        db
          .query<unknown, [string]>(
            `select 1 from ${isReaction ? "reaction" : "message"} where mxid = ?`
          )
          .get(event),
      isReaction ? BRIDGE_REACTION_SHAPE : BRIDGE_MESSAGE_SHAPE,
      at.bridges
    );
  const waitMs = confirmWaitOf(at, part);
  let hasFailedStatus = false;
  const isSettled = () => {
    if ((confirmed() ?? null) !== null) {
      return true;
    }
    const { notice, status } = bridgeFailureOf(bridge, event, at.synapse);
    // The bridge writes its status first: one more look for the notice that may say why.
    const failure = notice ?? (hasFailedStatus ? status : undefined);
    if (failure) {
      throw failure;
    }
    hasFailedStatus = status !== undefined;
    return false;
  };
  const end = performance.now() + waitMs;
  let blocks = 0;
  while (performance.now() < end) {
    const until = Math.min(at.blockMs, end - performance.now());
    if (await confirmedWithin(until, isSettled)) {
      return event;
    }
    const block = performance.now() < end ? await readBlock(bridge) : undefined;
    blocks = block === undefined ? 0 : blocks + 1;
    if (block !== undefined && blocks === BLOCKS_TO_END) {
      throw mayHaveGone(
        `the homeserver took it (${event}) but ${block}: read the chat`
      );
    }
  }
  throw mayHaveGone(
    `the homeserver took it (${event}) but the ${bridge} bridge didn't confirm it: read the chat`
  );
}

/** How long the bridge is given to confirm `part`: it says so only once the network has the file. */
const confirmWaitOf = (at: SendAt, part: Outgoing) =>
  fileWaitMs(at.confirmMs, part.files?.[0]?.size ?? 0);

/** Puts a file in the homeserver's media store, from disk: its `mxc://` address. */
async function upload(
  file: NonNullable<Outgoing["files"]>[number],
  at: SendAt
) {
  const res = await fetch(
    `${at.homeserver}/_matrix/media/v3/upload?filename=${encodeURIComponent(file.name)}`,
    {
      body: Bun.file(file.path),
      headers: {
        Authorization: `Bearer ${at.token}`,
        "Content-Type": file.mime,
      },
      method: "POST",
      signal: AbortSignal.timeout(uploadWaitOf(file.size)),
    }
  ).catch((e: unknown) => {
    throw notSent(`the file didn't upload: ${thrownErrorOf(e).message}`);
  });
  const raw: unknown = await res.json().catch(() => ({}));
  const contentUri =
    typeof raw === "object" &&
    raw !== null &&
    "content_uri" in raw &&
    typeof raw.content_uri === "string"
      ? raw.content_uri
      : "";
  if (!res.ok || contentUri === "") {
    throw notSent(`the homeserver refused the file: ${res.status}`);
  }
  return contentUri;
}

/** A network's mappings between Life's ids and the bridge's (the defaults are a bridged network's own, `bridged.ts`), and `at`, which only a test sets. */
interface SendOptions {
  at?: Partial<SendAt>;
  /** The Matrix event a message id of Life's names in `chat`, as the bridge holds it; none when it holds none. */
  eventOf?: (
    chat: string,
    id: string,
    bridges: string,
    synapse: string
  ) => string | undefined;
  /** The Matrix user a sender, as Life's events name them, is on the bridge; none for one it can't name. */
  ghostOf?: (sender: string) => string | undefined;
  /** The chat's id the bridge opens a new 1:1 chat by, for a network that has one: asking the bridge to open a chat asks the network whether the handle has an account. */
  handleOf?: (chat: string) => string | undefined;
  /** Life's id for a message the bridge confirmed (`bridges` and `synapse` as `eventOf`), as `read` gives it later; the Matrix event where Life has none. */
  idOf?: (
    chat: string,
    event: string,
    bridges: string,
    synapse: string
  ) => string;
  /** A chat's indexed room, or none when the bridge holds no room for it. */
  roomOf: (chat: string) => string | undefined;
}

const NUMBER = /^\d+$/;

/**
 * The Matrix event of a bridged message's id of Life's, `<bridge>:<room>/<number>`: the number is the homeserver's own
 * order of the event (`bridged.ts` copies it as the archive's id), and the bridge's own record must hold the event.
 */
function ownEventOf(
  bridge: string,
  chat: string,
  id: string,
  bridges: string,
  synapse: string
) {
  const prefix = `${bridge}:${chat}/`;
  const stream = id.startsWith(prefix) ? id.slice(prefix.length) : "";
  if (!NUMBER.test(stream)) {
    return undefined;
  }
  const event = withHomeserver(
    synapse,
    (hs) =>
      hs
        .query<{ id: string }, [string, number]>(
          "select event_id as id from events where room_id = ? and stream_ordering = ?"
        )
        .get(chat, Number(stream))?.id,
    SYNAPSE_EVENT_ORDER_SHAPE
  );
  if (event === undefined || event === "") {
    return undefined;
  }
  const hasMessage = withBridgeDb(
    bridge,
    (db) => db.query<unknown, [string]>(MESSAGE_OF).get(event) !== null,
    BRIDGE_MESSAGE_SHAPE,
    bridges
  );
  return hasMessage === true ? event : undefined;
}

/** Life's id for the message the bridge sent as Matrix event `event` (the reverse of `ownEventOf`); the event when the homeserver doesn't hold it. */
function ownIdOf(bridge: string, chat: string, event: string, synapse: string) {
  const stream = withHomeserver(
    synapse,
    (hs) =>
      hs
        .query<{ n: number }, [string]>(
          "select stream_ordering as n from events where event_id = ?"
        )
        .get(event)?.n,
    SYNAPSE_EVENT_ORDER_SHAPE
  );
  return stream === undefined ? event : `${bridge}:${chat}/${stream}`;
}

/** How many times the bridge has edited the message it sent as `event` (mautrix's `message.edit_count`); none when it holds none. */
const editCountOf = (bridge: string, event: string, bridges: string) =>
  withBridgeDb(
    bridge,
    (db) =>
      db
        .query<{ n: number }, [string]>(
          "select edit_count as n from message where mxid = ?"
        )
        .get(event)?.n,
    BRIDGE_EDIT_COUNT_SHAPE,
    bridges
  );

/** A chat act's call as him (`matrixCall`), its failure worded: a refusal did nothing (`not done:`), else it may have happened. */
const actCall = (url: string, token: string, init: RequestInit) =>
  matrixCall(url, token, init).catch((e: unknown) => {
    const { message } = thrownErrorOf(e);
    throw REFUSED.test(message)
      ? notDoneLower(`the homeserver refused it: ${message}`)
      : mayHaveHappened(
          `the homeserver didn't answer (${message}): read the chat`
        );
  });

/** Polls `isDone` every 500 ms for up to `ms`: whether it came true. */
async function confirmedWithin(ms: number, isDone: () => boolean) {
  const end = performance.now() + ms;
  while (performance.now() < end) {
    if (isDone()) {
      return true;
    }
    await Bun.sleep(500);
  }
  return isDone();
}

/**
 * A network's send path through its bridge, the one Matrix send (`scripts/gates/imports.test.ts`): text, a file, a reply, a
 * reaction, mentions, as each room's own `com.beeper.room_features` allows (`roomFeaturesOf`).
 * A send of text or a small file ends within about 3 minutes (a chat opened, a join and a put of 10 s, an upload of 60 s,
 * a confirmation of 60 s); a large file gets longer (`fileWaitMs`), and one the bridge says failed, or whose bridge stays stopped or signed out, ends then.
 */
export function matrixSend(
  bridge: string,
  {
    at = {},
    eventOf = (chat, id, bridges, synapse) =>
      ownEventOf(bridge, chat, id, bridges, synapse),
    ghostOf: userOf = (sender) => ghostOf(bridge, sender),
    handleOf,
    idOf = (chat, event, _bridges, synapse) =>
      ownIdOf(bridge, chat, event, synapse),
    roomOf,
  }: SendOptions
): SendPath {
  const handle = (chat: string) => encodeURIComponent(handleOf?.(chat) ?? "");
  const where = (d?: Outgoing): SendAt => ({
    blockMs: BLOCK_MS,
    bridges: BRIDGES,
    confirmMs: d?.files ? 60_000 : 20_000,
    homeserver: HOMESERVER_URL,
    synapse: SYNAPSE,
    ...readOwnerAccount(),
    ...at,
  });
  /** What the draft names on the bridge: its target event and its mentioned users, or why it can't. */
  const namedBy = (d: Outgoing, { bridges, synapse }: SendAt) => {
    const hasOnMessage = d.onMessage !== undefined && d.onMessage !== "";
    const target = hasOnMessage
      ? eventOf(d.chat, d.onMessage ?? "", bridges, synapse)
      : undefined;
    if (hasOnMessage && (target === undefined || target === "")) {
      return "that message isn't one this chat's bridge holds";
    }
    const users: string[] = [];
    for (const m of d.mentions ?? []) {
      const u = userOf(m.sender);
      if (u === undefined || u === "") {
        return "a sender it can't mention is named";
      }
      users.push(u);
    }
    return {
      target: target !== undefined && target !== "" ? target : undefined,
      users,
    };
  };
  const featuresOf = (chat: string) => {
    const room = roomOf(chat);
    return room !== undefined && room !== ""
      ? roomFeaturesOf(room, where().synapse)
      : undefined;
  };
  /** A chat act's room, his token and the event of his message `id` (when given), or `not done:` (`not sent:` for an edit) why not. */
  const actAt = (chat: string, id?: string, refuse = notDoneLower) => {
    const w = where();
    const room = roomOf(chat);
    if (room === undefined || room === "") {
      throw refuse(`${bridge} has no bridged room for this chat`);
    }
    if (w.token === undefined || w.token === "") {
      throw refuse("the homeserver holds no account of his");
    }
    const hasId = id !== undefined && id !== "";
    const event = hasId ? eventOf(chat, id, w.bridges, w.synapse) : undefined;
    if (hasId && (event === undefined || event === "")) {
      throw refuse("that message isn't one this chat's bridge holds");
    }
    return {
      event: event ?? "",
      path: `${w.homeserver}/_matrix/client/v3/rooms/${encodeURIComponent(room)}`,
      room,
      token: w.token,
      w,
    };
  };
  return {
    block: async () =>
      isBridgeAdded(bridge)
        ? await readBlock(bridge)
        : `the ${bridge} bridge isn't on this Mac`,
    // One m.replace on his event, within the room's edit window, confirmed once the bridge counts the edit.
    edit: async (chat, id, text, options) => {
      const { event, path, token, w } = actAt(chat, id, notSent);
      const edits = editCountOf(bridge, event, w.bridges);
      const sentAt = eventAtOf(event, w.synapse);
      const liveFeatures = featuresOf(chat);
      const problem =
        edits === undefined || sentAt === undefined
          ? "the bridge holds no record of that message"
          : windowProblemOf(
              chatTakesOf(liveFeatures),
              "edit",
              sentAt,
              clock(),
              edits
            );
      if (problem !== undefined && problem !== "") {
        throw notSent(problem);
      }
      const built = editContentOf(text, event, {
        features: liveFeatures,
        formatting: options?.formatting,
        preserveLiteral: options?.preserveLiteral ?? true,
        syntax: syntaxOfChannel(bridge),
      });
      options?.onBody?.(built.body);
      // One txn per edit and text: the homeserver answers a repeated txn with the earlier event and sends nothing new.
      const txn = `edit-${edits}-${event}-${Bun.hash(text).toString(36)}`;
      await matrixCall(
        `${path}/send/m.room.message/${encodeURIComponent(txn)}`,
        token,
        {
          body: JSON.stringify(built.event),
          method: "PUT",
        }
      ).catch(throwSendFailure);
      const isCounted = () =>
        (editCountOf(bridge, event, w.bridges) ?? 0) > (edits ?? 0);
      if (!(await confirmedWithin(w.confirmMs, isCounted))) {
        throw mayHaveGone(
          `the ${bridge} bridge didn't confirm the edit: read the chat`
        );
      }
    },
    holds: (chats) =>
      chats.filter((c) => {
        const room = roomOf(c);
        return room !== undefined && room !== "";
      }),
    // Join, each upload, then each part's put and the bridge's confirmation.
    limitMs: (d) =>
      CALL_MS +
      (d.files ?? []).reduce((ms, f) => ms + uploadWaitOf(f.size), 0) +
      partsOf(d).reduce(
        (ms, part) => ms + CALL_MS + confirmWaitOf(where(d), part),
        0
      ),
    markRead: async (chat, id) => {
      const { event, path, token } = actAt(chat, id);
      await actCall(
        `${path}/receipt/m.read/${encodeURIComponent(event)}`,
        token,
        { body: "{}", method: "POST" }
      );
    },
    messageIdOf: (chat, id) => {
      const w = where();
      return id.startsWith("$") ? idOf(chat, id, w.bridges, w.synapse) : id;
    },
    opens: handleOf
      ? async (chat) => {
          const h = handleOf(chat);
          if (h === undefined || h === "") {
            return undefined;
          }
          try {
            const who = await provision(
              bridge,
              `resolve_identifier/${handle(chat)}`
            );
            return typeof who.name === "string" ? who.name : h;
          } catch (e) {
            // The bridge's answer for a handle the network has no account for.
            if (thrownErrorOf(e).message.startsWith("404 ")) {
              return undefined;
            }
            throw e;
          }
        }
      : undefined,
    people: (chat) => {
      const room = roomOf(chat);
      return room !== undefined && room !== ""
        ? roomPeopleOf(room, ghostOf(bridge, ""), where().synapse)
        : undefined;
    },
    refusal: (d) => {
      const named = namedBy(d, where(d));
      return Promise.resolve(
        featureProblemOf(d, featuresOf(d.chat)) ??
          (typeof named === "string" ? named : undefined)
      );
    },
    send: async (d, txn, onHanded, onBody) => {
      const w = where(d);
      const named = namedBy(d, w);
      if (typeof named === "string") {
        throw notSent(named);
      }
      let room = roomOf(d.chat);
      const openHandle = handleOf?.(d.chat);
      if (
        (room === undefined || room === "") &&
        openHandle !== undefined &&
        openHandle !== ""
      ) {
        const created = await provision(bridge, `create_dm/${handle(d.chat)}`, {
          body: "{}",
          method: "POST",
        }).catch((e: unknown) => {
          throw notSent(
            `${bridge} chat not opened: ${thrownErrorOf(e).message}`
          );
        });
        room =
          typeof created.dm_room_mxid === "string"
            ? created.dm_room_mxid
            : undefined;
      }
      if (room === undefined || room === "") {
        throw notSent(`${bridge} holds no room for this chat`);
      }
      const liveFeatures = roomFeaturesOf(room, w.synapse);
      // Life's own ids, as `unsend` takes them back, a half-sent draft's too (a reaction's stay the network's).
      const ids = (es: string[]) =>
        d.reaction !== undefined && d.reaction !== ""
          ? es
          : es.map((e) => idOf(d.chat, e, w.bridges, w.synapse));
      // Each event names its card on his chat page as soon as the homeserver took it: the room shows it from then on,
      // while the bridge's confirmation can take seconds more.
      const sent = sendEvent(
        bridge,
        room,
        d,
        { ...named, features: liveFeatures },
        txn,
        w,
        (e, isLast) => onHanded?.(ids([e]), isLast),
        onBody
      );
      return await sent.then(ids, (e: unknown) => {
        const err = thrownErrorOf(e) as Error & { sentIds?: string[] };
        throw Object.assign(err, err.sentIds && { sentIds: ids(err.sentIds) });
      });
    },
    takes: (chat) => {
      const room = roomOf(chat);
      return room !== undefined && room !== ""
        ? roomTakesOf(room, at.synapse ?? SYNAPSE)
        : chatTakesOf();
    },
    typing: async (chat, on) => {
      const { path, token } = actAt(chat);
      await actCall(`${path}/typing/${encodeURIComponent(OWNER)}`, token, {
        body: JSON.stringify({ timeout: 15_000, typing: on }),
        method: "PUT",
      }).catch((e: unknown) => {
        throw e instanceof Refused && e.kind === "may_have_happened"
          ? notDoneLower(e.words ?? "")
          : e;
      });
    },
    // Only his own reaction of that key, not yet removed, sent from his account or, made in the network's own app, by
    // his login's ghost: its redaction, confirmed once the bridge's record of it goes.
    unreact: async (chat, id, key) => {
      const { event, room, w } = actAt(chat, id);
      const senders = [
        OWNER,
        ...loginIdsOf(bridge, w.bridges).flatMap(
          (login) => userOf(localpartOf(login)) ?? []
        ),
      ];
      const mine = ownReactionOf(room, event, key, senders, w.synapse);
      if (!mine) {
        throw notDoneLower(`you have no ${key} on that message`);
      }
      const isGone = () => {
        const row = withBridgeDb(
          bridge,
          (db) =>
            db
              .query<unknown, [string]>("select 1 from reaction where mxid = ?")
              .get(mine.id),
          BRIDGE_REACTION_SHAPE,
          w.bridges
        );
        return row === null || row === undefined;
      };
      await redactMatrixEvent(room, mine.id, w, isGone).catch((e: unknown) => {
        if (!(e instanceof Refused)) {
          throw e;
        }
        // Without double puppeting his app's reaction is his login's ghost's, which his account may not redact.
        if (mine.sender !== OWNER && e.reason === "homeserver-refused") {
          throw notDoneLower(
            `your ${key} was made in the chat app itself, and Life may not remove it: remove it there`
          );
        }
        const words = e.words ?? "";
        if (e.kind === "not_deleted") {
          throw notDoneLower(words);
        }
        throw e.kind === "may_not_be_deleted" ? mayHaveHappened(words) : e;
      });
    },
    // His Undo of a send or his unsend: a redaction, where the room's features allow a delete for everyone now.
    unsend: (chat: string, id: string) => {
      const w = where();
      const event = () => eventOf(chat, id, w.bridges, w.synapse);
      return redactMatrixEvent(roomOf(chat), event(), w, () => {
        const current = event();
        return current === undefined || current === "";
      });
    },
    unsendLine: (chat: string, sentAt: string, now: Date) =>
      deleteLineOf(featuresOf(chat), sentAt, now),
  };
}
