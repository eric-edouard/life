import { join } from "node:path";

import { DAY } from "../../core/clock";
import type { SourceEvent } from "../../records/source";
import {
  ARCHIVE,
  newestArchived,
  readArchived,
  readArchivedMessageAt,
} from "../archive/archived";
import { fieldsOf } from "../formats/protobuf";
import { BRIDGES } from "../matrix/matrix-homeserver";
import type { Newest } from "../shared/contract";
import { idPartsOf, sourceFile } from "../shared/normalize";
import { readWhatsappLidPhones, senderOf } from "./whatsapp-lids";
import {
  parseWhatsappReactionId,
  readWhatsappReactions,
  whatsappReactionIdOf,
} from "./whatsapp-reactions";
import type { WhatsappRow } from "./whatsapp-window";
import { whatsappReadSqlOf } from "./whatsapp-window";

// WhatsApp archive reader: messages, call protobuf details, reactions, and newest.

/** What WhatsApp sends a photo, video, voice note and GIF as: their type even when the file was never downloaded. */
export const SENT_AS: Record<number, string> = {
  1: "image/jpeg",
  2: "video/mp4",
  3: "audio/ogg",
  11: "video/mp4",
};

const ANSWERED_ELSEWHERE = 4;

/**
 * A call's details as WhatsApp keeps them (a protobuf, checked against its call log on 5 Nov 2026): at 87.1, its
 * length in seconds (3; 0 when not picked up here) and whether it was a video call (1). Its state (2) is 4 when he
 * picked it up on another device (checked against the voice store on 5 Dec 2026): this Mac never learns its length.
 */
export function phoneCallOf(details: Uint8Array): {
  answeredElsewhere?: true;
  seconds?: number;
  video: boolean;
} {
  const outer = fieldsOf(details).get(87);
  const inner =
    outer instanceof Uint8Array ? fieldsOf(outer).get(1) : undefined;
  if (!(inner instanceof Uint8Array)) {
    return { video: false };
  }
  const call = fieldsOf(inner);
  const seconds = call.get(3);
  return {
    ...(call.get(2) === ANSWERED_ELSEWHERE && { answeredElsewhere: true }),
    seconds: typeof seconds === "number" ? seconds : 0,
    video: call.get(1) === 1,
  };
}

/** Whether a chat is a group: a group's id is `…@g.us`. */
export const isWhatsappGroup = (chat: string) => chat.endsWith("@g.us");

const whatsappChatBindingsOf = (
  chats: readonly string[] | undefined,
  before: Date | undefined
): string[] => {
  if (chats === undefined) {
    return before === undefined ? [] : [before.toISOString()];
  }
  const encoded = JSON.stringify(chats);
  return before === undefined ? [encoded] : [encoded, before.toISOString()];
};

/** Messages since `since` as events, oldest first. The sender is `+<phone>` when known, else the WhatsApp id. */
function readWhatsappMessages(
  since: Date,
  before: Date | undefined,
  o: {
    archive: string;
    chats?: readonly string[];
    phones: Map<string, string>;
  }
): SourceEvent[] {
  return readArchived<WhatsappRow>(
    "whatsapp",
    (db) =>
      whatsappReadSqlOf(db, {
        hasBefore: before !== undefined,
        hasChats: o.chats !== undefined,
      }),
    since,
    {
      archive: o.archive,
      before,
      bindings: whatsappChatBindingsOf(o.chats, before),
      // The archive keeps a copy of each file under media/.
      more: (r) => ({
        ...(r.call && { phoneCall: phoneCallOf(r.call) }),
        files:
          r.media || r.name || SENT_AS[r.type] !== undefined
            ? [
                sourceFile({
                  mime: r.media ? Bun.file(r.media).type : SENT_AS[r.type],
                  name: r.name,
                  path: r.media && join(o.archive, "media", r.media),
                  ref: `whatsapp:${r.chat}/${r.id}`,
                }),
              ]
            : [],
      }),
      sender: senderOf(o.phones),
    }
  );
}

// ponytail: native receipts have no index by reaction time; cap target lookback until the store exposes one.
const REACTION_LOOKBACK = 30 * DAY;

/** Messages and active reactions from the WhatsApp archive since `since`, oldest first. */
export function readWhatsapp(
  since: Date,
  before?: Date,
  {
    archive = ARCHIVE,
    bridges = BRIDGES,
    chats,
    whatsapp,
  }: {
    archive?: string;
    bridges?: string;
    chats?: readonly string[];
    whatsapp?: string;
  } = {}
): SourceEvent[] {
  if (chats !== undefined && chats.length === 0) {
    return [];
  }
  const phones = readWhatsappLidPhones(bridges, whatsapp);
  const events = readWhatsappMessages(since, before, {
    archive,
    chats,
    phones,
  });
  for (const e of events) {
    const id = idPartsOf("whatsapp", e.id)?.key;
    if (e.phoneCall && id !== undefined && id !== "") {
      e.phoneCall.history = null;
    }
  }
  const sender = senderOf(phones);
  const reactions: SourceEvent[] = readWhatsappReactions(
    whatsapp,
    {
      before,
      ...(chats === undefined ? {} : { chats }),
      since:
        whatsapp !== undefined
          ? new Date(since.getTime() - REACTION_LOOKBACK)
          : since,
    },
    { archive, bridges }
  ).flatMap((target) =>
    target.reactions
      .filter(
        (r) =>
          (whatsapp === undefined ||
            Date.parse(r.at) - Date.parse(target.at) <= REACTION_LOOKBACK) &&
          Date.parse(r.at) >= since.getTime() &&
          (!before || Date.parse(r.at) < before.getTime())
      )
      .map((r) => ({
        at: r.at,
        chat: target.chat,
        fromMe: r.fromMe,
        id: whatsappReactionIdOf(target.chat, target.onId, r),
        isReaction: true,
        reaction: {
          key: r.key,
          onId: `whatsapp:${target.chat}/${target.onId}`,
          onSender:
            target.onSender !== undefined && target.onSender !== ""
              ? sender(target.onSender)
              : undefined,
          onText: target.onText,
        },
        sender: r.fromMe ? "me" : sender(r.sender),
        source: "whatsapp",
        text: "",
      }))
  );
  return [...events, ...reactions].sort(
    (a, b) => Date.parse(a.at) - Date.parse(b.at)
  );
}

/** The newest message the archive holds, and when it last copied one (the status snapshot). */
export const newestWhatsapp = (dir = ARCHIVE): Newest =>
  newestArchived("whatsapp", "select max(at) as at from messages", dir);

/** An archived message's versions, or an encoded reaction's instant through its archived target. */
export function readWhatsappMessageAt(id: string, archive = ARCHIVE) {
  const reaction = parseWhatsappReactionId(id);
  if (!reaction) {
    return readArchivedMessageAt("whatsapp", id, archive);
  }
  return readArchivedMessageAt(
    "whatsapp",
    `whatsapp:${reaction.chat}/${reaction.onId}`,
    archive
  )
    ? { first: reaction.at, last: reaction.at }
    : undefined;
}
