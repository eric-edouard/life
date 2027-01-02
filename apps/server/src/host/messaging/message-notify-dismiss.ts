import type { Push, PushLevel } from "@life/push-relay/push";

import { DAY, MIN } from "../../core/clock";
import type { GroupNotifications } from "../../core/settings-schema";
import type { SourceName } from "../../core/source-name";
import type { Deletions } from "../../memory/corrections/deletions";
import { chatRefOf } from "../../memory/refs/refs";
import { notifyChatRemovals } from "../../phone-push/voice-server-push";
import type { ChatMarksFile } from "../../records/chat-mark";
import type { MessagingReads } from "../../sources/shared/chat-contract";
import type { ChatCursor, ChatSummary } from "../../wire/chat-message";
import { chatFiltersOf } from "./chat-filter-change";
import type { readFilterReadings } from "./chat-filters";
import { filteringOf } from "./chat-filters";
import type { ChatPeople } from "./chat-fold";
import { unreadOf } from "./chat-fold";
import { personOfChat } from "./chat-list";
import { chatOf, isPast, messageNotifyOf } from "./chat-marks";
import { hiddenSubjectsOf, isChatHidden } from "./hidden-in-life";
import { isNetworkMutedAt } from "./message-notify-decision";

export interface NotifyDismissSource {
  messaging: MessagingReads;
  name: SourceName;
}

export interface NotifyDismissState {
  active: Record<string, { at: string; pushId: string }>;
  notified: Record<string, ChatCursor>;
}

export interface NotifyDismissDeps {
  deletions: () => Deletions;
  groupDefault: () => GroupNotifications;
  isNetworkEnabled: (source: SourceName) => boolean;
  marks: (now: Date) => ChatMarksFile;
  now: () => Date;
  people: () => Promise<ChatPeople>;
  push: (push: Push) => Promise<boolean>;
  readFilterReadings: () => ReturnType<typeof readFilterReadings>;
  readThrough: () => Record<string, ChatCursor>;
  sources: () => readonly NotifyDismissSource[];
}

/** Active chat pushIds older than 7 days drop out of dismissal tracking cleanly. */
const ACTIVE_FORGET_MS = 7 * DAY;
const CATCH_UP_MS = 5 * MIN;

export function buildNotifyFilterCaught(
  deps: Pick<NotifyDismissDeps, "readFilterReadings">,
  sources: readonly NotifyDismissSource[],
  summariesBySource: Map<SourceName, ChatSummary[]>,
  marks: ChatMarksFile,
  deletions: Deletions,
  now: Date
): Set<string> {
  const entries: {
    ref: string;
    source: string;
    summary: { chat: string; last: ChatCursor };
  }[] = [];
  for (const [source, list] of summariesBySource) {
    for (const s of list) {
      entries.push({
        ref: chatRefOf(source, s.chat),
        source,
        summary: { chat: s.chat, last: { at: s.last.at, id: s.last.id } },
      });
    }
  }
  const readings = deps.readFilterReadings().chats;
  const { caught } = filteringOf({
    deletions,
    entries,
    filters: chatFiltersOf(marks),
    marks: marks.chats,
    messagingOf: (src) => sources.find((s) => s.name === src)?.messaging,
    now,
    readings,
  });
  return new Set(caught.keys());
}

/**
 * Checks active and coalescing chats: cancels pending timers and sends `chat.messages.removed` for any chat
 * that was read (in Life or on the network), muted, archived, hidden, filtered, or disabled.
 */
