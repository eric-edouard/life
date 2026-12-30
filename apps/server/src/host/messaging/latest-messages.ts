import { sliceWellFormedOf } from "../../core/clip-words";
import { clock, DAY } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { redact } from "../../core/redact";
import {
  chatMessagesShownOf,
  isChatMessageCut,
} from "../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import {
  hiddenSourcesNow,
  isSourceHidden,
} from "../../memory/corrections/hidden-sources";
import { localTime } from "../../memory/time/zone-store";
import { messageWordsOf } from "../../memory/units/read-files";
import { deletedReadOf, readySources } from "../../memory/units/sources";
import type { SourceEvent } from "../../records/source";
import type { Descriptor } from "../../sources/shared/contract";
import type { ChatMessage } from "../../wire/chat-message";
import { voiceNoteOf } from "../../wire/chat-message";
import type {
  LatestCall,
  LatestChat,
  LatestMessage,
  LatestMessages,
} from "../../wire/latest-messages-wire";
import { filterDigestOf } from "./chat-filter-change";
import { FILTERED_FOR, isJudged } from "./chat-filters";
import type { ChatEntry, ChatFoldNow } from "./chat-fold";
import type { ChatRow } from "./chat-list";
import { chatRowsOf } from "./chat-list";

// The newest chat messages for Ask Life (`main-session-digest.ts`, `POST /latest-messages`): picked from single-chat
// rows (`chatRowsOf(fold, false)`), filtered by the owner's own choices (archived, muted in Life or the app, caught by
// a filter, hidden source, newer than `FILTERED_FOR`), read fresh from each source, deletions and hidden messages dropped
// (a message deleted by its sender keeps only `deleted: true`), redacted, then clipped. Never uses `last.preview`: it
// is clipped before redaction and skips hidden messages.

export {
  LatestCall,
  LatestChat,
  LatestMessage,
  LatestMessages,
  LatestMessagesQuery,
} from "../../wire/latest-messages-wire";

export const LATEST_CHAT_MAX = 10;
export const LATEST_CALL_MAX = 10;
export const LATEST_MSG_MAX = 3;
export const LATEST_TEXT_MAX = 120;
export const LATEST_NAME_MAX = 80;
const GROUP_MEMBERS_SHOWN = 3;
const READ_LIMIT = 30;

const isMutedAt = (mutedUntil: string | null | undefined, now: Date) =>
  mutedUntil === "always" ||
  (mutedUntil !== null &&
    mutedUntil !== undefined &&
    Date.parse(mutedUntil) > now.getTime());

const clipAfterRedact = (raw: string, max = LATEST_TEXT_MAX): string => {
  const safe = redact(raw);
  return safe.length > max
    ? `${sliceWellFormedOf(safe, max - 1)}…`
    : safe.toWellFormed();
};

const chatNameOf = (r: ChatRow, entry: ChatEntry): string => {
  if (r.isGroup && (entry.summary.name === null || entry.summary.name === "")) {
    const { members } = entry.summary;
    const raw =
      members.length > GROUP_MEMBERS_SHOWN
        ? `${members.slice(0, GROUP_MEMBERS_SHOWN).join(", ")}, +${members.length - GROUP_MEMBERS_SHOWN}`
        : members.join(", ") || entry.summary.chat;
    return clipAfterRedact(raw, LATEST_NAME_MAX);
  }
  return clipAfterRedact(r.name, LATEST_NAME_MAX);
};

const nonTextWordOf = (
  m: ChatMessage,
  entry: ChatEntry,
  fold: ChatFoldNow,
  getFileTexts: () => ReadonlyMap<
    string,
    { durationMs?: number; text?: string }
  >
): string => {
  if (m.unavailable) {
    return `[${m.unavailable.kind}]`;
  }
  if (m.call) {
    return m.call.missed ? "[missed call]" : "[call]";
  }
  const note = voiceNoteOf(m);
  if (note && !isChatMessageCut(entry.source, m.id, fold.deletions)) {
    const transcript = getFileTexts().get(note.ref)?.text;
    if (transcript !== undefined && transcript.trim() !== "") {
      return clipAfterRedact(transcript);
    }
  }
  if (m.kind !== "text") {
    return `[${m.kind}]`;
  }
  const linkUrl = m.link?.url;
  return linkUrl !== undefined && linkUrl !== null
    ? clipAfterRedact(linkUrl)
    : "";
};

