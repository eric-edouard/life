import { redact } from "../../core/redact";
import { chatMessagesShownOf } from "../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../../memory/corrections/hidden-sources";
import { messageWordsOf } from "../../memory/units/read-files";
import type { PluginHostReadContext } from "../../plugins/contract";
import type { ChatMessage } from "../../wire/chat-message";
import type { ChatEntry, ChatFoldNow } from "./chat-fold";
import { chatFoldReader } from "./chat-fold";
import { chatRowsOf, personOfChat } from "./chat-list";
import type { CanonOf, HiddenVisibilityNow } from "./hidden-in-life";
import {
  hasAnyHidden,
  isChatHidden,
  isGroupSenderHidden,
  readHiddenSubjectsNow,
} from "./hidden-in-life";

const MESSAGES_DEFAULT_LIMIT = 20;
const MESSAGES_MAX_LIMIT = 50;
const CHAT_DEFAULT_LIMIT = 30;
const CHAT_MAX_LIMIT = 100;
const PER_CHAT_READ_LIMIT = 20;

const clampLimit = (value: unknown, fallback: number, max: number): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(1, Math.floor(value)), max)
    : fallback;

export interface PluginMessageItem {
  at: string;
  chat: string;
  deleted?: true;
  fromMe: boolean;
  id: string;
  sender: string;
  source: string;
  text: string;
}

export interface PluginChatReadResult {
  chat: string;
  isGroup: boolean;
  messages: PluginMessageItem[];
  name: string;
  source: string;
}

interface PrivacySnapshot {
  hiddenSources: readonly string[];
  visibility: Pick<HiddenVisibilityNow, "hidden" | "people"> & {
    canon?: CanonOf;
  };
}

const canonOf = (fold: ChatFoldNow, privacy: PrivacySnapshot): CanonOf =>
  privacy.visibility.canon ??
  privacy.visibility.people?.canon ??
  fold.people.canon ??
  ((ref) => ref);

function formatMessage(
  m: ChatMessage,
  entry: ChatEntry,
  chatName: string
): PluginMessageItem {
  const sender = m.fromMe
    ? "me"
    : redact(m.senderName ?? (entry.summary.isGroup ? m.sender : chatName));
  if (m.deleted !== null) {
    return {
      at: m.at,
      chat: entry.ref,
      deleted: true,
      fromMe: m.fromMe,
      id: messageRefOf(entry.source, m.id),
      sender,
      source: entry.source,
      text: "",
    };
  }
  const words = messageWordsOf(m.text);
  const text = words ? redact(words) : m.kind === "text" ? "" : `[${m.kind}]`;
  return {
    at: m.at,
    chat: entry.ref,
    fromMe: m.fromMe,
    id: messageRefOf(entry.source, m.id),
    sender,
    source: entry.source,
    text,
  };
}

function visibleMessagesOf(
  fold: ChatFoldNow,
  entry: ChatEntry,
  privacy: PrivacySnapshot,
  limit: number
): ChatMessage[] {
  const hiddenIds = new Set(fold.marks[entry.ref]?.hidden);
  const { hidden } = privacy.visibility;
  const canon = canonOf(fold, privacy);
  const raw =
    fold
      .messagingOf(entry.source)
      ?.page(entry.summary.chat, {}, Math.min(limit * 2, 200)) ?? [];
  return chatMessagesShownOf(entry.source, raw, fold.deletions)
    .filter((m) => {
      if (hiddenIds.has(m.id)) {
        return false;
      }
      if (
        entry.summary.isGroup &&
        hasAnyHidden(hidden) &&
        !m.fromMe &&
        isGroupSenderHidden(
          hidden,
          canon,
          fold.people.resolve(m.sender, entry.source)
        )
      ) {
        return false;
      }
      return true;
    })
    .slice(0, limit);
}

function isEntryHidden(
  fold: ChatFoldNow,
  entry: ChatEntry,
  privacy: PrivacySnapshot
): boolean {
  if (isSourceHidden(entry.source, privacy.hiddenSources)) {
    return true;
  }
  const { hidden } = privacy.visibility;
  const canon = canonOf(fold, privacy);
  return (
    hasAnyHidden(hidden) &&
    isChatHidden(hidden, canon, entry.ref, personOfChat(entry, fold.people))
  );
}

/**
 * Reads recent visible messages for a plugin (`host.memoryRead` scope `"messages"`),
 * enforcing hidden sources, hidden subjects/senders, owner deletions, hidden-in-Life messages, and `allowedChats`.
 */
