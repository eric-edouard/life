import { parseSourcedRef } from "../../core/source-name";
import type {
  MatterEvent,
  MatterNow,
  MatterWatch,
  RawRef,
} from "../../records/matter-event";
import { matterKeyOf } from "../../records/matter-event";

// Reply matters: someone wrote to him in a chat and he owes an answer (glossary "reply matter").

/** What these rules read of an arrival item (`MatterBatchItem`, `memory/matters/`, which imports this stage). */
interface ReplyItem {
  chat?: string;
  people: readonly string[];
  ref: string;
  sender?: string;
}

const channelOfRef = (ref: string): string => ref.slice(0, ref.indexOf("|"));

const writerOf = (item: ReplyItem): string | undefined =>
  item.sender ?? (item.people.length === 1 ? item.people[0] : undefined);

/**
 * Who wrote a reply matter's cited sources, whatever the model names: each cited item's own sender (`sender`, or its
 * sole person in a one-to-one chat) in the reply's own chat. Returns `[]` whenever any cited item is from an unknown
 * or ambiguous sender so a known group participant never vouches for a stranger; returns `undefined` when no cited
 * source came from `items`. Pure.
 */
const replyWritersOf = (
  a: { matterKey?: string },
  sources: readonly { ref: string }[],
  items: readonly ReplyItem[]
): string[] | undefined => {
  if (!isReplyMatterKeyOf(a.matterKey)) {
    return undefined;
  }
  const chat = a.matterKey?.slice("reply:".length);
  const refs = new Set(sources.map((x) => x.ref));
  const mine = items.filter((i) => refs.has(i.ref));
  if (mine.length === 0) {
    return undefined;
  }
  if (mine.some((i) => i.chat !== chat)) {
    return [];
  }
  const writers = mine.map(writerOf);
  // Only when every cited message's own writer is a resolved `person:` ref: an unknown sender keeps the matter
  // stranger-originated (read-only power).
  return writers.every((w): w is string => w?.startsWith("person:") === true)
    ? [...new Set(writers)]
    : [];
};

const hasReplyChatViolation = (
  watch: MatterWatch | null | undefined,
  sources: readonly RawRef[],
  items: readonly ReplyItem[],
  existing: MatterNow | undefined
): boolean => {
  if (!watch) {
    return false;
  }
  const cited = new Set(
    items.filter((i) => sources.some((s) => s.ref === i.ref)).map((i) => i.chat)
  );
  const prior = existing?.watch?.triggers.map((e) => e.chat) ?? [];
  return watch.triggers.some(
    (e) =>
      e.from_me === true &&
      typeof e.chat === "string" &&
      e.chat !== "" &&
      !cited.has(e.chat) &&
      !prior.includes(e.chat)
  );
};

/**
 * A reply matter's key (`reply:<chat key>`). The arrival observer opens one per chat at a time; it ends when he answers
 * there. Pure.
 */
export const isReplyMatterKeyOf = (key: string | undefined): boolean =>
  key !== undefined && key.length > "reply:".length && key.startsWith("reply:");

/**
 * A reply matter's people, whatever the model names (the trust boundary reads them): who wrote its cited messages
 * (`replyWritersOf`), else whoever it already involves when no cited message was in this batch. Not a reply key:
 * undefined. Pure.
 */
export const replyPeopleOf = (
  key: string | undefined,
  existing: { people: readonly string[] } | undefined,
  sources: readonly { ref: string }[],
  items: readonly ReplyItem[]
): string[] | undefined => {
  if (!isReplyMatterKeyOf(key)) {
    return undefined;
  }
  const writers = replyWritersOf({ matterKey: key }, sources, items);
  return writers ?? [...(existing?.people ?? [])];
};

/**
 * Whether an observer's `open` of `key` on `primaryRef` lands on matter `m`: the same key (case-blind) and the same
 * opening message; for a reply matter, the chat's open one whatever message opened it (one per chat), its key exact
 * and on the same network. Pure.
 */