const messageLineOf = (
  m: ChatMessage,
  entry: ChatEntry,
  chatName: string,
  fold: ChatFoldNow,
  getFileTexts: () => ReadonlyMap<
    string,
    { durationMs?: number; text?: string }
  >
): LatestMessage => {
  const who = m.fromMe
    ? "me"
    : clipAfterRedact(
        m.senderName ?? (entry.summary.isGroup ? m.sender : chatName),
        LATEST_NAME_MAX
      );
  const base = {
    at: localTime(m.at),
    ...(m.fromMe ? { fromMe: true } : {}),
    who,
  };
  if (m.deleted !== null) {
    return { ...base, deleted: true, text: "" };
  }
  // Apple keeps an attachment as an invisible character in the text: no words.
  const words = messageWordsOf(m.text);
  return {
    ...base,
    text: words
      ? clipAfterRedact(words)
      : nonTextWordOf(m, entry, fold, getFileTexts),
  };
};

const seenTokenOf = (
  r: ChatRow & { ref: string },
  entry: ChatEntry,
  isWithheld: boolean
): string => {
  if (isWithheld) {
    return `withheld:${r.last.id}`;
  }
  const { edited } = entry.summary.last;
  return edited ? `${r.last.id}:e${edited.versions}` : r.last.id;
};

type LatestCallSource = Pick<Descriptor, "callsWith" | "label" | "name"> & {
  read?: (since: Date, before?: Date) => SourceEvent[];
};

/**
 * The last day's calls of the sources that hold only calls (`callsWith`: Phone & FaceTime), newest first; the other
 * apps' calls are in their chats. A source that can't be read gives none.
 */
export function latestCallsOf(
  known: Readonly<Record<string, string>> = {},
  {
    hidden = hiddenSourcesNow(),
    now = clock(),
    sources = readySources(),
  }: {
    hidden?: readonly string[];
    now?: Date;
    sources?: readonly LatestCallSource[];
  } = {}
): Pick<LatestMessages, "calls" | "seen"> {
  const recent = sources
    .flatMap((s) => {
      const { callsWith, read } = s;
      if (
        callsWith === undefined ||
        read === undefined ||
        isSourceHidden(s.name, hidden)
      ) {
        return [];
      }
      try {
        return deletedReadOf(s.name, read)(
          new Date(now.getTime() - DAY),
          now
        ).map((e) => ({ e, label: s.label, name: s.name }));
      } catch (error) {
        log("source.read", {
          ...errorOf(error),
          ok: false,
          source: s.name,
          what: "latest calls",
        });
        return [];
      }
    })
    .toSorted((a, b) => Date.parse(b.e.at) - Date.parse(a.e.at))
    .slice(0, LATEST_CALL_MAX)
    .map(({ e, label, name }) => ({
      call: {
        app: label,
        at: localTime(e.at),
        fromMe: e.fromMe,
        ref: messageRefOf(name, e.id),
        ...(e.phoneCall?.seconds === undefined
          ? {}
          : { seconds: e.phoneCall.seconds }),
        video: e.phoneCall?.video === true,
        who: clipAfterRedact(e.chatName ?? e.sender, LATEST_NAME_MAX),
      } satisfies LatestCall,
      // Its length comes once it ends: told again then.
      token: String(e.phoneCall?.seconds ?? "open"),
    }));
  return {
    calls: recent
      .filter(({ call, token }) => known[call.ref] !== token)
      .map(({ call }) => call),
    seen: Object.fromEntries(
      recent.map(({ call, token }) => [call.ref, token])
    ),
  };
}

