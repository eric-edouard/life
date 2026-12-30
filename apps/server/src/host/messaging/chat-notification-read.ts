import { sliceWellFormedOf } from "../../core/clip-words";
import { byInstant } from "../../core/clock";
import type { NotificationSound } from "../../core/notification-sound";
import { pushIdOf } from "../../core/push-id";
import { notDone } from "../../core/refused";
import { secretIn } from "../../core/secret";
import type { SourceName } from "../../core/source-name";
import {
  chatMessagesShownOf,
  isChatMessageGone,
} from "../../memory/corrections/chat-deletions";
import { messageRefOf } from "../../memory/corrections/deletions";
import type { ChatMessage } from "../../wire/chat-message";
import { voiceNoteOf } from "../../wire/chat-message";
import type { ChatEntry, ChatFoldNow } from "./chat-fold";
import type { RowPicture } from "./chat-list";
import {
  chatPictureOf,
  chatRowNameOf,
  partyKindOf,
  personOfChat,
  previewOf,
} from "./chat-list";
import { chatSoundOf, foldedRefOf, isPast } from "./chat-marks";
import {
  hasAnyHidden,
  isChatHidden,
  isGroupSenderHidden,
} from "./hidden-in-life";
import { chatPushIdOf } from "./message-notify";
import { readKeptTranslations } from "./message-translations";

// Compact rich payload for `read_chat_notification` (iPhone NotificationService, Mac Catalyst banner, Android PushWake).
// Zero AI calls: reads cached transcripts (`fold.fileTexts`) and cached translations (`readKeptTranslations`) only so it
// finishes well inside iOS 30s / Android 8s push budgets.

const MAX_MESSAGES = 6;
const CONTEXT_BEFORE = 2;
const FETCH_WINDOW = 20;
const REPLY_CLIP = 80;
const TEXT_CLIP = 1200;

const clip = (s: string, max: number): string =>
  s.length <= max ? s : `${sliceWellFormedOf(s, max - 1)}…`;

export interface ChatNotificationMessage {
  at: string;
  call: { missed: boolean; video: boolean } | null;
  fromMe: boolean;
  id: string;
  kind: ChatMessage["kind"];
  mediaLabel: string | null;
  replyToSnippet: string | null;
  senderName: string;
  senderPicture: string | null;
  text: string;
  translatedText: string | null;
  unavailable: ChatMessage["unavailable"];
  voiceDurationMs: number | null;
}

export type ChatNotificationPayload = {
  canSend: boolean;
  cantSendReason: string | null;
  chatPicture: RowPicture | null;
  chatRef: string;
  isAlreadyRead: boolean;
  isGroup: boolean;
  messages: ChatNotificationMessage[];
  name: string;
  networkLabel: string;
  partyKind?: "organization" | "person";
  person: string | null;
  pushId: string;
  reaction: {
    at: string;
    emoji: string;
    onText: string | null;
    senderName: string;
  } | null;
  /** The sound chosen for this chat, its person or its network (`chatSoundOf`); absent: the phone's choice for messages. */
  sound?: NotificationSound;
  source: SourceName;
  unreadNewCount: number;
};

function resolveEntry(
  fold: ChatFoldNow,
  query: { chat?: string; pushId?: string }
): ChatEntry | undefined {
  if (query.chat !== undefined && query.chat !== "") {
    const direct = fold.entries.get(query.chat);
    if (direct) {
      return direct;
    }
    const folded = foldedRefOf(query.chat, fold.messagingOf);
    return fold.entries.get(folded);
  }
  if (query.pushId !== undefined && query.pushId !== "") {
    // Read pushIdKey once instead of hitting disk per chat during lookup.
    const key = secretIn("pushIdKey");
    for (const entry of fold.entries.values()) {
      if (pushIdOf(entry.ref, key) === query.pushId) {
        return entry;
      }
    }
  }
  return undefined;
}

const MEDIA_LABELS: Partial<Record<ChatMessage["kind"], string>> = {
  gif: "GIF",
  photo: "Photo",
  video: "Video",
  voice: "Voice message",
};

