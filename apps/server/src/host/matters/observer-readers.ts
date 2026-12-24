import { clock } from "../../core/clock";
import { matcherOf } from "../../events/event-match";
import type {
  ChatState,
  MatterBatchItem,
} from "../../memory/matters/matter-candidates";
import { sourceOfChannel } from "../../memory/matters/matter-subject";
import type { ObserverReaders } from "../../memory/observer/matter-observer-readers";
import { defaultObserverReaders } from "../../memory/observer/matter-observer-readers";
import type { FilterMatchFn } from "../../memory/observer/meaning-waits";
import type { People } from "../../memory/people/read-people";
import { chatRefOf } from "../../memory/refs/refs";
import { situationReadingsNow } from "../../personal/personal-add-ons";
import {
  chatNotifyOf,
  messagingNow,
  readChatMarks,
  readOnceEach,
} from "../messaging/chat-marks";

interface CachedChatMarks {
  marks: ReturnType<typeof readChatMarks>;
  messagingOf: ReturnType<typeof readOnceEach>;
}

/** Builds a cached per-run chat-state reader (muted, archived, silenced) from local chat marks for observer context. */
const chatStateReader = (
  now: Date
): NonNullable<ObserverReaders["chatState"]> => {
  let cached: CachedChatMarks | undefined;
  const load = (): CachedChatMarks => {
    if (cached === undefined) {
      const messagingOf = readOnceEach(messagingNow);
      cached = { marks: readChatMarks(now, messagingOf), messagingOf };
    }
    return cached;
  };
  return (
    item: Pick<MatterBatchItem, "channel" | "chat" | "people">
  ): ChatState | undefined => {
    if (item.chat === undefined || item.chat === "") {
      return undefined;
    }
    try {
      const { marks, messagingOf } = load();
      const key =
        messagingOf(item.channel)?.readChatKeyOf()(item.chat) ?? item.chat;
      const chat = chatRefOf(item.channel, key);
      const entry = marks.chats[chat];
      const isArchived = entry?.archived === true;
      const isMuted = Boolean(entry?.mutedUntil);
      const [firstPerson] = item.people;
      const isSilenced =
        !isMuted &&
        chatNotifyOf(
          marks,
          chat,
          item.people.length === 1 && firstPerson?.startsWith("person:")
            ? firstPerson
            : "",
          item.channel
        ) === "off";
      if (!(isArchived || isMuted || isSilenced)) {
        return undefined;
      }
      return {
        ...(isArchived ? { archived: true } : {}),
        ...(isMuted ? { muted: true } : {}),
        ...(isSilenced ? { silenced: true } : {}),
      };
    } catch {
      return undefined;
    }
  };
};

/** Matter observer readers with live personal add-on situation refs and local chat marks injected from `host/` and `personal/`. */
export const hostObserverReaders = (now: Date = clock()): ObserverReaders =>
  defaultObserverReaders(
    now,
    situationReadingsNow().extraLiveOf,
    chatStateReader(now)
  );

/** Matches a meaning wait's exact filter keys against an observer item, reusing `matcherOf`. */
export const meaningFilterMatcherOf =
  (people: People): FilterMatchFn =>
  (filter, item) =>
    matcherOf(
      { ...filter, meaning: undefined },
      people
    )?.({
      at: item.at,
      channel: sourceOfChannel(item.channel),
      chat: item.chat,
      fromMe: item.sender === undefined,
      people:
        item.sender !== undefined && item.sender !== ""
          ? [item.sender]
          : item.people,
      text: item.text,
    }) ?? false;
