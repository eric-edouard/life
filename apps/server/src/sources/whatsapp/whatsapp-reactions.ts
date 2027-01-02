import { join } from "node:path";

import type { StoreShape } from "../../core/sqlite";
import { withReadOnlyDb } from "../../core/sqlite";
import type { ChatSummary } from "../../wire/chat-message";
import { ARCHIVE, archiveDb, archivedMessageId } from "../archive/archived";
import { eachField, fieldsOf } from "../formats/protobuf";
import {
  BRIDGES,
  OWNER,
  userOn,
  withBridgeDb,
} from "../matrix/matrix-homeserver";
import { fromAppleS, idPartsOf, toAppleS } from "../shared/normalize";
import {
  readWhatsappLidPhones,
  readWhatsappPortals,
  whatsappChatKeyOf,
  whatsappChatKeysOf,
  whatsappGhostJidOf,
  senderOf,
  WHATSAPP_READER_SHAPE,
} from "./whatsapp-lids";

// Pinned by a read-only SQLite backup probe (10 Dec 2026): ZWAMESSAGEINFO.ZRECEIPTINFO field 7 holds reactions.
// Its repeated field 1: stanza (1), sender JID (2), emoji (3), epoch ms (4); its field 2 is his own reaction,
// with stanza (1), emoji (2), epoch ms (3). An empty emoji removes it. Field 3 holds counts, not reactions.

const UTF8 = new TextDecoder();
const textOf = (v: number | Uint8Array | undefined) =>
  v instanceof Uint8Array ? UTF8.decode(v) : "";

export interface WhatsappReaction {
  at: string;
  fromMe: boolean;
  id: string;
  key: string;
  sender: string;
}

function reactionOf(entry: Uint8Array, fromMe: boolean) {
  const row = fieldsOf(entry);
  const sender = fromMe ? "me" : textOf(row.get(2));
  const key = textOf(row.get(fromMe ? 2 : 3));
  const at = row.get(fromMe ? 3 : 4);
  const id = textOf(row.get(1));
  const valid =
    sender !== "" &&
    key !== "" &&
    id !== "" &&
    typeof at === "number" &&
    Number.isFinite(at);
  const reaction: WhatsappReaction | undefined = valid
    ? {
        at: new Date(at).toISOString(),
        fromMe,
        id,
        key,
        sender,
      }
    : undefined;
  return { reaction, sender };
}

/** Active reactions on one message; a later entry for the same sender replaces the earlier one, empty removes it. */
export function whatsappReactionsOf(
  bytes: Uint8Array | null
): WhatsappReaction[] {
  const active = new Map<string, WhatsappReaction>();
  for (const [field, block] of eachField(bytes ?? new Uint8Array())) {
    if (!(field === 7 && block instanceof Uint8Array)) {
      continue;
    }
    for (const [side, entry] of eachField(block)) {
      if (!((side === 1 || side === 2) && entry instanceof Uint8Array)) {
        continue;
      }
      const { sender, reaction } = reactionOf(entry, side === 2);
      active.delete(sender);
      if (reaction) {
        active.set(sender, reaction);
      }
    }
  }
  return [...active.values()];
}

const REACTIONS_FROM = {
  chats: `from json_each(?3) c
         cross join ZWACHATSESSION s on s.ZCONTACTJID = c.value
         cross join ZWAMESSAGE m on m.ZCHATSESSION = s.Z_PK
         cross join ZWAMESSAGEINFO i on i.ZMESSAGE = m.Z_PK`,
  wanted: `from json_each(?1) w
         join ZWAMESSAGE m on m.ZSTANZAID = json_extract(w.value, '$.id')
         join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION and s.ZCONTACTJID = json_extract(w.value, '$.chat')
         join ZWAMESSAGEINFO i on i.ZMESSAGE = m.Z_PK`,
  window: `from ZWAMESSAGE m
         join ZWAMESSAGEINFO i on i.ZMESSAGE = m.Z_PK
         join ZWACHATSESSION s on s.Z_PK = m.ZCHATSESSION`,
} as const;

