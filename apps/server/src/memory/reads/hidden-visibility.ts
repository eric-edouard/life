import { join } from "node:path";

import { readJson } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { SourceName } from "../../core/source-name";
import { ChatMarksFile } from "../../records/chat-mark";
import { ME } from "../../records/people-file";
import { readPeople } from "../people/read-people";
import { chatRefOf } from "../refs/refs";

// Reversible visibility hides ("Hide in Life", V10): evaluated strictly at user-facing presentation and notification
// boundaries, using resolved stable identities only (never substring matching). Capture, archiving, memory, agent
// retrieval, obligations and sends stay untouched.

const OWNER_REF = `person:${ME}`;
const CHAT_MARKS_PATH = join(LIFE_STATE_DIR, "chat-marks.json");

/** Resolved hidden subjects at one read instant. */
export interface HiddenSubjects {
  readonly chats: ReadonlySet<string>;
  readonly matters: ReadonlySet<string>;
  readonly people: ReadonlySet<string>;
}

export const NO_HIDDEN: HiddenSubjects = {
  chats: new Set(),
  matters: new Set(),
  people: new Set(),
};

export type CanonOf = (ref: string) => string;

/** Extracts canonical hidden people, folded hidden chats and hidden matters from `marks`. Pure. */
export function hiddenSubjectsOf(
  marks: Pick<ChatMarksFile, "chats" | "matters" | "people">,
  canon: CanonOf = (ref) => ref
): HiddenSubjects {
  const people = new Set<string>();
  for (const [ref, m] of Object.entries(marks.people)) {
    if (m.hiddenInLife === true) {
      const canonical = canon(ref);
      if (canonical !== OWNER_REF) {
        people.add(canonical);
      }
    }
  }
  const chats = new Set<string>();
  for (const [ref, m] of Object.entries(marks.chats)) {
    if (m.hiddenInLife === true) {
      chats.add(ref);
    }
  }
  const matters = new Set<string>();
  for (const [id, m] of Object.entries(marks.matters ?? {})) {
    if (m.hiddenInLife === true) {
      matters.add(id);
    }
  }
  return { chats, matters, people };
}

export const hasAnyHidden = (h: HiddenSubjects): boolean =>
  h.people.size > 0 || h.chats.size > 0 || h.matters.size > 0;

const byCode = (a: string, b: string) => a.localeCompare(b);

/** Deterministic cache-invalidation stamp for `marks`' hidden subjects alone. Pure. */
export function hiddenStampOf(
  marks: Pick<ChatMarksFile, "chats" | "matters" | "people">
): string {
  const chats = Object.entries(marks.chats)
    .flatMap(([k, v]) => (v.hiddenInLife === true ? [k] : []))
    .toSorted(byCode);
  const people = Object.entries(marks.people)
    .flatMap(([k, v]) => (v.hiddenInLife === true ? [k] : []))
    .toSorted(byCode);
  const matters = Object.entries(marks.matters ?? {})
    .flatMap(([k, v]) => (v.hiddenInLife === true ? [k] : []))
    .toSorted(byCode);
  return JSON.stringify([people, chats, matters]);
}

/** Whether resolved `ref` is hidden in Life (strict identity, never substring). Pure. */
export const isPersonHidden = (
  h: HiddenSubjects,
  canon: CanonOf,
  ref: string | null | undefined
): boolean =>
  ref !== undefined && ref !== null && ref !== "" && h.people.has(canon(ref));

/**
 * Whether a chat row/entry is hidden: either the chat itself is hidden, or it is a 1:1 with a hidden resolved person.
 * Group chats stay visible when a hidden person is merely a participant (unless the group chat itself is hidden). Pure.
 */
export const isChatHidden = (
  h: HiddenSubjects,
  canon: CanonOf,
  chatRef: string,
  directPersonRef: string | null | undefined
): boolean => h.chats.has(chatRef) || isPersonHidden(h, canon, directPersonRef);

/** Whether a group chat message/reaction attributed to `senderRef` should be suppressed. Pure. */
export const isGroupSenderHidden = (
  h: HiddenSubjects,
  canon: CanonOf,
  senderRef: string | null | undefined
): boolean => isPersonHidden(h, canon, senderRef);

/** Minimal matter shape needed for visibility checks. */
export interface MatterVisibilityTarget {
  readonly id: string;
  readonly onlyParty?: { readonly ref?: string } | null;
  readonly people?: Record<
    string,
    readonly { readonly ref: string }[] | undefined
  > | null;
}

/** Whether a matter is hidden (explicitly or because a resolved party on it is hidden). Pure. */
export function isMatterHidden(
  h: HiddenSubjects,
  canon: CanonOf,
  matter: MatterVisibilityTarget
): boolean {
  if (h.matters.has(matter.id)) {
    return true;
  }
  if (isPersonHidden(h, canon, matter.onlyParty?.ref)) {
    return true;
  }
  if (matter.people !== undefined && matter.people !== null) {
    for (const list of Object.values(matter.people)) {
      if (
        list !== undefined &&
        list.some((p) => isPersonHidden(h, canon, p.ref))
      ) {
        return true;
      }
    }
  }
  return false;
}

