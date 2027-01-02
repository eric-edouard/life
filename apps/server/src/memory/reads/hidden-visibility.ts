import { join } from "node:path";

import { clock } from "../../core/clock";
import { readJson, readJsonIfThere } from "../../core/files";
import { LIFE_STATE_DIR } from "../../core/paths";
import { parseSourcedRef, SourceName } from "../../core/source-name";
import { ChatMarksFile } from "../../records/chat-mark";
import { sourcesOfMatter } from "../../records/matter-event";
import { ME } from "../../records/people-file";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import { isMailAddress } from "../../sources/shared/normalize";
import { sourceRefOf } from "../corrections/deletions";
import {
  readMergedInto,
  readUnmergedMatters,
  requireCurrentMatters,
} from "../matters/matter-index-reads";
import type { People } from "../people/read-people";
import { readPeople } from "../people/read-people";
import { chatRefOf } from "../refs/refs";
import { enabledSources } from "../units/sources";
import type {
  CanonOf,
  HiddenSubjects,
  MatterLinkContext,
  MessagingLookup,
} from "./hidden-matter-links";
import {
  affectedMatterIdsOf,
  chatRefOfMessageOf,
  foldChatRef,
  isPersonHidden,
  NO_HIDDEN,
  personOfChatKey,
} from "./hidden-matter-links";

export {
  affectedMatterIdsOf,
  type CanonOf,
  chatRefOfMessageOf,
  foldChatRef,
  type HiddenSubjects,
  isPersonHidden,
  type MatterLinkContext,
  NO_HIDDEN,
  personOfChatKey,
} from "./hidden-matter-links";

// Reversible visibility hides ("Hide in Life", V10): evaluated strictly at user-facing presentation and notification
// boundaries, using resolved stable identities only (never substring matching). Capture, archiving, memory, agent
// retrieval, obligations and sends stay untouched.

const OWNER_REF = `person:${ME}`;
const CHAT_MARKS_PATH = join(LIFE_STATE_DIR, "chat-marks.json");

const defaultMessagingOf: MessagingLookup = (source) =>
  enabledSources().find((d) => d.name === source)?.messaging;

/** Caches each source's `MessagingReads` and `readChatKeyOf()` rule for one read pass. */
export function cachedMessagingOf(
  messagingOf: MessagingLookup = defaultMessagingOf
): MessagingLookup {
  const kept = new Map<string, MessagingReads | undefined>();
  return (source) => {
    if (!kept.has(source)) {
      const m = messagingOf(source);
      let rule: ((key: string) => string) | undefined;
      kept.set(
        source,
        m && {
          ...m,
          readChatKeyOf: () => {
            rule ??= m.readChatKeyOf();
            return rule;
          },
        }
      );
    }
    return kept.get(source);
  };
}

/** Canonicalizes a stored `chat:<source>|<key>` ref through its source's `readChatKeyOf`. */
export function foldStoredChatRef(
  messagingOf: MessagingLookup,
  ref: string
): string {
  const parsed = parseSourcedRef(ref);
  if ("error" in parsed || parsed.kind !== "chat") {
    return ref;
  }
  return foldChatRef(messagingOf, parsed.source, parsed.chat);
}

