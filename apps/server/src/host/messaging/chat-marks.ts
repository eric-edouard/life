import { join } from "node:path";

import { clock } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { oneAtATimeAcross } from "../../core/lock";
import { keepSound } from "../../core/notification-sounds";
import { LIFE_STATE_DIR } from "../../core/paths";
import { notDone } from "../../core/refused";
import { readPeople } from "../../memory/people/read-people";
import { cachedMessagingOf } from "../../memory/reads/hidden-visibility";
import { enabledSources } from "../../memory/units/sources";
import type { ChatMarks } from "../../records/chat-mark";
import { CHANGED_KEPT, ChatMarksFile } from "../../records/chat-mark";
import { ChatReadThroughFile } from "../../records/chat-read-through";
import type { ChatCursor } from "../../wire/chat-message";
import { clientNameOf } from "../connector/oauth-store";
import { recordOwnerChange } from "../health/owner-changes";
import { chatFiltersOf } from "./chat-filter-change";
import type {
  ChatMarksChange,
  KeptChange,
  MessagingOf,
} from "./chat-marks-rules";
import {
  advancesOf,
  checkChange,
  foldedRefOf,
  isPast,
  LIST_SCOPE,
  liveMarksOf,
  marksAfter,
  ownerChangeLinesOf,
  readThroughAfter,
  scopesOf,
  withinHiddenMax,
} from "./chat-marks-rules";

export {
  ChatMarksChange,
  chatNotifyOf,
  chatOf,
  chatSoundOf,
  foldedMarksOf,
  foldedRefOf,
  isPast,
  MARKED_CHATS_MAX,
  messageNotifyOf,
  readIdOf,
} from "./chat-marks-rules";
export type { MessagingOf } from "./chat-marks-rules";

// Chat marks (glossary, `records/chat-mark.ts`): Life-only state of a chat, person or network, written by one writer,
// `changeLocalChatState`, under one cross-process lock. `chat-marks.json` holds the marks; `chat-read-through.json` where Life
// read each chat through, apart so a chat opened never rewrites the marks (nor wakes the held poll waiting on them).
// Each mark he sets is one owner change naming his tap's app or his words; a read and an unhide are none. Stored keys are chat
// refs folded through their source's chat key rule (`readChatKeyOf`) when read; a write folds the stored keys and its own refs first, so a
// key that drifted (a WhatsApp `@lid` now known by its phone JID) merges into its chat and a mark under it can be undone.

export const CHAT_MARKS = join(LIFE_STATE_DIR, "chat-marks.json");
export const CHAT_READ_THROUGH = join(LIFE_STATE_DIR, "chat-read-through.json");

/** The one turn of every writer of the marks, the read-through and the filter readings, across processes. */
export const inChatMarksTurn = oneAtATimeAcross(
  join(LIFE_STATE_DIR, "chat-marks.lock")
);

export const messagingNow: MessagingOf = (source) =>
  enabledSources().find((d) => d.name === source)?.messaging;

/** `messagingOf` for one call: each source looked up once, its chat key rule read once (one lid-map read, not one per key). */
export const readOnceEach = cachedMessagingOf;

/** `chat-marks.json` as written, keys unfolded: its `seq` and `changed` are the held poll's (`pollChatChanges`). */
export const readMarksFile = () =>
  ChatMarksFile.parse(
    readJson(CHAT_MARKS) ?? {
      changed: [],
      chats: {},
      people: {},
      seq: 0,
      sources: {},
    }
  );
const readReadThroughFile = () =>
  ChatReadThroughFile.parse(
    readJson(CHAT_READ_THROUGH) ?? { chats: {}, seq: 0 }
  );

/** The chat marks now: each chat's under its chat ref as its source names it now, lapsed mutes dropped. */
export function readChatMarks(now = clock(), messaging = messagingNow) {
  const messagingOf = readOnceEach(messaging);
  const file = readMarksFile();
  const grouped = new Map<string, ChatMarks[]>();
  for (const [ref, m] of Object.entries(file.chats)) {
    const live = liveMarksOf(m, now);
    if (live) {
      const key = foldedRefOf(ref, messagingOf);
      grouped.set(key, [...(grouped.get(key) ?? []), live]);
    }
  }
  const chats = Object.fromEntries(
    [...grouped].map(([ref, list]) => {
      const [first] = list;
      return [
        ref,
        list.length === 1 && first !== undefined
          ? first
          : withinHiddenMax(list),
      ];
    })
  );
  return { ...file, chats };
}

/** Where Life read each chat through, under its chat ref as its source names it now; two stored keys of one chat take the later. */
export function readChatReadThrough(messaging = messagingNow) {
  const messagingOf = readOnceEach(messaging);
  const file = readReadThroughFile();
  const chats: Record<string, ChatCursor> = {};
  for (const [ref, at] of Object.entries(file.chats)) {
    const key = foldedRefOf(ref, messagingOf);
    const kept = chats[key];
    chats[key] = kept && isPast(kept, at) ? kept : at;
  }
  return { chats, seq: file.seq };
}