const reactionsFromKeyOf = (
  isWanted: boolean,
  hasChats: boolean
): keyof typeof REACTIONS_FROM => {
  if (isWanted) {
    return "wanted";
  }
  return hasChats ? "chats" : "window";
};

/** The receipt query: a page starts at its target list, never at the full receipt table. */
export const whatsappReactionsSqlOf = (
  wanted: boolean,
  hasChats = false
): string =>
  `select s.ZCONTACTJID as chat, m.ZSTANZAID as id, m.ZTEXT as text, m.ZMESSAGEDATE as at, m.ZISFROMME as fromMe, coalesce(g.ZMEMBERJID, m.ZFROMJID) as sender, i.ZRECEIPTINFO as receipt
         ${REACTIONS_FROM[reactionsFromKeyOf(wanted, hasChats)]}
         left join ZWAGROUPMEMBER g on g.Z_PK = m.ZGROUPMEMBER
         where m.ZSTANZAID is not null and s.ZCONTACTJID is not null
           ${wanted ? "" : "and m.ZMESSAGEDATE >= ?1 and (?2 is null or m.ZMESSAGEDATE < ?2)"}`;

/** What the reactions read names of the app's store; `ZWAMESSAGEINFO` is probed (older apps lack it). */
export const WHATSAPP_REACTIONS_SHAPE: StoreShape = {
  ZWACHATSESSION: ["Z_PK", "ZCONTACTJID"],
  ZWAMESSAGE: ["Z_PK", "ZCHATSESSION", "ZMESSAGEDATE"],
};

type ReactionsParams =
  | [string]
  | [number | null, number | null]
  | [number | null, number | null, string];

const reactionsParamsOf = (
  scope:
    | { before?: Date; chats?: readonly string[]; since: Date }
    | { wanted: readonly { chat: string; id: string }[] }
): { hasChats: boolean; params: ReactionsParams; wanted: boolean } => {
  if ("wanted" in scope) {
    return {
      hasChats: false,
      params: [JSON.stringify(scope.wanted)],
      wanted: true,
    };
  }
  const since = toAppleS(scope.since.getTime());
  const before =
    scope.before === undefined ? null : toAppleS(scope.before.getTime());
  if (scope.chats !== undefined) {
    return {
      hasChats: true,
      params: [since, before, JSON.stringify(scope.chats)],
      wanted: false,
    };
  }
  return { hasChats: false, params: [since, before], wanted: false };
};

/** Active reactions for explicit target ids or a target-date window; no unbounded receipt read. Absent stores give none. */
export function readWhatsappReactions(
  whatsapp: string | undefined,
  scope:
    | { before?: Date; chats?: readonly string[]; since: Date }
    | { wanted: readonly { chat: string; id: string }[] },
  { archive = ARCHIVE, bridges = BRIDGES } = {}
) {
  if (
    "chats" in scope &&
    scope.chats !== undefined &&
    scope.chats.length === 0
  ) {
    return [];
  }
  if (whatsapp === undefined)
    return readBridgeReactions(archive, bridges, scope);
  const { hasChats, params, wanted } = reactionsParamsOf(scope);
  return withReadOnlyDb(
    join(whatsapp, "ChatStorage.sqlite"),
    (db) => {
      if (
        db
          .query<unknown, []>(
            "select 1 from sqlite_master where name = 'ZWAMESSAGEINFO'"
          )
          .get() === null
      ) {
        return [];
      }
      return db
        .query<
          {
            at: number;
            chat: string;
            id: string;
            receipt: Uint8Array | null;
            text: string | null;
            sender: string | null;
            fromMe: number;
          },
          ReactionsParams
        >(whatsappReactionsSqlOf(wanted, hasChats))
        .all(...params)
        .filter((m) => m.receipt !== null)
        .map((m) => ({
          at: fromAppleS(m.at).toISOString(),
          chat: m.chat,
          onId: m.id,
          onSender: m.fromMe ? "me" : (m.sender ?? undefined),
          onText: m.text ?? "",
          reactions: whatsappReactionsOf(m.receipt),
        }));
    },
    [],
    undefined,
    { shape: WHATSAPP_REACTIONS_SHAPE, store: "whatsapp-reactions" }
  );
}

