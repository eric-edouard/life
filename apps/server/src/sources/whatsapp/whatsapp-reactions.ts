import { join } from "node:path";

import type { StoreShape } from "../../core/sqlite";
import { withReadOnlyDb } from "../../core/sqlite";
import { eachField, fieldsOf } from "../formats/protobuf";
import { fromAppleS, idPartsOf, toAppleS } from "../shared/normalize";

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
    sender && key && id && typeof at === "number" && Number.isFinite(at);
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
  whatsapp: string,
  scope:
    | { before?: Date; chats?: readonly string[]; since: Date }
    | { wanted: readonly { chat: string; id: string }[] }
) {
  if (
    "chats" in scope &&
    scope.chats !== undefined &&
    scope.chats.length === 0
  ) {
    return [];
  }
  const { hasChats, params, wanted } = reactionsParamsOf(scope);
  return withReadOnlyDb(
    join(whatsapp, "ChatStorage.sqlite"),
    (db) => {
      if (
        !db
          .query("select 1 from sqlite_master where name = 'ZWAMESSAGEINFO'")
          .get()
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
      target &&
      reaction &&
      instant &&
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