/**
 * Who allowed a change of chat marks: his tap in an app (`clientId`, the sign-in's OAuth client), or his words (`said`,
 * verbatim), typed or spoken to Ask Life, or given to `bun life chat-marks` in the terminal.
 */
export type ChatMarksBy =
  | { clientId: string }
  | { from: "agent" | "spoken" | "terminal" | "typed"; said: string };

/** The owner change's `allowedBy` and `from` for `by`: his tap names the app (its registered name, else its id). */
const allowedOf = (by: ChatMarksBy) =>
  "said" in by
    ? { allowedBy: by.said, from: by.from }
    : {
        allowedBy: `his tap in ${clientNameOf(by.clientId) ?? `the app ${by.clientId}`}`,
        from: "tap" as const,
      };

/** Writes `file` with its `seq` raised and `scopes` in `changed`, for the held poll to tell; only in `inChatMarksTurn`. */
export function raiseChatMarks(file: ChatMarksFile, scopes: readonly string[]) {
  const seq = file.seq + 1;
  writeJson(CHAT_MARKS, {
    ...file,
    changed: [
      ...file.changed,
      ...scopes.map((scope) => ({ scope, seq })),
    ].slice(-CHANGED_KEPT),
    seq,
  });
}

/** Writes `after` over `before` (`raiseChatMarks`), and one owner change per mark he set, allowed by `by`. */
function writeMarks(
  before: ChatMarksFile,
  after: ChatMarksFile,
  c: KeptChange,
  by: ChatMarksBy
) {
  const scopes = scopesOf(c);
  raiseChatMarks(after, scopes);
  for (const what of ownerChangeLinesOf(c, before)) {
    recordOwnerChange({
      act: "chat-marks",
      ...allowedOf(by),
      ref: scopes.join(" "),
      what,
    });
  }
}

/**
 * Changes chat marks (`change_local_chat_state`), the one writer of `chat-marks.json` and `chat-read-through.json`: the whole
 * change lands at once on every scope listed, or nothing does. `by`, his tap in an app or his words (`ChatMarksBy`),
 * named in each owner change. Its doors: the connector (his tap), Ask Life (his words) and `bun life chat-marks`.
 * Answers each listed scope's marks now.
 */
export async function changeLocalChatState(
  change: ChatMarksChange,
  by: ChatMarksBy,
  messaging: MessagingOf = messagingNow,
  canonOf?: (ref: string) => string
) {
  if (
    change.hiddenInLife !== undefined &&
    "said" in by &&
    by.from !== "terminal"
  ) {
    throw notDone("Hide in Life can only be changed directly from your app.");
  }
  const hasPerson = change.person !== undefined && change.person !== null;
  const resolvedCanon =
    hasPerson && change.hiddenInLife !== undefined
      ? (canonOf ?? (await readPeople()).canon)
      : canonOf;
  checkChange(change);
  // Kept before the marks' turn: reading and converting a file takes a while.
  const sound =
    change.sound === undefined || change.sound === null
      ? change.sound
      : await keepSound(change.sound, { canReadFiles: "said" in by });
  const normalizedChange: KeptChange =
    hasPerson &&
    change.person !== undefined &&
    change.person !== null &&
    change.hiddenInLife !== undefined &&
    resolvedCanon !== undefined
      ? { ...change, person: resolvedCanon(change.person), sound }
      : { ...change, sound };
  return await inChatMarksTurn(() => {
    const messagingOf = readOnceEach(messaging);
    // Stored keys and the change's refs both as their sources name the chats now, so the write lands on the keys a read shows.
    const c: KeptChange = normalizedChange.chats
      ? {
          ...normalizedChange,
          chats: normalizedChange.chats.map((x) => ({
            ...x,
            chat: foldedRefOf(x.chat, messagingOf),
          })),
        }
      : normalizedChange;
    const before = readChatMarks(clock(), messagingOf);
    const after = marksAfter(before, c, resolvedCanon);
    const advances = advancesOf(c, messagingOf);
    // Every read that can throw runs before the first write, so the change lands whole or not at all.
    const kept = readChatReadThrough(messagingOf);
    const through =
      advances.length > 0
        ? readThroughAfter(kept, advances, messagingOf)
        : kept;
    const stored = (f: ChatMarksFile): string =>
      JSON.stringify([
        chatFiltersOf(f),
        f.chats,
        f.people,
        f.matters ?? {},
        f.sources,
      ]);
    const isMarked = stored(before) !== stored(after);
    if (isMarked) {
      writeMarks(before, after, c, by);
    }
    if (advances.length > 0) {
      writeJson(CHAT_READ_THROUGH, through);
    }
    return Promise.resolve({
      // Whether anything stored changed: a write receipt only then.
      changed: isMarked || JSON.stringify(kept) !== JSON.stringify(through),
      marks: scopesOf(c).map((scope) => ({
        scope,
        ...(scope === LIST_SCOPE && c.filter
          ? { filters: chatFiltersOf(after) }
          : {}),
        ...((after.chats[scope] ??
          after.people[scope] ??
          after.matters?.[scope] ??
          after.sources[scope] ??
          {}) as ChatMarks),
        ...(through.chats[scope]
          ? { readInLifeThrough: through.chats[scope] }
          : {}),
      })),
    });
  });
}
