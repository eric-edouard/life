import { existsSync, lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, extname, join } from "node:path";

import { z } from "zod";

import { readBridged } from "../bridges/bridged-reads";
import { networkNamed } from "../shared/networks";

// Instagram's own export of his account (Meta's "Download your information", JSON), brought into the Instagram
// archive as export rows (docs/sources.md): each chat's messages land in the chat the bridge or Beeper already
// copied it under, the ones the archive holds are skipped, and the files they name are cloned into the archive's
// media. What the export is worth is decided here once and frozen in the rows: the one reader stays `readBridged`.
// The export is untrusted: a file is read only if the folder's own listing holds it, as a regular file of its kind.

export const NETWORK = "instagram";
/** Where an export keeps its chats, from its root. */
const MESSAGES = "your_instagram_activity/messages";
/** A chat's folder: a slug of its title (none when the title has no letter to keep), then the chat's export id (Instagram's id for it). */
const CHAT_DIR = /^(?:.*_)?(?<id>\d{5,32})$/;
const MESSAGE_FILE = /^message_\d{1,4}\.json$/;
/** A media file's name: no path in it. */
const FILE_NAME = /^[A-Za-z0-9][\w.-]{0,200}$/;
/** The largest chat file read (the largest seen holds 6,000 messages in 2 MB). */
export const MAX_JSON = 64 * 1024 * 1024;
/** How close two times are for one message seen twice with the same words (a bridge stamps its own). */
export const SAME_WITHIN = 2000;
/** How many message instants a chat of the archive shares with an export's chat to be the same chat. */
export const SAME_CHAT_AT = 3;
/** What the export writes where a reaction was: no message. */
const REACTION_TEXT = /^(Liked a message|Reacted .+ to your message ?)$/;
/** What it writes beside a share or a file: the share or the file says it. */
const ATTACHMENT_TEXT = / sent an attachment\.$/;

const Media = z.array(z.looseObject({ uri: z.string() })).default([]);
const Message = z.looseObject({
  audio_files: Media,
  call_duration: z.number().optional(),
  content: z.string().optional(),
  gifs: Media,
  photos: Media,
  sender_name: z.string(),
  share: z
    .looseObject({
      link: z.string().optional(),
      share_text: z.string().optional(),
    })
    .optional(),
  timestamp_ms: z.int().positive(),
  videos: Media,
});
const Chat = z.looseObject({
  messages: z.array(Message),
  participants: z.array(z.looseObject({ name: z.string() })),
  title: z.string(),
});

/** Whether `folder` is an Instagram export. */
export const isInstagramExport = (folder: string) =>
  existsSync(join(folder, MESSAGES, "inbox"));

/** The export's text as written: Meta writes each UTF-8 byte as one character. */
export function decoded(s: string) {
  if ([...s].some((c) => c.charCodeAt(0) > 255)) {
    return s;
  }
  const read = Buffer.from(s, "latin1").toString("utf8");
  // Bytes that are no UTF-8 were written as they are (a real "é"): kept.
  return read.includes("\ufffd") ? s : read;
}

const isFile = (path: string) =>
  lstatSync(path, { throwIfNoEntry: false })?.isFile() === true;

/** The names in `dir` that are regular files (a link is not one), or none. */
const filesIn = (dir: string) =>
  existsSync(dir)
    ? readdirSync(dir).filter((name) => isFile(join(dir, name)))
    : [];

/** A file of a message: where the export holds it (if it does), and what the archive's row says of it. */
export interface ExportFile {
  from?: string;
  mimeType: string;
  name: string;
}
/** One message of an export's chat, as its archive row will say it. */
export interface ChatMessage {
  files: ExportFile[];
  isCall: boolean;
  ms: number;
  senderName: string;
  text: string;
}
export interface ExportChat {
  id: string;
  participants: string[];
  title: string;
}

const MIME: Record<string, string> = {
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".m4a": "audio/mp4",
  ".mov": "video/quicktime",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".png": "image/png",
  ".wav": "audio/wav",
  ".webp": "image/webp",
};
/** The export's folder for each kind of file, and the type of one whose extension says nothing (audio is an MP4). */
const KINDS = [
  ["photos", "photos", "image/jpeg"],
  ["videos", "videos", "video/mp4"],
  ["audio_files", "audio", "audio/mp4"],
  ["gifs", "gifs", "image/gif"],
] as const;