export async function checkNotifyDismissals({
  clearPending,
  deps,
  pendingPush,
  persist,
  state,
}: {
  clearPending: (chatRef: string) => void;
  deps: NotifyDismissDeps;
  pendingPush: ReadonlyMap<
    string,
    { cursor: ChatCursor; level: PushLevel; pushId: string }
  >;
  persist: () => void;
  state: NotifyDismissState;
}): Promise<string[]> {
  const activeEntries = Object.entries(state.active);
  const pendingRefs = [...pendingPush.keys()];
  if (activeEntries.length === 0 && pendingRefs.length === 0) {
    return [];
  }
  const now = deps.now();
  const marks = deps.marks(now);
  const lifeReadThrough = deps.readThrough();
  const deletions = deps.deletions();
  const people = await deps.people();
  const canon = people.canon ?? ((ref: string) => ref);
  const hidden = hiddenSubjectsOf(marks, canon);
  const sources = deps.sources();
  const toDismiss: { chatRef: string; pushId: string }[] = [];
  const staleRefs: string[] = [];
  const tracked = new Map<
    string,
    { at: string; isActive: boolean; pushId: string }
  >(
    activeEntries.map(([ref, e]) => [
      ref,
      { at: e.at, isActive: true, pushId: e.pushId },
    ])
  );
  for (const ref of pendingRefs) {
    const p = pendingPush.get(ref);
    if (p && !tracked.has(ref)) {
      tracked.set(ref, {
        at: now.toISOString(),
        isActive: false,
        pushId: p.pushId,
      });
    }
  }
  const bySource = new Map<
    SourceName,
    { chat: string; chatRef: string; isActive: boolean; pushId: string }[]
  >();
  for (const [chatRef, entry] of tracked) {
    if (
      entry.isActive &&
      now.getTime() - Date.parse(entry.at) > ACTIVE_FORGET_MS
    ) {
      staleRefs.push(chatRef);
      clearPending(chatRef);
      continue;
    }
    try {
      const parsed = chatOf(chatRef);
      const src = parsed.source;
      if (
        !deps.isNetworkEnabled(src) ||
        hidden.chats.has(chatRef) ||
        marks.chats[chatRef]?.archived === true
      ) {
        clearPending(chatRef);
        if (entry.isActive) {
          toDismiss.push({ chatRef, pushId: entry.pushId });
        }
        continue;
      }
      const list = bySource.get(src) ?? [];
      list.push({
        chat: parsed.chat,
        chatRef,
        isActive: entry.isActive,
        pushId: entry.pushId,
      });
      bySource.set(src, list);
    } catch {
      staleRefs.push(chatRef);
      clearPending(chatRef);
    }
  }
  for (const [src, items] of bySource) {
    const source = sources.find((s) => s.name === src);
    if (!source) {
      for (const item of items) {
        clearPending(item.chatRef);
        if (item.isActive) {
          toDismiss.push({ chatRef: item.chatRef, pushId: item.pushId });
        }
      }
      continue;
    }
    const summaries = source.messaging.chatList(
      new Date(now.getTime() - CATCH_UP_MS),
      undefined,
      { chats: items.map((i) => i.chat), only: true }
    );
    const summaryByChat = new Map(summaries.map((s) => [s.chat, s]));
    const throughs = source.messaging.readThrough(items.map((i) => i.chat));
    const caught = buildNotifyFilterCaught(
      deps,
      sources,
      new Map([[src, summaries]]),
      marks,
      deletions,
      now
    );
    for (const item of items) {
      const summary = summaryByChat.get(item.chat);
      if (!summary) {
        clearPending(item.chatRef);
        if (item.isActive) {
          toDismiss.push({ chatRef: item.chatRef, pushId: item.pushId });
        }
        continue;
      }
      const person = personOfChat({ source: src, summary }, people);
      const through = throughs.get(item.chat);
      const { mine, unread } = unreadOf(
        src,
        item.chat,
        source.messaging,
        through,
        lifeReadThrough[item.chatRef],
        deletions
      );
      const refCursor =
        pendingPush.get(item.chatRef)?.cursor ?? state.notified[item.chatRef];
      const isRead =
        unread === 0 &&
        (refCursor === undefined ||
          (mine !== null && !isPast(refCursor, mine)));
      const explicitChatNotify = marks.chats[item.chatRef]?.notify;
      const isSuppressed =
        messageNotifyOf(
          marks,
          item.chatRef,
          person,
          summary.isGroup,
          deps.groupDefault()
        ) === "off" ||
        (isNetworkMutedAt(through?.network.mutedUntil, now) &&
          explicitChatNotify !== "on") ||
        (through?.network.archived === true &&
          marks.chats[item.chatRef]?.archived !== false &&
          explicitChatNotify !== "on") ||
        (caught.has(item.chatRef) &&
          marks.chats[item.chatRef]?.archived !== false &&
          explicitChatNotify !== "on") ||
        isChatHidden(
          hidden,
          canon,
          item.chatRef,
          summary.isGroup ? null : person
        );
      if (isRead || isSuppressed) {
        clearPending(item.chatRef);
        if (item.isActive) {
          toDismiss.push({ chatRef: item.chatRef, pushId: item.pushId });
        }
      }
    }
  }
  const dropRefs = new Set<string>(staleRefs);
  if (toDismiss.length === 0) {
    if (dropRefs.size > 0) {
      state.active = Object.fromEntries(
        Object.entries(state.active).filter(([k]) => !dropRefs.has(k))
      );
      persist();
    }
    return [];
  }
  const failed = new Set(
    await notifyChatRemovals(
      [...new Set(toDismiss.map((d) => d.pushId))],
      deps.push
    )
  );
  const dismissed: string[] = [];
  for (const item of toDismiss) {
    if (!failed.has(item.pushId)) {
      dropRefs.add(item.chatRef);
      dismissed.push(item.pushId);
    }
  }
  state.active = Object.fromEntries(
    Object.entries(state.active).filter(([k]) => !dropRefs.has(k))
  );
  persist();
  return dismissed;
}