/**
 * `summaries` with the reactions to him that came after each one's last message and still stand, newest first: one read
 * for them all. The bridge is bounded by the reaction's own instant, Desktop's store by its target's.
 */
export function withWhatsappReactionsToHim(
  summaries: Omit<ChatSummary, "reactionsToHim">[],
  whatsapp: string | undefined,
  { archive = ARCHIVE, bridges = BRIDGES } = {}
): ChatSummary[] {
  const lids = readWhatsappLidPhones(bridges, whatsapp);
  const sender = senderOf(lids);
  const since = Math.min(...summaries.map((s) => Date.parse(s.last.at)));
  const byChat = Map.groupBy(
    summaries.length === 0
      ? []
      : readWhatsappReactions(
          whatsapp,
          {
            chats: summaries.flatMap((s) =>
              whatsappChatKeysOf(s.chat, bridges, whatsapp)
            ),
            since: new Date(since),
          },
          { archive, bridges }
        ).filter((m) => m.onSender === "me"),
    (m) => whatsappChatKeyOf(m.chat, lids)
  );
  return summaries.map((s) => ({
    ...s,
    reactionsToHim: (byChat.get(s.chat) ?? [])
      .flatMap((m) =>
        m.reactions
          .filter((r) => !r.fromMe && r.at > s.last.at)
          .map((r) => ({
            at: r.at,
            key: r.key,
            on: archivedMessageId("whatsapp", m.chat, m.onId),
            sender: sender(r.sender),
            senderName: null,
          }))
      )
      .sort((a, b) => b.at.localeCompare(a.at)),
  }));
}

/** A native reaction ref includes its archived target and instant; its own stanza is not in messages. */
export const whatsappReactionIdOf = (
  chat: string,
  onId: string,
  reaction: Pick<WhatsappReaction, "id" | "at">
) =>
  `whatsapp:${chat}/reaction/${encodeURIComponent(onId)}/${encodeURIComponent(reaction.id)}/${Date.parse(reaction.at)}`;

/** The archived target and reaction time encoded in a native reaction ref. */
export function parseWhatsappReactionId(
  id: string
): { at: string; chat: string; onId: string } | undefined {
  const parts = idPartsOf("whatsapp", id);
  const [kind, target, reaction, instant, ...rest] =
    parts?.key.split("/") ?? [];
  if (
    !(
      parts &&
      kind === "reaction" &&
      target !== undefined &&
      target !== "" &&
      reaction !== undefined &&
      reaction !== "" &&
      instant !== undefined &&
      instant !== "" &&
      rest.length === 0
    )
  ) {
    return undefined;
  }
  const at = new Date(Number(instant));
  if (Number.isNaN(at.getTime())) {
    return undefined;
  }
  try {
    return {
      at: at.toISOString(),
      chat: parts.chat,
      onId: decodeURIComponent(target),
    };
  } catch {
    // Malformed percent encoding is not a native reaction ref.
  }
  return undefined;
}

interface BridgeReaction {
  bridge: string;
  room: string;
  receiver: string;
  target: string;
  author: string;
  user: string;
  key: string;
  id: string;
  ms: number;
}

const BRIDGE_REACTION_SHAPE: StoreShape = {
  ...WHATSAPP_READER_SHAPE,
  message: ["bridge_id", "room_id", "room_receiver", "id", "part_id"],
  reaction: [
    "bridge_id",
    "room_id",
    "room_receiver",
    "message_id",
    "message_part_id",
    "sender_id",
    "sender_mxid",
    "emoji",
    "mxid",
    "timestamp",
  ],
};

