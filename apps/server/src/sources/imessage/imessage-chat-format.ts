import type { Database } from "bun:sqlite";
import { existsSync } from "node:fs";

import { z } from "zod";

import { clock } from "../../core/clock";
import { parseJsonWith } from "../../core/json";
import { HOME } from "../../core/platform";
import type {
  ChatFile,
  ChatMessage,
  ChatReaction,
} from "../../wire/chat-message";
import { stickerFormatOf } from "../../wire/chat-message";
import type { Plist } from "../formats/bplist";
import { readBplist, readKeyedArchive } from "../formats/bplist";
import type { ChatTakes } from "../shared/chat-contract";
import {
  chatFileKindOf,
  kindOfFiles,
  textVersionsOf,
} from "../shared/chat-reads";
import { windowProblemOf } from "../shared/chat-takes";
import { fileMimeOf, fromAppleS } from "../shared/normalize";
import {
  fromAppleNs,
  imessageTextOf,
  messageIdOf,
  readImessageTapbacks,
  textFromAttributedBody,
} from "./imessage";

const TILDE = /^~/;
const LINK_BALLOON = "com.apple.messages.URLBalloonProvider";

export const COLUMNS = `m.ROWID as row, m.guid, m.date, m.is_from_me as fromMe, m.text, m.attributedBody, h.id as sender,
  m.thread_originator_guid as replyTo, m.date_edited as edited, m.date_retracted as retracted,
  m.message_summary_info as summary, m.is_audio_message as isAudio, m.balloon_bundle_id as balloon,
  m.payload_data as payload, m.date_read as readAt, m.date_delivered as deliveredAt, m.is_delivered as isDelivered,
  (select json_group_array(json_object('ref', 'imessage:' || a.guid, 'mime', a.mime_type, 'name', a.transfer_name,
      'path', a.filename, 'size', a.total_bytes, 'sticker', a.is_sticker, 'inIcloud', a.ck_sync_state > 0))
     from message_attachment_join x join attachment a on a.ROWID = x.attachment_id
    where x.message_id = m.ROWID and not a.hide_attachment) as files`;

export interface Row {
  attributedBody: Uint8Array | null;
  balloon: string | null;
  date: number | bigint;
  deliveredAt: number | bigint | null;
  edited: number | bigint | null;
  files: string;
  fromMe: number;
  guid: string;
  isAudio: number | null;
  isDelivered: number | null;
  payload: Uint8Array | null;
  readAt: number | bigint | null;
  replyTo: string | null;
  retracted: number | bigint | null;
  row: number;
  sender: string | null;
  summary: Uint8Array | null;
  text: string | null;
}

export interface StoredFile {
  inIcloud: number | null;
  mime: string | null;
  name: string | null;
  path: string | null;
  ref: string;
  size: number | null;
  sticker: number | null;
}

const storedFileSchema = z.object({
  inIcloud: z.number().nullable(),
  mime: z.string().nullable(),
  name: z.string().nullable(),
  path: z.string().nullable(),
  ref: z.string(),
  size: z.number().nullable(),
  sticker: z.number().nullable(),
});

export const parseStoredImessageFiles = (
  json: string | undefined
): StoredFile[] =>
  parseJsonWith(json ?? "[]", storedFileSchema.array(), "imessage files");

const isPlistDict = (v: Plist | undefined): v is Record<string, Plist> =>
  typeof v === "object" &&
  v !== null &&
  !Array.isArray(v) &&
  !(v instanceof Uint8Array);

export const isSet = (n: number | bigint | null | undefined) =>
  n !== null && n !== undefined && BigInt(n) > 0n;
export const guidOf = (id: string) => id.slice("imessage:".length);

/** What a link balloon's `LPLinkMetadata` archive says: its title, summary and URL, wherever they sit in it. */
export function linkOf(payload: Uint8Array | null):
  | {
      description: string | null;
      hasImage: false;
      title: string | null;
      url: string | null;
    }
  | undefined {
  if (!payload) {
    return undefined;
  }
  try {
    const { deref, root } = readKeyedArchive(payload);
    const found: Partial<Record<string, string>> = {};
    const walk = (v: Plist | undefined, depth: number) => {
      const o = deref(v);
      if (
        o === null ||
        o === undefined ||
        typeof o !== "object" ||
        depth > 4 ||
        o instanceof Uint8Array
      ) {
        return;
      }
      if (Array.isArray(o)) {
        for (const item of o) {
          walk(item, depth + 1);
        }
        return;
      }
      if (isPlistDict(o)) {
        for (const [key, value] of Object.entries(o)) {
          const d = deref(value);
          if (
            typeof d === "string" &&
            ["title", "summary", "NS.relative"].includes(key)
          ) {
            found[key] ??= d;
          } else {
            walk(value, depth + 1);
          }
        }
      }
    };
    walk(root, 0);
    return {
      description: found.summary ?? null,
      hasImage: false,
      title: found.title ?? null,
      url: found["NS.relative"] ?? null,
    };
  } catch {
    // Not an archive this reader knows: no link.
  }
  return undefined;
}

/**
 * An edited message's text versions (`message_summary_info`'s `ec`), oldest first, each with its edit's instant:
 * Apple keeps every version there, its first text through its current one.
 */