/**
 * What a message of the export is worth: nothing for a reaction's line or an empty message; else its words (a share's
 * link after them), whether it is a call's notice (the bridge's own wording), and the files it names, each found by
 * its name alone in the chat's own folder of its kind (`held`).
 */
function messageOf(
  raw: z.infer<typeof Message>,
  held: (kind: string, name: string) => string | undefined
): ChatMessage | undefined {
  const said = decoded(raw.content ?? "");
  if (REACTION_TEXT.test(said)) {
    return;
  }
  const files = KINDS.flatMap(([key, kind, fallback]) =>
    raw[key].flatMap((f): ExportFile[] => {
      const name = basename(f.uri);
      // A name with anything of a path in it is no file of this export.
      return FILE_NAME.test(name)
        ? [
            {
              from: held(kind, name),
              mimeType:
                (kind === "audio" ? undefined : MIME[extname(name)]) ??
                fallback,
              name,
            },
          ]
        : [];
    })
  );
  const text = [
    ATTACHMENT_TEXT.test(said) ? "" : said,
    decoded(raw.share?.share_text ?? ""),
    raw.share?.link ?? "",
  ]
    .filter(Boolean)
    .join("\n");
  const isCall = raw.call_duration !== undefined;
  return text || files.length > 0
    ? {
        files,
        isCall,
        ms: raw.timestamp_ms,
        senderName: decoded(raw.sender_name),
        text,
      }
    : undefined;
}

interface ChatFolder {
  dir: string;
  parts: string[];
}

const chatFolder = (dir: string): ChatFolder | undefined => {
  const parts = lstatSync(dir).isDirectory()
    ? filesIn(dir).filter((f) => MESSAGE_FILE.test(f))
    : [];
  return parts.length > 0 ? { dir, parts } : undefined;
};

const readPart = (dir: string, file: string): z.infer<typeof Chat> => {
  const path = join(dir, file);
  if (lstatSync(path).size > MAX_JSON) {
    throw new Error(`${basename(dir)}/${file} is too large to be a chat`);
  }
  return Chat.parse(JSON.parse(readFileSync(path, "utf8")));
};

const addChatFolder = (
  chats: Map<string, ChatFolder>,
  id: string,
  chat: ChatFolder
): void => {
  const first = chats.get(id);
  if (first) {
    // Even an unused request must be a valid export before any archive write.
    for (const file of chat.parts) {
      readPart(chat.dir, file);
    }
    chats.delete(id);
  }
  chats.set(id, first ?? chat);
};

/** As in the original reverse-map-reverse: first folder's contents, last occurrence's position. */
const chatFolders = (folder: string): Map<string, ChatFolder> => {
  const chats = new Map<string, ChatFolder>();
  for (const box of ["inbox", "message_requests"]) {
    const root = join(folder, MESSAGES, box);
    const names = existsSync(root) ? readdirSync(root).sort() : [];
    for (const name of names) {
      const id = CHAT_DIR.exec(name)?.groups?.id;
      const chat = id && chatFolder(join(root, name));
      if (id && chat) {
        addChatFolder(chats, id, chat);
      }
    }
  }
  return chats;
};

/** Yields one size-checked message_N.json part at a time. Parts of the same chat share its id. */
const readExportChatParts = function* readExportChatParts(
  folder: string
): Generator<ExportChat & { messages: ChatMessage[] }> {
  for (const [id, { dir, parts }] of chatFolders(folder)) {
    const held = new Map<string, Set<string>>(
      KINDS.map(([, kind]) => [kind, new Set(filesIn(join(dir, kind)))])
    );
    for (const file of parts) {
      const part = readPart(dir, file);
      yield {
        id,
        participants: part.participants.map((p) => decoded(p.name)),
        title: decoded(part.title),
        messages: part.messages
          .flatMap(
            (m) =>
              messageOf(m, (kind, name) =>
                held.get(kind)?.has(name) ? join(dir, kind, name) : undefined
              ) ?? []
          )
          .sort((a, b) => a.ms - b.ms),
      };
    }
  }
};

export { readExportChatParts };

/** The messages whose files an export brought, written from `since` on: what an import describes. */
export const readExportFileEvents = (since: Date) =>
  readBridged(networkNamed(NETWORK), since).filter((e) =>
    e.files?.some((f) => f.ref.startsWith(`${NETWORK}:export:`))
  );