function mediaLabelOf(m: ChatMessage): string | null {
  if (m.kind === "text" && m.link === null && m.files.length === 0) {
    return null;
  }
  if (m.kind === "file") {
    const name = m.files[0]?.name;
    return name !== undefined && name !== "" ? `File: ${name}` : "File";
  }
  if (m.kind === "link" || (m.kind === "text" && m.link !== null)) {
    const label = m.link?.title ?? m.link?.url;
    return label !== null && label !== undefined && label !== ""
      ? `Link: ${clip(label, 80)}`
      : "Link";
  }
  if (m.kind === "sticker") {
    return m.sticker?.alt !== undefined && m.sticker.alt !== ""
      ? `${m.sticker.alt} Sticker`
      : "Sticker";
  }
  const mediaLabel = MEDIA_LABELS[m.kind];
  if (mediaLabel !== undefined) {
    return mediaLabel;
  }
  if (m.call) {
    if (m.call.missed) {
      return m.call.video ? "Missed video call" : "Missed call";
    }
    return "Call";
  }
  return previewOf(m) || null;
}

/**
 * Builds the compact rich notification payload for one chat (looked up by opaque `pushId` or `chat` ref).
 * Refuses missing or Hide-in-Life chats cleanly.
 */
export function readChatNotificationOf(
  fold: ChatFoldNow,
  query: { chat?: string; pushId?: string }
): ChatNotificationPayload {
  const entry = resolveEntry(fold, query);
  if (!entry) {
    throw notDone("no chat matches that notification.");
  }

  const canon = fold.people.canon ?? ((ref: string) => ref);
  const person = personOfChat(entry, fold.people);
  if (
    isChatHidden(
      fold.hidden,
      canon,
      entry.ref,
      entry.summary.isGroup ? null : person
    )
  ) {
    throw notDone("no chat matches that notification.");
  }

  const source = fold.sources.find((s) => s.name === entry.source);
  if (!source) {
    throw notDone("that messaging app is not turned on.");
  }

  const rawRows = chatMessagesShownOf(
    entry.source,
    source.messaging.page(entry.summary.chat, {}, FETCH_WINDOW),
    fold.deletions
  );
  const hiddenIds = new Set(fold.marks[entry.ref]?.hidden);
  const visibleNewestFirst = rawRows.filter((m) => {
    if (m.deleted !== null || m.kind === "system" || hiddenIds.has(m.id)) {
      return false;
    }
    if (entry.summary.isGroup && !m.fromMe && hasAnyHidden(fold.hidden)) {
      const senderRef = fold.people.resolve(m.sender, entry.source);
      if (isGroupSenderHidden(fold.hidden, canon, senderRef)) {
        return false;
      }
    }
    return true;
  });

  // Chronological (oldest first).
  const chrono = visibleNewestFirst.toReversed();
  const isUnreadMsg = (m: ChatMessage): boolean =>
    !m.fromMe &&
    (entry.mine === null || isPast({ at: m.at, id: m.id }, entry.mine));

  const firstUnreadIdx = chrono.findIndex(isUnreadMsg);
  const isAlreadyRead = entry.unread === 0 && firstUnreadIdx === -1;

  // What he has read just before the first unread gives context; the newest are what always stays.
  const contextStart =
    firstUnreadIdx === -1 ? 0 : Math.max(0, firstUnreadIdx - CONTEXT_BEFORE);
  const selected = chrono.slice(contextStart).slice(-MAX_MESSAGES);

  // Only resolve reply/reaction snippets against visible rows so hidden group senders and hidden messages never leak.
  const visibleById = new Map(visibleNewestFirst.map((m) => [m.id, m]));
  const fileTexts = fold.fileTexts();
  const translations = readKeptTranslations(entry.source, selected).rows;

  const messages: ChatNotificationMessage[] = selected.map((m) => {
    const ref = messageRefOf(entry.source, m.id);
    const senderRef = m.fromMe
      ? null
      : fold.people.resolve(m.sender, entry.source);
    const senderParty =
      senderRef !== null ? fold.people.partyOf(senderRef) : undefined;
    const senderName = m.fromMe
      ? "You"
      : (senderParty?.name ??
        (m.senderName !== null && m.senderName !== ""
          ? m.senderName
          : m.sender));
    const senderPicture = m.fromMe
      ? null
      : (senderParty?.picture?.id ??
        fold.handlePictures[entry.source]?.[m.sender] ??
        null);

    // Voice note transcript + duration from cached `fileTexts` (never triggers transcription here).
    let text = m.text;
    let voiceDurationMs: number | null = null;
    const voice = voiceNoteOf(m);
    if (voice) {
      const fileFact = fileTexts.get(voice.ref);
      if (fileFact?.durationMs !== undefined) {
        voiceDurationMs = fileFact.durationMs;
      }
      if (
        text.trim() === "" &&
        fileFact?.text !== undefined &&
        fileFact.text.trim() !== ""
      ) {
        text = fileFact.text;
      }
    }

    let replyToSnippet: string | null = null;
    if (m.replyTo !== null && m.replyTo !== "") {
      const parent = visibleById.get(m.replyTo);
      if (parent && parent.deleted === null) {
        const snippet = parent.text.trim() || previewOf(parent);
        if (snippet !== "") {
          replyToSnippet = clip(snippet, REPLY_CLIP);
        }
      }
    }

    const translated = translations.get(ref)?.text ?? null;

    return {
      at: m.at,
      call: m.call,
      fromMe: m.fromMe,
      id: ref,
      kind: m.kind,
      mediaLabel: mediaLabelOf(m),
      replyToSnippet,
      senderName,
      senderPicture,
      text: clip(text, TEXT_CLIP),
      translatedText: translated !== null ? clip(translated, TEXT_CLIP) : null,
      unavailable: m.unavailable,
      voiceDurationMs,
    };
  });

  // Newest reaction to owner's message after the newest message (if any).
  const newestMsgAt = visibleNewestFirst[0]?.at;
  const topReaction = entry.summary.reactionsToHim
    .filter((r) => {
      if (isChatMessageGone(entry.source, r.on, fold.deletions)) {
        return false;
      }
      if (newestMsgAt !== undefined && byInstant(r.at, newestMsgAt) <= 0) {
        return false;
      }
      if (entry.summary.isGroup && hasAnyHidden(fold.hidden)) {
        const senderRef = fold.people.resolve(r.sender, entry.source);
        if (isGroupSenderHidden(fold.hidden, canon, senderRef)) {
          return false;
        }
      }
      return true;
    })
    .toSorted((a, b) => byInstant(b.at, a.at))[0];

  let reaction: ChatNotificationPayload["reaction"] = null;
  if (topReaction) {
    const rSenderRef = fold.people.resolve(topReaction.sender, entry.source);
    const rSenderName =
      rSenderRef !== null
        ? fold.people.partyOf(rSenderRef).name
        : (topReaction.senderName ?? topReaction.sender);
    const targetMsg = visibleById.get(topReaction.on);
    const onText =
      targetMsg && targetMsg.deleted === null
        ? clip(targetMsg.text.trim() || previewOf(targetMsg), 60) || null
        : null;
    reaction = {
      at: topReaction.at,
      emoji: topReaction.key,
      onText,
      senderName: rSenderName,
    };
  }

  const reach = fold.reach.get(entry.source);
  let canSend = true;
  let cantSendReason: string | null = null;
  if (reach?.state === "signed_out") {
    canSend = false;
    cantSendReason = `${source.label} is signed out. Sign in to reply.`;
  } else if (reach?.state === "down") {
    canSend = false;
    cantSendReason = `${source.label} is reconnecting. You can’t reply yet.`;
  } else if (!source.send) {
    canSend = false;
    cantSendReason = `Life can’t send on ${source.label} right now.`;
  }

  const unreadInWindow = chrono.filter(isUnreadMsg).length;
  const unreadNewCount = isAlreadyRead
    ? 0
    : Math.max(entry.unread, unreadInWindow, reaction !== null ? 1 : 0);

  const sound = chatSoundOf(
    {
      chats: fold.marks,
      people: fold.notify.people,
      sources: fold.notify.sources,
    },
    entry.ref,
    entry.summary.isGroup ? null : person,
    entry.source
  );
  return {
    canSend,
    cantSendReason,
    chatPicture: chatPictureOf(entry, fold),
    chatRef: entry.ref,
    isAlreadyRead,
    isGroup: entry.summary.isGroup,
    messages,
    name: chatRowNameOf(entry, fold.people),
    networkLabel: source.label,
    ...partyKindOf(entry, fold.people),
    person,
    pushId: chatPushIdOf(entry.ref),
    reaction,
    ...(sound === undefined ? {} : { sound }),
    source: entry.source,
    unreadNewCount,
  };
}