export const isSameOpeningOf = (
  m: Pick<MatterNow, "id" | "matterKey" | "primary">,
  key: string,
  primaryRef: string,
  isOpen: boolean
): boolean =>
  isReplyMatterKeyOf(key)
    ? matterKeyOf(m) === key &&
      (m.primary.ref === primaryRef ||
        (isOpen && channelOfRef(m.primary.ref) === channelOfRef(primaryRef)))
    : matterKeyOf(m).trim().toLowerCase() === key.trim().toLowerCase() &&
      m.primary.ref === primaryRef;

/**
 * Whether an observer's write on reply key `key` cites a message outside the chat named by the key: another chat, a
 * message outside this batch (only the batch's items carry their chat), or none at all (nothing to bind the key to).
 * Groups are allowed when the observer judges a message expects his answer. Not a reply key: never. Pure.
 */
export const isReplyOutsideItsChatOf = (
  key: string | undefined,
  sources: readonly { ref: string }[],
  items: readonly ReplyItem[]
): boolean => {
  if (!isReplyMatterKeyOf(key)) {
    return false;
  }
  const chat = key?.slice("reply:".length);
  const refs = new Set(sources.map((x) => x.ref));
  const cited = items.filter((i) => refs.has(i.ref));
  return (
    cited.length === 0 ||
    cited.length < refs.size ||
    cited.some((i) => i.chat !== chat)
  );
};

/** Why a write breaks a reply rule: a `from_me` watch on a chat it doesn't cite, or a reply key off its chat. */
export const replyRejectionOf = (
  a: { matterKey?: string; watch?: MatterWatch | null },
  existing: MatterNow | undefined,
  sources: readonly RawRef[],
  items: readonly ReplyItem[]
): string | undefined => {
  if (hasReplyChatViolation(a.watch, sources, items, existing)) {
    return "reply_chat_not_in_source";
  }
  // A reply matter stays on its chat and people: no revision moves one to or from a reply key.
  if (
    existing &&
    a.matterKey !== undefined &&
    a.matterKey !== existing.matterKey &&
    (isReplyMatterKeyOf(a.matterKey) || isReplyMatterKeyOf(existing.matterKey))
  ) {
    return "reply_key_changed";
  }
  return isReplyOutsideItsChatOf(
    a.matterKey ?? existing?.matterKey,
    sources,
    items
  )
    ? "reply_outside_its_chat"
    : undefined;
};

/** The messages event `e` cites as a reading of Life's: what a matter was opened, revised, reopened or set closing on. */
const readingRefsOf = (e: MatterEvent): RawRef[] => {
  if (e.by !== "model") {
    return [];
  }
  if (e.kind === "opened") {
    return [e.primary];
  }
  return e.kind === "revised" || e.kind === "reopened" || e.kind === "closing"
    ? e.refs
    : [];
};

/** Who wrote the message `r` names, as a reply matter keeps it (`MatterNow.writers`). */
const writerOfRef = (r: RawRef): NonNullable<MatterNow["writers"]>[number] => {
  const read = parseSourcedRef(r.ref);
  return {
    ...(typeof r.by === "string" && r.by !== "" && { by: r.by }),
    ...("source" in read && read.kind === "message" && { source: read.source }),
  };
};

/** `m` with who wrote the messages `e` cites, when it is a reply matter (`MatterNow.writers`). Pure. */
export const withWritersOf = (m: MatterNow, e: MatterEvent): MatterNow => {
  const cited = isReplyMatterKeyOf(m.matterKey) ? readingRefsOf(e) : [];
  if (cited.length === 0) {
    return m;
  }
  const all = [...(m.writers ?? []), ...cited.map(writerOfRef)];
  const firstOf = (w: (typeof all)[number]) =>
    all.find((x) => x.by === w.by && x.source === w.source);
  return { ...m, writers: all.filter((w) => firstOf(w) === w) };
};