function readBridgeReactions(
  archive: string,
  bridges: string,
  scope: Parameters<typeof reactionsParamsOf>[0]
) {
  const phones = readWhatsappLidPhones(bridges);
  const canonical = (chat: string) => whatsappChatKeyOf(chat, phones);
  const wanted = "wanted" in scope ? scope.wanted : undefined;
  const chats =
    wanted?.map((w) => w.chat) ?? ("chats" in scope ? scope.chats : undefined);
  const keys = chats && new Set(chats.map(canonical));
  const portals = new Map(
    readWhatsappPortals(bridges)
      .filter((p) => !keys || keys.has(p.chat))
      .map((p) => [p.id, p])
  );
  if (!portals.size) return [];
  const rows =
    withBridgeDb(
      "whatsapp",
      (db) =>
        db
          .query<BridgeReaction, [string, number, number | null]>(
            `select r.bridge_id bridge,r.room_id room,r.room_receiver receiver,r.message_id target,
      r.sender_id author,r.sender_mxid user,r.emoji key,r.mxid id,r.timestamp / 1000000 ms
     from reaction r join message m on m.bridge_id=r.bridge_id and m.room_id=r.room_id
       and m.room_receiver=r.room_receiver and m.id=r.message_id and m.part_id=r.message_part_id
     where r.room_id in (select value from json_each(?1)) and r.emoji<>'' and r.mxid<>''
       and r.timestamp>=?2 and (?3 is null or r.timestamp<?3)
     order by r.timestamp,r.mxid`
          )
          .all(
            JSON.stringify([...portals.keys()]),
            "since" in scope ? scope.since.getTime() * 1e6 : 0,
            "before" in scope && scope.before
              ? scope.before.getTime() * 1e6
              : null
          ),
      BRIDGE_REACTION_SHAPE,
      bridges
    ) ?? [];
  const reactions = new Map<string, WhatsappReaction[]>();
  const sender = senderOf(phones);
  const targets = new Map<string, { chat: string; id: string }>();
  const aliases = Map.groupBy([...phones.keys()], canonical);
  const pair = (chat: string, id: string) =>
    JSON.stringify([canonical(chat), id]);
  const requested = wanted && Map.groupBy(wanted, (w) => pair(w.chat, w.id));
  for (const r of rows) {
    const p = portals.get(r.room);
    const jid = whatsappGhostJidOf(r.author);
    const [chat, author, id, ...extra] = r.target.split(":");
    if (
      !p ||
      p.bridge !== r.bridge ||
      p.receiver !== r.receiver ||
      jid === undefined ||
      chat === undefined ||
      canonical(chat) !== p.chat ||
      author === undefined ||
      author.length === 0 ||
      id === undefined ||
      id.length === 0 ||
      extra.length
    )
      continue;
    const fromMe = sender(jid) === `+${p.login}`;
    if (
      r.user === OWNER
        ? !fromMe
        : Boolean(r.user) && r.user !== userOn(`whatsapp_${r.author}`)
    )
      continue;
    if (!fromMe && !p.chat.endsWith("@g.us") && canonical(jid) !== p.chat)
      continue;
    const key = pair(chat, id);
    if (requested && !requested.has(key)) continue;
    const active = reactions.get(key) ?? [];
    active.push({
      at: new Date(r.ms).toISOString(),
      fromMe,
      id: r.id,
      key: r.key,
      sender: jid,
    });
    reactions.set(key, active);
    for (const alias of [p.chat, ...(aliases.get(p.chat) ?? [])]) {
      targets.set(JSON.stringify([alias, id]), { chat: alias, id });
    }
  }
  if (!targets.size) return [];
  return withReadOnlyDb(
    archiveDb("whatsapp", archive),
    (db) =>
      db
        .query<
          {
            chat: string;
            onId: string;
            at: string;
            onSender: string | null;
            onText: string;
          },
          [string]
        >(`select m.chat,m.id onId,m.at,case when m.fromMe then 'me' else m.sender end onSender,m.text onText
    from json_each(?) w cross join messages m on m.rowid=(
      select rowid from messages where chat=json_extract(w.value,'$.chat') and id=json_extract(w.value,'$.id')
        and type not in (6,14) order by rowid desc limit 1)`)
        .all(JSON.stringify([...targets.values()]))
        .filter((m) =>
          wanted
            ? wanted.some((w) => w.chat === m.chat && w.id === m.onId)
            : !chats || chats.includes(m.chat)
        )
        .map((m) => ({
          ...m,
          onSender: m.onSender ?? undefined,
          reactions: reactions.get(pair(m.chat, m.onId)) ?? [],
        })),
    []
  );
}
