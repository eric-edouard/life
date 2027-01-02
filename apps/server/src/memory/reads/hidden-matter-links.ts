import { parseSourcedRef, SourceName } from "../../core/source-name";
import type { MatterNow } from "../../records/matter-event";
import {
  activeWaitsOfMatter,
  sourcesOfMatter,
} from "../../records/matter-event";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { People } from "../people/read-people";
import { chatRefOf } from "../refs/refs";
import { isReplyMatterKeyOf } from "../replies/reply-matter";
import { idPartsOfSource, isDirect, sourceByName } from "../units/sources";
import { UNKNOWN } from "../units/units";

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
export type MessagingLookup = (source: string) => MessagingReads | undefined;

/** Folds a raw chat key through its source's canonical key rule (`readChatKeyOf`). */
export const foldChatKey = (
  messagingOf: MessagingLookup,
  source: string,
  rawChat: string
): string => messagingOf(source)?.readChatKeyOf()(rawChat) ?? rawChat;

/** Canonical folded `chat:<source>|<key>` ref for `(source, rawChat)`. */
export const foldChatRef = (
  messagingOf: MessagingLookup,
  source: string,
  rawChat: string
): string => chatRefOf(source, foldChatKey(messagingOf, source, rawChat));

/** Whether resolved `ref` is hidden in Life (strict identity, never substring). Pure. */
export const isPersonHidden = (
  h: HiddenSubjects,
  canon: CanonOf,
  ref: string | null | undefined
): boolean =>
  ref !== undefined && ref !== null && ref !== "" && h.people.has(canon(ref));

/**
 * Resolves the direct 1:1 person ref for `(channel, rawChat)` via its folded chat summary (never treating a raw chat
 * ID as a handle). Falls back to the source's verified 1:1 `handleOf` only when no summary exists and the chat is 1:1.
 */
export function personOfChatKey(
  channel: string,
  rawChat: string,
  people: Pick<People, "resolve">,
  messagingOf: MessagingLookup,
  now: Date
): string | null {
  const descriptor = sourceByName(channel);
  if (!descriptor) return null;
  const source = descriptor.name;
  const m = messagingOf(source);
  const key = m ? m.readChatKeyOf()(rawChat) : rawChat;
  if (m) {
    const summary = m
      .chatList(now, undefined, { chats: [key], only: true })
      .find((c) => c.chat === key);
    if (summary !== undefined) {
      const member =
        !summary.isGroup && summary.members.length === 1
          ? summary.members[0]
          : undefined;
      return member !== undefined ? people.resolve(member, source) : null;
    }
  }
  if (!isDirect(source, key, 1)) return null;
  const handle = descriptor.handleOf?.(key);
  return handle !== undefined && handle !== ""
    ? people.resolve(handle, source)
    : null;
}

/** The visibility resolver for a message's chat: its folded chat ref, or null when the message names none. */
export const chatRefOfMessageOf =
  (messagingOf: MessagingLookup) =>
  (source: SourceName, id: string): string | null => {
    const chat =
      idPartsOfSource(source, id)?.chat ??
      messagingOf(source)?.chatOfMessage?.(id);
    return chat !== undefined && chat !== ""
      ? foldChatRef(messagingOf, source, chat)
      : null;
  };

/** Extracts the `(source, chat)` pair referenced by a stored `RawRef`, when it names a chat or chat message. */
function chatOfRawRef(
  rawRef: string,
  fallbackChannel: string | undefined,
  messagingOf: MessagingLookup
): { chat: string; source: SourceName } | null {
  const stripped = rawRef.startsWith("life:") ? rawRef.slice(5) : rawRef;
  if (stripped.startsWith("chat:")) {
    const parsed = parseSourcedRef(stripped);
    return !("error" in parsed) && parsed.kind === "chat"
      ? { chat: parsed.chat, source: parsed.source }
      : null;
  }
  const body = stripped.startsWith("msg:") ? stripped.slice(4) : stripped;
  const bar = body.indexOf("|");
  const source = SourceName.safeParse(
    bar !== -1 ? body.slice(0, bar) : fallbackChannel
  ).data;
  const id = bar !== -1 ? body.slice(bar + 1) : body;
  if (source === undefined || id === "") return null;
  const chat =
    idPartsOfSource(source, id)?.chat ??
    messagingOf(source)?.chatOfMessage?.(id);
  return chat !== undefined && chat !== "" ? { chat, source } : null;
}