export function readPluginMessagesFromFold(
  fold: ChatFoldNow,
  query: Record<string, unknown>,
  ctx: PluginHostReadContext | undefined,
  privacy: PrivacySnapshot
): PluginMessageItem[] {
  const limit = clampLimit(
    query.limit,
    MESSAGES_DEFAULT_LIMIT,
    MESSAGES_MAX_LIMIT
  );
  const allowed =
    ctx?.allowedChats !== undefined && ctx.allowedChats !== null
      ? new Set(ctx.allowedChats)
      : null;
  const chatFilter =
    typeof query.chat === "string" && query.chat.trim().length > 0
      ? query.chat.trim()
      : null;
  const sourceFilter =
    typeof query.source === "string" && query.source.trim().length > 0
      ? query.source.trim()
      : null;

  const rows = chatRowsOf(fold, false)
    .filter((r): r is typeof r & { ref: string } => {
      if (r.ref === null) {
        return false;
      }
      if (allowed !== null && !allowed.has(r.ref)) {
        return false;
      }
      if (chatFilter !== null && r.ref !== chatFilter) {
        return false;
      }
      if (sourceFilter !== null && r.source !== sourceFilter) {
        return false;
      }
      const entry = fold.entries.get(r.ref);
      return entry !== undefined && !isEntryHidden(fold, entry, privacy);
    })
    .toSorted(
      (a, b) =>
        Date.parse(b.last.at) - Date.parse(a.last.at) ||
        a.ref.localeCompare(b.ref)
    );

  const perChat =
    chatFilter !== null ? limit : Math.min(limit, PER_CHAT_READ_LIMIT);
  const collected: PluginMessageItem[] = [];
  for (const row of rows) {
    const entry = fold.entries.get(row.ref);
    if (!entry) {
      continue;
    }
    const msgs = visibleMessagesOf(fold, entry, privacy, perChat);
    for (const m of msgs) {
      collected.push(formatMessage(m, entry, row.name));
    }
    if (chatFilter === null && collected.length >= limit * 2) {
      break;
    }
  }
  return collected
    .toSorted(
      (a, b) => Date.parse(b.at) - Date.parse(a.at) || a.id.localeCompare(b.id)
    )
    .slice(0, limit);
}

/**
 * Reads visible messages of a single chat for a plugin (`host.memoryRead` scope `"chat"`),
 * enforcing hidden sources, hidden subjects/senders, owner deletions, hidden-in-Life messages, and `allowedChats`.
 */
export function readPluginChatFromFold(
  fold: ChatFoldNow,
  query: Record<string, unknown>,
  ctx: PluginHostReadContext | undefined,
  privacy: PrivacySnapshot
): PluginChatReadResult | null {
  const chatRef =
    typeof query.chat === "string" && query.chat.trim().length > 0
      ? query.chat.trim()
      : null;
  if (chatRef === null) {
    return null;
  }
  if (
    ctx?.allowedChats !== undefined &&
    ctx.allowedChats !== null &&
    !ctx.allowedChats.includes(chatRef)
  ) {
    return null;
  }
  const entry = fold.entries.get(chatRef);
  if (!entry || isEntryHidden(fold, entry, privacy)) {
    return null;
  }
  const limit = clampLimit(query.limit, CHAT_DEFAULT_LIMIT, CHAT_MAX_LIMIT);
  const name = redact(
    entry.summary.name ??
      (entry.summary.members.join(", ") || entry.summary.chat)
  );
  const messages = visibleMessagesOf(fold, entry, privacy, limit).map((m) =>
    formatMessage(m, entry, name)
  );
  return {
    chat: entry.ref,
    isGroup: entry.summary.isGroup,
    messages,
    name,
    source: entry.source,
  };
}

/** Creates a lazy host messaging reader for plugin `messages` and `chat` scopes. */
export function createPluginMessagingReader() {
  let foldReader: ReturnType<typeof chatFoldReader> | null = null;
  const readNow = async () => {
    foldReader ??= chatFoldReader();
    const [fold, visibility] = await Promise.all([
      foldReader(),
      readHiddenSubjectsNow(),
    ]);
    return {
      fold,
      privacy: {
        hiddenSources: hiddenSourcesNow(),
        visibility,
      },
    };
  };
  return {
    async readChat(
      query: Record<string, unknown>,
      ctx?: PluginHostReadContext
    ): Promise<PluginChatReadResult | null> {
      const { fold, privacy } = await readNow();
      return readPluginChatFromFold(fold, query, ctx, privacy);
    },
    async readMessages(
      query: Record<string, unknown>,
      ctx?: PluginHostReadContext
    ): Promise<PluginMessageItem[]> {
      const { fold, privacy } = await readNow();
      return readPluginMessagesFromFold(fold, query, ctx, privacy);
    },
  };
}