/** Extracts canonical hidden people, folded hidden chats and hidden matters from `marks`. Pure. */
export function hiddenSubjectsOf(
  marks: Pick<ChatMarksFile, "chats" | "matters" | "people">,
  canon: CanonOf = (ref) => ref,
  foldChat: (ref: string) => string = (ref) => ref
): HiddenSubjects {
  const people = new Set<string>();
  for (const [ref, m] of Object.entries(marks.people)) {
    if (m.hiddenInLife === true) {
      const canonical = canon(ref);
      if (canonical !== OWNER_REF) people.add(canonical);
    }
  }
  const chats = new Set<string>();
  for (const [ref, m] of Object.entries(marks.chats)) {
    if (m.hiddenInLife === true) chats.add(foldChat(ref));
  }
  const matters = new Set<string>();
  for (const [id, m] of Object.entries(marks.matters ?? {})) {
    if (m.hiddenInLife === true) matters.add(id);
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

/** Whether a matter ID is hidden explicitly or implicitly via linked hidden people/chats. Pure. */
export function isMatterIdHiddenOf(
  h: HiddenSubjects,
  id: string | null | undefined,
  affectedMatters?: ReadonlySet<string>,
  mergedInto?: (id: string) => string
): boolean {
  if (id === undefined || id === null || id === "") return false;
  if (h.matters.has(id) || affectedMatters?.has(id) === true) return true;
  const canonical = mergedInto?.(id);
  return (
    canonical !== undefined &&
    canonical !== id &&
    (h.matters.has(canonical) || affectedMatters?.has(canonical) === true)
  );
}

/** Whether a matter is hidden (explicitly, via linked hidden people/chats, or because a resolved party on it is hidden). Pure. */
export function isMatterHidden(
  h: HiddenSubjects,
  canon: CanonOf,
  matter: MatterVisibilityTarget,
  affectedMatters?: ReadonlySet<string>,
  mergedInto?: (id: string) => string
): boolean {
  if (isMatterIdHiddenOf(h, matter.id, affectedMatters, mergedInto)) {
    return true;
  }
  if (isPersonHidden(h, canon, matter.onlyParty?.ref)) return true;
  return Object.values(matter.people ?? {}).some(
    (list) => list?.some((p) => isPersonHidden(h, canon, p.ref)) === true
  );
}

/** Minimal request shape needed for visibility checks across open requests, thread cards and pushes. */
export interface RequestVisibilityTarget {
  readonly draft?: {
    readonly cc?: string | null;
    readonly channel?: string | null;
    readonly chat?: string | null;
    readonly to?: string | null;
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
  /** Non-explicit matter IDs linked to hidden people or hidden chats. */
  readonly affectedMatters?: ReadonlySet<string>;
  /** Folded chat ref for a draft's `(channel, chat)`. */
  readonly chatRefOfDraft?: (channel: string, chat: string) => string;
  /** Folded chat ref for a `msg:<source>|<id>` ref, if any. */
  readonly chatRefOfMessage?: (source: SourceName, id: string) => string | null;
  /** Canonicalizes a stored/cited `chat:<source>|<key>` ref. */
  readonly foldChatRef?: (ref: string) => string;
  /** Whether a step/source ref belongs to an explicitly or implicitly hidden matter. */
  readonly isStepOnHiddenMatter?: (ref: string) => boolean;
  /** Follows merged matter chains (`readMergedInto`). */
  readonly mergedInto?: (id: string) => string;
  /** Resolved 1:1 person ref for a draft's `(channel, chat)`, if any. */
  readonly personOfDraft?: (channel: string, chat: string) => string | null;
  /** Resolves a mail recipient address on `channel` (`gmail` / `mail`) to a person ref, if known. */
  readonly resolveMailAddress?: (
    channel: string,
    address: string
  ) => string | null;
}

function mailAddressesOf(raw: string | null | undefined): string[] {
  if (raw === undefined || raw === null || raw === "") return [];
  return raw.split(",").flatMap((part) => {
    const trimmed = part.trim();
    const angle = /<([^<>]+)>/.exec(trimmed)?.[1]?.trim() ?? trimmed;
    return isMailAddress(angle) ? [angle] : [];
  });
}

/** Whether a card / request targets a hidden person, chat or matter. Pure. */
export function isRequestHidden(
  h: HiddenSubjects,
  canon: CanonOf,
  card: RequestVisibilityTarget,
  resolvers: RequestVisibilityResolvers = {}
): boolean {
  if (!hasAnyHidden(h)) return false;
  if (
    card.matter !== undefined &&
    card.matter !== null &&
    (isMatterIdHiddenOf(
      h,
      card.matter.id,
      resolvers.affectedMatters,
      resolvers.mergedInto
    ) ||
      isPersonHidden(h, canon, card.matter.onlyParty?.ref))
  ) {
    return true;
  }
  if (
    card.onMatters?.some((m) =>
      isMatterIdHiddenOf(
        h,
        m.id,
        resolvers.affectedMatters,
        resolvers.mergedInto
      )
    ) === true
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
    if (isChatHidden(h, canon, ref, directPerson)) return true;
  }
  if (
    (draftChannel === "gmail" || draftChannel === "mail") &&
    resolvers.resolveMailAddress !== undefined &&
    [
      ...mailAddressesOf(card.draft?.to),
      ...mailAddressesOf(card.draft?.cc),
    ].some((addr) =>
      isPersonHidden(
        h,
        canon,
        resolvers.resolveMailAddress?.(draftChannel, addr)
      )
    )
  ) {
    return true;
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
    (isRefHidden(h, canon, card.subject, resolvers) ||
      resolvers.isStepOnHiddenMatter?.(card.subject) === true)
  ) {
    return true;
  }
  return (
    card.likelyPeople?.some((p) => isPersonHidden(h, canon, p.ref)) === true ||
    card.suggestedPeople?.some((p) => isPersonHidden(h, canon, p.ref)) ===
      true ||
    card.voiceGuesses?.some((g) => isPersonHidden(h, canon, g.person.ref)) ===
      true
  );
}

/** Whether a bare or `life:`-prefixed ref (`person:…`, `chat:…`, `matter_…`, `msg:…`) names a hidden subject. Pure. */
export function isRefHidden(
  h: HiddenSubjects,
  canon: CanonOf,
  rawRef: string | null | undefined,
  resolvers: RequestVisibilityResolvers = {}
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
    return isPersonHidden(h, canon, ref.split("/")[0]);
  }
  if (ref.startsWith("matter_")) {
    return isMatterIdHiddenOf(
      h,
      ref.split("/")[0],
      resolvers.affectedMatters,
      resolvers.mergedInto
    );
  }
  if (ref.startsWith("chat:")) {
    const folded = resolvers.foldChatRef?.(ref) ?? ref;
    const parsed = parseSourcedRef(ref);
    const directPerson =
      !("error" in parsed) && parsed.kind === "chat"
        ? (resolvers.personOfDraft?.(parsed.source, parsed.chat) ?? null)
        : null;
    return isChatHidden(h, canon, folded, directPerson);
  }
  if (ref.startsWith("msg:") && resolvers.chatRefOfMessage !== undefined) {
    const parsed = parseSourcedRef(ref);
    if (!("error" in parsed) && parsed.kind === "message") {
      const chatRef = resolvers.chatRefOfMessage(parsed.source, parsed.message);
      if (chatRef !== null) {
        const chatParsed = parseSourcedRef(chatRef);
        const directPerson =
          !("error" in chatParsed) && chatParsed.kind === "chat"
            ? (resolvers.personOfDraft?.(chatParsed.source, chatParsed.chat) ??
              null)
            : null;
        return isChatHidden(h, canon, chatRef, directPerson);
      }
    }
  }
  return false;
}

/** Reads `chat-marks.json` directly without depending on `host/messaging`, for lower layers (`host/open-requests`). */
export function readChatMarksFileNow({
  /** Throws on a file that is there and can't be read, rather than say he hid nothing. */
  mustRead = false,
} = {}): ChatMarksFile {
  const read = mustRead ? readJsonIfThere : readJson;
  return ChatMarksFile.parse(
    read(CHAT_MARKS_PATH) ?? {
      changed: [],
      chats: {},
      filters: [],
      people: {},
      seq: 0,
      sources: {},
    }
  );
}

/** Canonical visibility snapshot read once per request/pass across all user-facing server surfaces. */
export interface HiddenVisibilityNow {
  readonly affectedMatters: ReadonlySet<string>;
  readonly hidden: HiddenSubjects;
  readonly isMatterHidden: (matter: MatterVisibilityTarget) => boolean;
  readonly isMatterIdHidden: (id: string | null | undefined) => boolean;
  readonly isPersonHidden: (ref: string | null | undefined) => boolean;
  readonly isRefHidden: (ref: string | null | undefined) => boolean;
  readonly isRequestHidden: (card: RequestVisibilityTarget) => boolean;
  readonly marks: ChatMarksFile;
  readonly people?: People;
  readonly resolvers: RequestVisibilityResolvers;
  readonly stamp: string;
}

/** Reads current marks, folded chat keys, canonical people and linked matters once to evaluate canonical visibility. */
export async function readHiddenSubjectsNow(
  now = clock(),
  messaging?: MessagingLookup,
  /** Throws rather than answer from an index that may not know yet what a hidden matter rests on: a search can't take back what it showed. */
  { mustBeCurrent = false } = {}
): Promise<HiddenVisibilityNow> {
  const marks = readChatMarksFileNow();
  const baseStamp = hiddenStampOf(marks);
  if (!hasAnyHidden(hiddenSubjectsOf(marks))) {
    return {
      affectedMatters: new Set(),
      hidden: NO_HIDDEN,
      isMatterHidden: () => false,
      isMatterIdHidden: () => false,
      isPersonHidden: () => false,
      isRefHidden: () => false,
      isRequestHidden: () => false,
      marks,
      resolvers: {},
      stamp: baseStamp,
    };
  }
  const messagingOf = cachedMessagingOf(messaging);
  const people = await readPeople();
  const foldChat = (ref: string) => foldStoredChatRef(messagingOf, ref);
  const hidden = hiddenSubjectsOf(marks, people.canon, foldChat);
  if (mustBeCurrent) {
    requireCurrentMatters();
  }
  const mergedInto = readMergedInto();
  const unmerged = readUnmergedMatters();
  const matterCtx: MatterLinkContext = {
    canon: people.canon,
    messagingOf,
    now,
    resolve: people.resolve,
  };
  const affectedMatters = affectedMatterIdsOf(hidden, unmerged, matterCtx);
  const isMatterIdHidden = (id: string | null | undefined): boolean =>
    isMatterIdHiddenOf(hidden, id, affectedMatters, mergedInto);
  const hiddenStepRefs = new Set<string>(
    unmerged.flatMap((m) =>
      isMatterIdHidden(m.id)
        ? [
            ...sourcesOfMatter(m),
            ...m.steps.flatMap((step) => step.refs),
            ...(m.closingRefs ?? []),
            ...(m.closed?.refs ?? []),
          ].flatMap((r) => [r.ref, sourceRefOf(r.channel, r.ref)])
        : []
    )
  );
  const resolvers: RequestVisibilityResolvers = {
    affectedMatters,
    chatRefOfDraft: (channel, chat) => foldChatRef(messagingOf, channel, chat),
    chatRefOfMessage: chatRefOfMessageOf(messagingOf),
    foldChatRef: foldChat,
    isStepOnHiddenMatter: (ref) => hiddenStepRefs.has(ref),
    mergedInto,
    personOfDraft: (channel, chat) =>
      personOfChatKey(channel, chat, people, messagingOf, now),
    resolveMailAddress: (channel, address) => {
      const parsed = SourceName.safeParse(channel);
      return parsed.success ? people.resolve(address, parsed.data) : null;
    },
  };
  return {
    affectedMatters,
    hidden,
    isMatterHidden: (matter) =>
      isMatterHidden(hidden, people.canon, matter, affectedMatters, mergedInto),
    isMatterIdHidden,
    isPersonHidden: (ref) => isPersonHidden(hidden, people.canon, ref),
    isRefHidden: (ref) => isRefHidden(hidden, people.canon, ref, resolvers),
    isRequestHidden: (card) =>
      isRequestHidden(hidden, people.canon, card, resolvers),
    marks,
    people,
    resolvers,
    stamp: JSON.stringify([baseStamp, [...affectedMatters].toSorted(byCode)]),
  };
}