/** Context needed to evaluate whether stored matters link to hidden people or hidden chats. */
export interface MatterLinkContext {
  readonly canon: CanonOf;
  readonly messagingOf: MessagingLookup;
  readonly now: Date;
  readonly resolve: Pick<People, "resolve">["resolve"];
}

type StoredMatterForLink = Pick<
  MatterNow,
  | "closed"
  | "closingRefs"
  | "id"
  | "matterKey"
  | "people"
  | "primary"
  | "sources"
  | "steps"
  | "waits"
  | "watch"
  | "writers"
>;

const isHiddenActor = (
  hidden: HiddenSubjects,
  ctx: MatterLinkContext,
  actor: string | undefined,
  source?: SourceName
): boolean => {
  if (actor === undefined || actor === "") return false;
  if (actor.startsWith("person:")) {
    return isPersonHidden(hidden, ctx.canon, actor);
  }
  if (actor.startsWith(UNKNOWN)) {
    return isPersonHidden(
      hidden,
      ctx.canon,
      ctx.resolve(actor.slice(UNKNOWN.length), source)
    );
  }
  return false;
};

const isHiddenChatLink = (
  hidden: HiddenSubjects,
  ctx: MatterLinkContext,
  source: SourceName,
  rawChat: string
): boolean => {
  if (hidden.chats.has(foldChatRef(ctx.messagingOf, source, rawChat))) {
    return true;
  }
  if (hidden.people.size === 0) return false;
  return isPersonHidden(
    hidden,
    ctx.canon,
    personOfChatKey(
      source,
      rawChat,
      { resolve: ctx.resolve },
      ctx.messagingOf,
      ctx.now
    )
  );
};

const hiddenChatSourcesOf = (hidden: HiddenSubjects): SourceName[] =>
  [...hidden.chats].flatMap((href) => {
    const parsed = parseSourcedRef(href);
    return !("error" in parsed) && parsed.kind === "chat"
      ? [parsed.source]
      : [];
  });

function isWaitTriggerHidden(
  hidden: HiddenSubjects,
  ctx: MatterLinkContext,
  t: { channels?: string[]; chat?: string; person?: string },
  matterSources: ReadonlySet<SourceName>
): boolean {
  const triggerSources = (t.channels ?? []).flatMap((ch) => {
    const parsed = SourceName.safeParse(ch);
    return parsed.success ? [parsed.data] : [];
  });
  const triggerPerson = t.person;
  if (triggerPerson !== undefined && triggerPerson !== "") {
    if (isHiddenActor(hidden, ctx, triggerPerson, triggerSources[0])) {
      return true;
    }
    const resolved =
      triggerSources.length > 0
        ? triggerSources
            .map((s) => ctx.resolve(triggerPerson, s))
            .find((r) => r !== null)
        : ctx.resolve(triggerPerson);
    if (isPersonHidden(hidden, ctx.canon, resolved)) return true;
  }
  const triggerChat = t.chat;
  if (triggerChat === undefined || triggerChat === "") return false;
  if (triggerChat.startsWith("chat:")) {
    const parsed = parseSourcedRef(triggerChat);
    return (
      !("error" in parsed) &&
      parsed.kind === "chat" &&
      isHiddenChatLink(hidden, ctx, parsed.source, parsed.chat)
    );
  }
  const sourcesToCheck =
    triggerSources.length > 0
      ? triggerSources
      : matterSources.size > 0
        ? [...matterSources]
        : hiddenChatSourcesOf(hidden);
  return [...new Set(sourcesToCheck)].some((s) =>
    isHiddenChatLink(hidden, ctx, s, triggerChat)
  );
}