/** Minimal request shape needed for visibility checks across open requests, thread cards and pushes. */
export interface RequestVisibilityTarget {
  readonly draft?: {
    readonly channel?: string | null;
    readonly chat?: string | null;
  } | null;
  readonly group?: string | null;
  readonly likelyPeople?: readonly { readonly ref: string }[] | null;
  readonly mailParty?: { readonly ref: string } | null;
  readonly matter?: {
    readonly id: string;
    readonly onlyParty?: { readonly ref?: string } | null;
  } | null;
  readonly networkIdentity?: {
    readonly handle?: string | null;
    readonly party?: { readonly ref: string } | null;
  } | null;
  readonly onMatters?: readonly { readonly id: string }[] | null;
  readonly subject?: string | null;
  readonly suggestedPeople?: readonly { readonly ref: string }[] | null;
  readonly voiceGuesses?:
    | readonly { readonly person: { readonly ref: string } }[]
    | null;
}

export interface RequestVisibilityResolvers {
  /** Folded chat ref for a draft's `(channel, chat)`. */
  readonly chatRefOfDraft?: (channel: string, chat: string) => string;
  /** Resolved 1:1 person ref for a draft's `(channel, chat)`, if any. */
  readonly personOfDraft?: (channel: string, chat: string) => string | null;
}

/** Whether a card / request targets a hidden person, chat or matter. Pure. */
export function isRequestHidden(
  h: HiddenSubjects,
  canon: CanonOf,
  card: RequestVisibilityTarget,
  resolvers: RequestVisibilityResolvers = {}
): boolean {
  if (!hasAnyHidden(h)) {
    return false;
  }
  if (card.matter !== undefined && card.matter !== null) {
    if (
      h.matters.has(card.matter.id) ||
      isPersonHidden(h, canon, card.matter.onlyParty?.ref)
    ) {
      return true;
    }
  }
  if (
    card.onMatters !== undefined &&
    card.onMatters !== null &&
    card.onMatters.some((m) => h.matters.has(m.id))
  ) {
    return true;
  }
  const draftChannel = card.draft?.channel;
  const draftChat = card.draft?.chat;
  if (
    draftChannel !== undefined &&
    draftChannel !== null &&
    draftChannel !== "" &&
    draftChat !== undefined &&
    draftChat !== null &&
    draftChat !== ""
  ) {
    const ref =
      resolvers.chatRefOfDraft?.(draftChannel, draftChat) ??
      chatRefOf(draftChannel, draftChat);
    const directPerson =
      resolvers.personOfDraft?.(draftChannel, draftChat) ?? null;
    if (isChatHidden(h, canon, ref, directPerson)) {
      return true;
    }
  }
  if (
    isPersonHidden(h, canon, card.networkIdentity?.party?.ref) ||
    isPersonHidden(h, canon, card.mailParty?.ref)
  ) {
    return true;
  }
  if (
    card.subject !== undefined &&
    card.subject !== null &&
    card.subject !== "" &&
    isRefHidden(h, canon, card.subject)
  ) {
    return true;
  }
  if (
    card.likelyPeople?.some((p) => isPersonHidden(h, canon, p.ref)) === true ||
    card.suggestedPeople?.some((p) => isPersonHidden(h, canon, p.ref)) ===
      true ||
    card.voiceGuesses?.some((g) => isPersonHidden(h, canon, g.person.ref)) ===
      true
  ) {
    return true;
  }
  return false;
}

/** Whether a bare or `life:`-prefixed ref (`person:…`, `chat:…`, `matter_…`) names a hidden subject. Pure. */
export function isRefHidden(
  h: HiddenSubjects,
  canon: CanonOf,
  rawRef: string | null | undefined
): boolean {
  if (
    rawRef === undefined ||
    rawRef === null ||
    rawRef === "" ||
    !hasAnyHidden(h)
  ) {
    return false;
  }
  const ref = rawRef.startsWith("life:") ? rawRef.slice(5) : rawRef;
  if (ref.startsWith("person:")) {
    const slash = ref.indexOf("/");
    const base = slash === -1 ? ref : ref.slice(0, slash);
    return isPersonHidden(h, canon, base);
  }
  if (ref.startsWith("matter_")) {
    const slash = ref.indexOf("/");
    const base = slash === -1 ? ref : ref.slice(0, slash);
    return h.matters.has(base);
  }
  if (ref.startsWith("chat:")) {
    return h.chats.has(ref);
  }
  return false;
}

/** Reads `chat-marks.json` directly without depending on `host/messaging`, for lower layers (`host/open-requests`). */
export function readChatMarksFileNow(): ChatMarksFile {
  return ChatMarksFile.parse(
    readJson(CHAT_MARKS_PATH) ?? {
      changed: [],
      chats: {},
      filters: [],
      people: {},
      seq: 0,
      sources: {},
    }
  );
}

/** Reads current marks and people once to evaluate hidden subjects outside the chat fold. */
export async function readHiddenSubjectsNow() {
  const marks = readChatMarksFileNow();
  const people = await readPeople();
  return {
    hidden: hiddenSubjectsOf(marks, people.canon),
    marks,
    people,
    personOfHandle: (channel: string, handle: string | null | undefined) => {
      if (handle === undefined || handle === null || handle === "") {
        return null;
      }
      const parsed = SourceName.safeParse(channel);
      return parsed.success ? people.resolve(handle, parsed.data) : null;
    },
    stamp: hiddenStampOf(marks),
  };
}