/**
 * Picks eligible chats (within `FILTERED_FOR`) from `chatRowsOf(fold, false)`, reads each chosen chat's newest messages
 * from its source, drops deleted and hidden messages, redacts, then clips. With `known`, only chats whose seen token
 * differs are read and returned (up to 10, with `more` counting the rest); `seen` holds every eligible chat's token.
 */
export function latestMessagesOf(
  fold: ChatFoldNow,
  options: {
    hidden?: readonly string[];
    known?: Readonly<Record<string, string>>;
    now?: Date;
  } = {}
): Omit<LatestMessages, "calls"> {
  const now = options.now ?? clock();
  const hiddenSources = options.hidden ?? hiddenSourcesNow();
  const onFilters = fold.filtering.filters.filter((f) => f.on);
  const appLabel = new Map(fold.sources.map((s) => [s.name, s.label]));
  let cachedFileTexts:
    | ReadonlyMap<string, { durationMs?: number; text?: string }>
    | undefined;
  const getFileTexts = () => {
    cachedFileTexts ??= fold.fileTexts();
    return cachedFileTexts;
  };

  const eligible = chatRowsOf(fold, false)
    .flatMap((r) => {
      if (r.ref === null) {
        return [];
      }
      if (r.marks.archived || r.caught.length > 0) {
        return [];
      }
      if (r.network.archived === true) {
        return [];
      }
      if (isMutedAt(r.marks.mutedUntil, now)) {
        return [];
      }
      if (isMutedAt(r.network.mutedUntil, now)) {
        return [];
      }
      if (isSourceHidden(r.source, hiddenSources)) {
        return [];
      }
      if (now.getTime() - Date.parse(r.last.at) >= FILTERED_FOR) {
        return [];
      }
      const entry = fold.entries.get(r.ref);
      if (!entry) {
        return [];
      }
      const who: LatestChat["who"] = r.partyKind ?? "unknown";
      const reading = fold.filtering.readings[r.ref];
      // Withhold words only for an unscreened unknown chat the filters are still meant to judge.
      const isWithheld =
        onFilters.length > 0 &&
        who === "unknown" &&
        isJudged(entry, fold.marks[r.ref], now) &&
        (reading?.letGo === true ||
          onFilters.some((f) => reading?.asked[f.id] !== filterDigestOf(f)));
      const row: ChatRow & { ref: string } = { ...r, ref: r.ref };
      return [
        {
          entry,
          isWithheld,
          row,
          token: seenTokenOf(row, entry, isWithheld),
          who,
        },
      ];
    })
    .toSorted(
      (a, b) =>
        Date.parse(b.row.last.at) - Date.parse(a.row.last.at) ||
        a.row.ref.localeCompare(b.row.ref)
    );

  const seen: Record<string, string> = {};
  for (const item of eligible) {
    seen[item.row.ref] = item.token;
  }

  const known = options.known;
  const candidates = known
    ? eligible.filter((item) => known[item.row.ref] !== item.token)
    : eligible;

  const chats: LatestChat[] = [];
  let inspected = 0;
  for (const { entry, isWithheld, row: r, who } of candidates) {
    if (chats.length >= LATEST_CHAT_MAX) {
      break;
    }
    inspected += 1;
    const name = chatNameOf(r, entry);
    if (isWithheld) {
      chats.push({
        app: appLabel.get(r.source) ?? r.source,
        isGroup: r.isGroup,
        lastAt: localTime(r.last.at),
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
    const [newest] = shown;
    if (!newest) {
      continue;
    }
    chats.push({
      app: appLabel.get(r.source) ?? r.source,
      isGroup: r.isGroup,
      lastAt: localTime(newest.at),
      messages: shown
        .toReversed()
        .map((m) => messageLineOf(m, entry, name, fold, getFileTexts)),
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