function summaryVersionsOf(summary: Uint8Array | null) {
  if (!summary) {
    return [];
  }
  try {
    const root = readBplist(summary);
    if (!isPlistDict(root) || !isPlistDict(root.ec)) {
      return [];
    }
    const parts = root.ec["0"];
    if (!Array.isArray(parts)) {
      return [];
    }
    return parts.flatMap((part) => {
      if (!isPlistDict(part)) {
        return [];
      }
      const { d, t } = part;
      return t instanceof Uint8Array && typeof d === "number"
        ? [{ at: fromAppleS(d).toISOString(), text: textFromAttributedBody(t) }]
        : [];
    });
  } catch {
    return [];
  }
}

/** How many times a message was edited: its versions but the first. */
export const imessageEditCountOf = (summary: Uint8Array | null) =>
  Math.max(0, summaryVersionsOf(summary).length - 1);

/** Throws `${no}: why` unless his sent message `guid` is still within Apple's edit window (`windowProblemOf`): its age and edits as chat.db holds them now. */
export function imessageEditCheck(
  db: Database,
  guid: string,
  takes: ChatTakes,
  no: (words: string) => Error
) {
  const row = db
    .query<{ date: number; summary: Uint8Array | null }, [string]>(
      "select date, message_summary_info as summary from message where guid = ? and is_from_me = 1"
    )
    .get(guid);
  const problem = row
    ? windowProblemOf(
        takes,
        "edit",
        fromAppleNs(row.date).toISOString(),
        clock(),
        imessageEditCountOf(row.summary)
      )
    : "Messages holds no message of yours with that id";
  if (problem !== undefined && problem !== "") {
    throw no(problem);
  }
}

/** A message's text versions, oldest first; none when it was never edited. */
export function versionsOf(r: Row) {
  if (!isSet(r.edited)) {
    return [];
  }
  const texts = textVersionsOf(summaryVersionsOf(r.summary));
  return texts.length < 2 ? [] : texts;
}

/** Messaging and memory share the same current tapback fold. */
export function reactionsOf(db: Database, guids: string[]) {
  return new Map(
    [...readImessageTapbacks(db, guids)].map(([on, rows]) => [
      on,
      rows.map(({ fromMe, key, sender }) => ({ fromMe, key, sender })),
    ])
  );
}

export const imessageChatFileOf = (f: StoredFile): ChatFile => {
  const path = f.path?.replace(TILDE, HOME);
  const mime = fileMimeOf(f.mime, f.name, path);
  return {
    kind: chatFileKindOf(mime, { sticker: f.sticker === 1 }),
    mime,
    ...(f.name !== null && f.name !== "" ? { name: f.name } : {}),
    ...(path !== undefined && path !== "" ? { path } : {}),
    // Not on this Mac only when its file is missing and Messages synced it to iCloud (offloaded); else gone from disk.
    present:
      (path !== undefined && path !== "" && existsSync(path)) ||
      f.inIcloud !== 1,
    ref: f.ref,
    ...(f.size !== null && f.size !== 0 ? { size: f.size } : {}),
  };
};

/** A row as its chat message. */
export function imessageMessageOf(
  chat: string,
  r: Row,
  reactions: ChatReaction[]
): ChatMessage {
  const all = parseStoredImessageFiles(r.files).map(imessageChatFileOf);
  const sticker = all.find((f) => f.kind === "sticker");
  const files = all
    .filter((f) => f.kind !== "sticker")
    .map((f) =>
      r.isAudio !== null && r.isAudio !== 0
        ? { ...f, kind: "voice" as const }
        : f
    );
  // An unsend: retracted, or (older Messages) edited down to nothing.
  let unsentAt: number | bigint | null = null;
  if (isSet(r.retracted)) {
    unsentAt = r.retracted;
  } else if (isSet(r.edited) && imessageTextOf(r) === "" && all.length === 0) {
    unsentAt = r.edited;
  }
  const link = r.balloon === LINK_BALLOON ? linkOf(r.payload) : undefined;
  const versions = versionsOf(r);
  const format = sticker && stickerFormatOf(sticker.mime, sticker.name);
  let delivery: ChatMessage["delivery"] = null;
  if (r.fromMe) {
    delivery = "sent";
    if (isSet(r.readAt)) {
      delivery = "read";
    } else if (isSet(r.deliveredAt) || r.isDelivered === 1) {
      delivery = "delivered";
    }
  }
  return {
    at: fromAppleNs(r.date).toISOString(),
    call: null,
    chat,
    deleted:
      unsentAt !== null ? { at: fromAppleNs(unsentAt).toISOString() } : null,
    delivery,
    edited:
      r.edited !== null && versions.length > 1
        ? {
            approximate: false,
            at: fromAppleNs(r.edited).toISOString(),
            versions: versions.length,
          }
        : null,
    files,
    fromMe: r.fromMe === 1,
    id: messageIdOf(r.guid),
    kind: format ? "sticker" : kindOfFiles(files, Boolean(link)),
    link: link ?? null,
    reactions,
    replyTo:
      r.replyTo !== null && r.replyTo !== "" ? messageIdOf(r.replyTo) : null,
    sender: r.fromMe ? "me" : (r.sender ?? "unknown"),
    senderName: null,
    sticker: format
      ? { alt: null, animated: format !== "image", format }
      : null,
    text: imessageTextOf(r),
  };
}
