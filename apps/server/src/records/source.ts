import { z } from "zod";

import { SourceName } from "../core/source-name";
import { isoDateTime } from "./fields";

// What a source reader gives: its events and their files.

/**
 * A file a message carries, as its source resolved it; message-files.ts renders it as a line of the message. `ref` says where
 * it was met, stable without the file: `imessage:<attachment guid>`, `whatsapp:<chat>/<msg>`, `line:<mxc url>`,
 * `mail:<Message-ID>#<IMAP part>`, `notes:<attachment id>`.
 */
export const SourceFile = z
  .object({
    mime: z.string(),
    name: z.string().optional(),
    // The file on this Mac (mail: the .emlx when the part is inside it); absent when it is not here.
    path: z.string().optional(),
    ref: z.string(),
  })
  .strict();

export type SourceFile = z.infer<typeof SourceFile>;
/**
 * What Photos knows of a photo, and he wrote: `pictured` is who Apple's People names in it (by name and, when Apple links a
 * Contacts card, its handle), `scenes` Apple's labels for it, `ocr` the words it found in it, `description` Life's own
 * reading of the image (the glossary's description). Not a unit's `people` (refs).
 */
export const Photo = z
  .object({
    address: z.string().optional(),
    caption: z.string().optional(),
    description: z.string().optional(),
    favorite: z.literal(true).optional(),
    ocr: z.array(z.string()).optional(),
    // The zone it was taken in, as Photos wrote it (a name like "GMT+0700"), and its offset from UTC in seconds.
    offset: z.int().optional(),
    pictured: z.array(
      z.object({ handle: z.string().optional(), name: z.string() }).strict()
    ),
    place: z.string().optional(),
    point: z.object({ lat: z.number(), lon: z.number() }).strict().optional(),
    scenes: z.array(z.string()),
    video: z.literal(true).optional(),
    zone: z.string().optional(),
  })
  .strict();

export type Photo = z.infer<typeof Photo>;
/** A normalized source event. Ids are stable per source, so syncing twice never duplicates. */
export const SourceEvent = z
  .object({
    // Mail only: the address of his account it reached, lower-cased (`readOwnMailAccounts`); none when Mail's account has no address.
    account: z.string().optional(),
    at: isoDateTime,
    // Mail only: Mail saw a mailing-list id or an unsubscribe link, i.e. a newsletter or a marketing send.
    bulk: z.boolean().optional(),
    chat: z.string(),
    chatName: z.string().optional(),
    // WhatsApp and the bridged networks: the sender deleted it for everyone; the text is the archive's copy. Notes: he deleted the note.
    deleted: z.boolean().optional(),
    files: z.array(SourceFile).optional(),
    fromMe: z.boolean(),
    id: z.string(),
    // A chat reaction, kept in units in its structured form; never an arrival or "someone wrote since".
    isReaction: z.literal(true).optional(),
    // His words to Life, to keep (a mark): mail he sent only to himself, a `save_owner_words_to_memory` line. Set by its reader; a
    // self-chat's messages are marked by `chatDay` (units.ts), which knows whose a chat is.
    marked: z.literal(true).optional(),
    // A phone call event of its chat (including call-only chats): its length once it ended (0: not picked up),
    // none when no end was seen. Its text is the line Life writes for it (`callLine`, call-line.ts).
    phoneCall: z
      .object({
        // He picked it up on another device (WhatsApp): its length (`seconds`, 0) is not known here.
        answeredElsewhere: z.literal(true).optional(),
        // A second record of the call (WhatsApp's call history); null when its reader has one but it is missing.
        // Its span is then the two records' shared part, and its line says when they disagree (`callSpanOf`).
        history: z
          .object({ at: isoDateTime, seconds: z.number().nonnegative() })
          .nullable()
          .optional(),
        seconds: z.int().min(0).optional(),
        until: isoDateTime.optional(),
        video: z.boolean(),
      })
      .strict()
      .optional(),
    // Photos only.
    photo: Photo.optional(),
    reaction: z
      .object({
        key: z.string(),
        onId: z.string().optional(),
        // The quoted message's sender; "me" for the owner, absent when its author is unavailable.
        onSender: z.string().optional(),
        onText: z.string().optional(),
      })
      .strict()
      .optional(),
    // Mail only: recipient addresses (To, Cc, Bcc), lower-cased.
    recipients: z.array(z.string()).optional(),
    // The sender's handle as the source shows it: phone, email, a network's participant id.
    sender: z.string(),
    // When a source's send path returns a different id than `id` (e.g. Gmail's `gmail:<id>`), for deduping Life's own draft sends.
    sendId: z.string().optional(),
    // The voice server has turns in the watcher's store, not events.
    source: SourceName.refine((s) => s !== "voice", 'source cannot be "voice"'),
    text: z.string(),
    // Mail only: Mail sorted it as a transaction (an order, booking, receipt, delivery or bank notice).
    transaction: z.literal(true).optional(),
    // Screen Time: when the app or website left the front; Apple Health: when a workout or night ended.
    until: isoDateTime.optional(),
  })
  .strict();

export type SourceEvent = z.infer<typeof SourceEvent>;
/** An event's key across sources: its source and its id (`source|id`). */
export const eventKey = (e: { id: string; source: string }) =>
  `${e.source}|${e.id}`;

/** Messages by chat, in the order given. */
export const chatGroups = (events: SourceEvent[]) =>
  Map.groupBy(events, (e) => `${e.source}|${e.chat}`);
