import { SECOND } from "../../core/clock";
import { thrownErrorOf } from "../../core/thrown-error";
import type { SourceEvent } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import { chatMessagesShownOf } from "../corrections/chat-deletions";
import { deletionsNow } from "../corrections/corrections";
import { parseRef } from "../refs/refs";
import { deletedReadOf, enabledSources, idPartsOfSource } from "./sources";
import { isLifeOutput, speakerOf } from "./units";

// One message opened by its id from its source's store, as `fetch` opens it (`find-refs.ts`), a forward copies it
// (`resolveDraft`, `draft-ask.ts`) and a matter's ref names its sender (`messageSenderOf`), via `readMessageById`: what he deleted applied,
// never Life's own.

/** The source a message is opened from: one he turned on, with a reader of chat or mail. */
export const messageSourceOf = (
  source: string,
  sources: readonly Descriptor[]
) =>
  sources.find(
    (x) => x.name === source && (x.kind === "chat" || x.kind === "mail")
  );

export const noMessagesIn = (source: string) =>
  `${source} is off or holds no messages`;

/** A message by its ref: only from a source he turned on, one with a reader of chat or mail. */
export function readMessageById(ref: { message: string; source: string }) {
  const d = messageSourceOf(ref.source, enabledSources());
  return d
    ? findMessageIn(d, ref.message)
    : { found: false as const, why: noMessagesIn(ref.source) };
}

/**
 * Who sent the message `ref` names (`msg:<source>|<id>`), as a matter's ref keeps it (`by`): his ref when he did, else
 * its sender as written (`unknown:<sender>`, `speakerOf`), which every reader reads again as who it is today
 * (`People.refOf`); none for any other ref or a message that can't be opened.
 */
export function messageSenderOf(ref: string) {
  const r = parseRef(ref);
  if ("error" in r || r.kind !== "message") {
    return undefined;
  }
  const found = readMessageById(r);
  return found.found ? speakerOf(r.source, found.event, () => null) : undefined;
}

/** Why a message of a source with no reader by id (`label`) can't be opened: its unit can. */
export const cantOpenById = (label: string) =>
  `Life can't open a ${label} message by its id: link its unit (unit_…) instead`;

/**
 * A message by its id, from its source's store whatever its age (`messageAt`), as its reader gives it, else a sticker
 * through its Messaging (`readStickerEvent`), marked `isSticker`: no unit holds it, as `read` never gives one; never
 * Life's own.
 */
export function findMessageIn(
  d: Pick<Descriptor, "kind" | "label" | "messageAt" | "messaging"> &
    Partial<{
      name: string;
      read: (since: Date, before?: Date) => SourceEvent[];
    }>,
  id: string
):
  | { event: SourceEvent; found: true; isSticker?: true; kind: "message" }
  | { found: false; why: string } {
  if (!(d.messageAt && d.read)) {
    return {
      found: false,
      why: cantOpenById(d.label),
    };
  }
  try {
    const at = d.messageAt(id);
    // A second past its last version: a store may keep instants without milliseconds, compared as text.
    const event =
      at &&
      deletedReadOf(d.name ?? "", d.read)(
        new Date(at.first),
        new Date(Date.parse(at.last) + SECOND)
      ).find((e) => e.id === id && !isLifeOutput(e));
    if (event) {
      return { event, found: true, kind: "message" };
    }
    const sticker = readStickerEvent(d, id);
    return sticker
      ? { event: sticker, found: true, isSticker: true, kind: "message" }
      : { found: false, why: `no ${d.label} message ${id}` };
  } catch (error) {
    return {
      found: false,
      why: `${d.label} can't be read now: ${thrownErrorOf(error).message}`,
    };
  }
}

/**
 * A sticker by its id as an event (its alt text, no files), read through its source's Messaging, the one reader of
 * stickers (`read` gives none and the archive's `messages` holds none), what he deleted applied; never Life's own.
 */
function readStickerEvent(
  d: Pick<Descriptor, "messaging"> & { name?: string },
  id: string
): SourceEvent | undefined {
  const chat = idPartsOfSource(d.name ?? "", id)?.chat;
  const sticker =
    typeof chat === "string" && chat !== "" && d.messaging
      ? chatMessagesShownOf(
          d.name ?? "",
          d.messaging.page(chat, { around: id }, 1),
          deletionsNow()
        ).find((m) => m.id === id && m.sticker !== null)
      : undefined;
  const source = d.name;
  if (
    !(
      typeof source === "string" &&
      source !== "" &&
      typeof chat === "string" &&
      chat !== "" &&
      sticker !== undefined
    )
  ) {
    return undefined;
  }
  const event = {
    at: sticker.at,
    chat,
    files: [],
    fromMe: sticker.fromMe,
    id,
    sender: sticker.sender,
    source,
    text: sticker.sticker?.alt ?? "",
  };
  return isLifeOutput(event) ? undefined : event;
}