/**
 * Whether stored matter `matter` links to any hidden person or hidden chat (independent of explicit `hidden.matters`).
 * Checks canonical people, message writers, cited raw refs (messages/chats/actors), reply matter keys and wait triggers.
 */
export function isStoredMatterLinkedToHidden(
  hidden: HiddenSubjects,
  matter: StoredMatterForLink,
  ctx: MatterLinkContext
): boolean {
  if (hidden.people.size === 0 && hidden.chats.size === 0) return false;
  if (
    matter.people.some((p) => isPersonHidden(hidden, ctx.canon, p)) ||
    matter.writers?.some((w) => isHiddenActor(hidden, ctx, w.by, w.source)) ===
      true
  ) {
    return true;
  }
  const matterSources = new Set<SourceName>(
    (matter.writers ?? []).flatMap((w) =>
      w.source !== undefined && w.source !== "" ? [w.source] : []
    )
  );
  const allRefs = [
    ...sourcesOfMatter(matter),
    ...matter.steps.flatMap((s) => s.refs),
    ...(matter.closingRefs ?? []),
    ...(matter.closed?.refs ?? []),
  ];
  for (const r of allRefs) {
    const fallback =
      r.channel !== undefined && r.channel !== ""
        ? SourceName.safeParse(r.channel).data
        : undefined;
    if (fallback !== undefined) matterSources.add(fallback);
    if (isHiddenActor(hidden, ctx, r.by, fallback)) return true;
    const stripped = r.ref.startsWith("life:") ? r.ref.slice(5) : r.ref;
    if (stripped.startsWith("person:")) {
      if (isPersonHidden(hidden, ctx.canon, stripped.split("/")[0])) {
        return true;
      }
      continue;
    }
    const chatLink = chatOfRawRef(r.ref, r.channel, ctx.messagingOf);
    if (chatLink !== null) {
      matterSources.add(chatLink.source);
      if (isHiddenChatLink(hidden, ctx, chatLink.source, chatLink.chat)) {
        return true;
      }
    }
  }
  if (isReplyMatterKeyOf(matter.matterKey)) {
    const rawChat = matter.matterKey?.slice("reply:".length) ?? "";
    const primaryBody = matter.primary.ref.startsWith("msg:")
      ? matter.primary.ref.slice(4)
      : matter.primary.ref;
    const bar = primaryBody.indexOf("|");
    const primarySource =
      bar !== -1
        ? SourceName.safeParse(primaryBody.slice(0, bar)).data
        : undefined;
    if (primarySource !== undefined) matterSources.add(primarySource);
    if (
      [...matterSources].some((s) => isHiddenChatLink(hidden, ctx, s, rawChat))
    ) {
      return true;
    }
  }
  return activeWaitsOfMatter(matter).some(([, watch]) =>
    [...watch.triggers, ...(watch.standingTriggers ?? [])].some((t) =>
      isWaitTriggerHidden(hidden, ctx, t, matterSources)
    )
  );
}

/** Raw IDs of non-explicit matters linked to any hidden person or hidden chat, separate from explicit `hidden.matters`. */
export function affectedMatterIdsOf(
  hidden: HiddenSubjects,
  matters: readonly StoredMatterForLink[],
  ctx: MatterLinkContext
): Set<string> {
  const affected = new Set<string>();
  if (hidden.people.size === 0 && hidden.chats.size === 0) return affected;
  for (const m of matters) {
    if (
      !hidden.matters.has(m.id) &&
      isStoredMatterLinkedToHidden(hidden, m, ctx)
    ) {
      affected.add(m.id);
    }
  }
  return affected;
}
