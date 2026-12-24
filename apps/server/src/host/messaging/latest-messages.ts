import { z } from "zod";

import { sliceWellFormedOf } from "../../core/clip-words";
import { clock } from "../../core/clock";
import { redact } from "../../core/redact";
import { chatMessagesShownOf } from "../../memory/corrections/chat-deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../../memory/corrections/hidden-sources";
import { localTime } from "../../memory/time/zone-store";
import type { ChatMessage } from "../../wire/chat-message";
import type { ChatEntry, ChatFoldNow } from "./chat-fold";
import type { ChatRow } from "./chat-list";
import { chatRowsOf } from "./chat-list";

// The newest chat messages for Ask Life (`main-session-digest.ts`, `POST /latest-messages`): picked from single-chat
// rows (`chatRowsOf(fold, false)`), filtered by the owner's own choices (archived, muted in Life or the app, caught by
// a filter, hidden source), read fresh from each source, deletions and hidden messages dropped, redacted, then clipped.
// Never uses `last.preview`: it is clipped before redaction and skips hidden messages.

export const LATEST_CHAT_MAX = 10;
export const LATEST_MSG_MAX = 3;
export const LATEST_TEXT_MAX = 120;
const READ_LIMIT = 30;

export const LatestMessage = z.object({
  at: z.string(),
  text: z.string(),
  who: z.string(),
});
export type LatestMessage = z.infer<typeof LatestMessage>;

export const LatestChat = z.object({
  app: z.string(),
  isGroup: z.boolean(),
  lastAt: z.string(),
  lastId: z.string(),
  messages: z.array(LatestMessage),
  name: z.string(),
  ref: z.string(),
  unread: z.number().int().min(0),
  who: z.enum(["person", "organization", "unknown"]),
});
export type LatestChat = z.infer<typeof LatestChat>;

export const LatestMessages = z.object({
  chats: z.array(LatestChat),
  more: z.number().int().min(0),
  seen: z.record(z.string(), z.string()),
});
export type LatestMessages = z.infer<typeof LatestMessages>;

export const LatestMessagesQuery = z
  .object({
    known: z.record(z.string(), z.string()).optional(),
  })
  .strict();

const isMutedAt = (mutedUntil: string | null | undefined, now: Date) =>
  mutedUntil === "always" ||
  (mutedUntil !== null &&
    mutedUntil !== undefined &&
    Date.parse(mutedUntil) > now.getTime());

const clipAfterRedact = (raw: string): string => {
  const safe = redact(raw);
  return safe.length > LATEST_TEXT_MAX
    ? `${sliceWellFormedOf(safe, LATEST_TEXT_MAX - 1)}…`
    : safe.toWellFormed();
};

const nonTextWordOf = (m: ChatMessage): string => {
  if (m.unavailable) {
    return `[${m.unavailable.kind}]`;
  }
  if (m.call) {
    return m.call.missed ? "[missed call]" : "[call]";
  }
  if (m.kind !== "text") {
    return `[${m.kind}]`;
  }
  return m.link?.url !== undefined ? clipAfterRedact(m.link.url) : "";
};

const messageLineOf = (
  m: ChatMessage,
  entry: ChatEntry,
  chatName: string
): LatestMessage => ({
  at: localTime(m.at),
  text: m.text.trim() ? clipAfterRedact(m.text) : nonTextWordOf(m),
  who: m.fromMe
    ? "me"
    : redact(m.senderName ?? (entry.summary.isGroup ? m.sender : chatName)),
});

/**
 * Picks eligible chats from `chatRowsOf(fold, false)`, reads each chosen chat's newest messages from its source, drops
 * deleted and hidden messages, redacts, then clips. With `known`, only chats whose newest message id differs are read
 * and returned (up to 10, with `more` counting the rest); `seen` always holds every eligible chat's newest id.
 */
export function latestMessagesOf(
  fold: ChatFoldNow,
  options: {
    hidden?: readonly string[];
    known?: Readonly<Record<string, string>>;
    now?: Date;
  } = {}
): LatestMessages {
  const now = options.now ?? clock();
  const hiddenSources = options.hidden ?? hiddenSourcesNow();
  const isAnyFilterOn = fold.filtering.filters.some((f) => f.on);
  const appLabel = new Map(
    fold.sources.map((s) => [s.name as string, s.label])
  );

  const eligible = chatRowsOf(fold, false)
    .filter((r): r is ChatRow & { ref: string } => {
      if (r.ref === null) {
        return false;
      }
      if (r.marks.archived || r.caught.length > 0) {
        return false;
      }
      if (r.network.archived === true) {
        return false;
      }
      if (isMutedAt(r.marks.mutedUntil, now)) {
        return false;
      }
      if (isMutedAt(r.network.mutedUntil, now)) {
        return false;
      }
      if (isSourceHidden(r.source, hiddenSources)) {
        return false;
      }
      return true;
    })
    .toSorted(
      (a, b) =>
        Date.parse(b.last.at) - Date.parse(a.last.at) ||
        a.ref.localeCompare(b.ref)
    );

  const seen: Record<string, string> = {};
  for (const r of eligible) {
    seen[r.ref] = r.last.id;
  }

  const known = options.known;
  const candidates = known
    ? eligible.filter((r) => known[r.ref] !== r.last.id)
    : eligible;

  const chats: LatestChat[] = [];
  let inspected = 0;
  for (const r of candidates) {
    if (chats.length >= LATEST_CHAT_MAX) {
      break;
    }
    inspected += 1;
    const entry = fold.entries.get(r.ref);
    if (!entry) {
      continue;
    }
    const who = r.partyKind ?? "unknown";
    const name = redact(r.name);
    const reading = fold.filtering.readings[r.ref];
    // While a filter is on, an unknown sender with no active filter reading shows metadata without words.
    if (isAnyFilterOn && who === "unknown" && (!reading || reading.letGo)) {
      chats.push({
        app: appLabel.get(r.source) ?? r.source,
        isGroup: r.isGroup,
        lastAt: localTime(r.last.at),
        lastId: r.last.id,
        messages: [],
        name,
        ref: r.ref,
        unread: r.unread,
        who,
      });
      continue;
    }
    const hiddenIds = new Set(fold.marks[r.ref]?.hidden);
    const raw =
      fold
        .messagingOf(entry.source)
        ?.page(entry.summary.chat, {}, READ_LIMIT) ?? [];
    const shown = chatMessagesShownOf(entry.source, raw, fold.deletions)
      .filter((m) => !hiddenIds.has(m.id))
      .slice(0, LATEST_MSG_MAX);
    if (shown.length === 0) {
      continue;
    }
    const [newest] = shown;
    if (!newest) {
      continue;
    }
    chats.push({
      app: appLabel.get(r.source) ?? r.source,
      isGroup: r.isGroup,
      lastAt: localTime(newest.at),
      lastId: r.last.id,
      messages: shown.toReversed().map((m) => messageLineOf(m, entry, name)),
      name,
      ref: r.ref,
      unread: r.unread,
      who,
    });
  }

  return {
    chats,
    more: Math.max(0, candidates.length - inspected),
    seen,
  };
}
