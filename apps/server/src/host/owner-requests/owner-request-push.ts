import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { Push, PushLevel } from "@life/push-relay/push";

import { clock, DAY, daysBefore, HOUR } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { PREFERENCE_DEFAULTS } from "../../core/preferences";
import { pushIdOf } from "../../core/push-id";
import { readPreferences } from "../../core/settings";
import { SourceName } from "../../core/source-name";
import type { StoredDraft } from "../../memory/asks/draft";
import { effectOf } from "../../memory/ledger/instructions";
import { deliveryOf } from "../../memory/owner-requests/owner-request-delivery";
import type { InboxRequestForOwner } from "../../memory/owner-requests/owner-request-model";
import { requestInstructionsOf } from "../../memory/owner-requests/owner-request-problems";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import { requestSubjectOf } from "../../memory/people/voice-guesses";
import { readDraftShown } from "../../memory/reads/draft-shown";
import { chatRefOf } from "../../memory/refs/refs";
import { isLocked } from "../../memory/store/memory-lock";
import { CORRECTIONS, MEMORY } from "../../memory/store/memory-paths";
import { dayNow } from "../../memory/time/zone-store";
import type { ChatNotify } from "../../records/chat-mark";
import {
  notifyPhone,
  notifyRemovals,
} from "../../sources/voice-server/voice-server-push";
import { WATCH } from "../../sources/voice-server/voice-store";
import { personOfChat } from "../messaging/chat-list";
import {
  chatNotifyOf,
  messagingNow,
  readChatMarks,
  readOnceEach,
} from "../messaging/chat-marks";
import { readInboxRequestsForOwner } from "./inbox";

// A push for each agent's card the gate delivers, once, the only push of cards (the v4 plan, bundle E; Life's own checks
// wait in the list and push nothing, his yes of 25 Nov 2026, question 18): its kind (`requestForOwner.new`), its level
// (`pushLevelOf`) and its `pushId` (an HMAC of its ref under a key that never leaves the Mac). Never a word, a title, a
// question, a name, a count or a ref: it goes through Apple (SECURITY.md). The
// phone reads the card from `read_pending_owner_requests` and writes the notification's text. A card that left his inbox (answered
// anywhere, withdrawn, lapsed) goes as its `pushId` in a background push, and the phone removes its notification. What
// was seen is a small state file of the watcher's, outside `memory/`. A card notifies once per subject (`requestSubjectOf`):
// one whose ref changes with its question (a voice card's suggested person) is new to the inbox, never to his phone.

export const SEEN = join(WATCH, "seen-requests-for-owner.json");
/** A card not open for this many days is forgotten, so one that returns is new again. */
const FORGET_DAYS = 30;
/** A card removal still unsent this long after it left is dropped: a foreground sync cleans up older notifications. */
const UNSENT_REMOVAL_FOR_MS: number = DAY;

interface Seen {
  /** Each open card's `pushId` and his newest hand edit of it (`handEditedAt`): a newer edit removes its notification, once. */
  edited?: Record<string, string>;
  /** The `pushId`s open at the last whole look (`whole`): one gone since is removed from his phone. */
  open?: string[];
  /** Each card's `pushId` and its subject's (`subjectIdOf`), and the last day it was seen open. */
  seen: Record<string, string>;
  /** Removal `pushId`s whose push the voice server did not take, keyed by first failure instant (idempotent retry, bounded to a day). */
  unsentRemovals?: Record<string, string>;
}

type Open = Pick<
  InboxRequestForOwner,
  "deadline" | "group" | "pushId" | "ref"
> & {
  draft?: StoredDraft | null;
  matter?: { id: string } | null;
};

/** The one push a card has: its kind and its id, never a word of it. */
type CardPush = Extract<Push, { kind: "requestForOwner.new" }>;

/** The id a card's subject is seen under: its `pushId` when the subject is its ref. */
const subjectIdOf = (c: Open) => {
  const subject = requestSubjectOf(c.ref);
  return subject === c.ref ? c.pushId : pushIdOf(subject);
};
const isSeen = (c: Open, seen: Seen["seen"]) =>
  c.pushId in seen || subjectIdOf(c) in seen;

/**
 * The open cards not yet delivered (`pending` or `held`, including visible-while-held cards waiting out a bad moment),
 * those delivered never to push (`silent`, a sensitive subject), and each one's asking agent's project (`projects`),
 * which his instructions on it hold on as at its gate.
 */
function gateStatesOf(now: Date) {
  const cards = agentQuestionsNow(now);
  const open = cards.filter((d) => d.state === "open");
  const states = open.map((d) => [d.id, deliveryOf(d, now)] as const);
  const isShown = readDraftShown("push", now);
  return {
    /** Open cards pushes leave out by the one visibility rule (`DRAFT_READERS.push`): put off, deleted, waiting. */
    hidden: new Set(open.flatMap((d) => (isShown(d) ? [] : [d.id]))),
    notDelivered: new Set(
      states.flatMap(([id, x]) => (x.state === "delivered" ? [] : [id]))
    ),
    projects: new Map(
      open.flatMap((d) => (d.project ? [[d.id, d.project] as const] : []))
    ),
    // His hand edit counts as silent (amendment O): a card he already wrote himself is never pushed as new.
    silent: new Set(
      open.flatMap((d, i) =>
        states[i]?.[1].state === "delivered" &&
        (states[i]?.[1].silent === true || d.handEditedAt !== undefined)
          ? [d.id]
          : []
      )
    ),
  };
}

/**
 * A delivered card's push, the one rule: time-sensitive (iOS lets one through a Focus) within his `urgentWithinHours`
 * of its deadline (0: never by its deadline alone); else passive when its chat notifies `quiet` (`chatNotifyOf`: the
 * mark is the narrowest, latest line, so it holds over any instruction, as `effectOf` would rank it); else raised by an
 * `interrupt` instruction on it, lowered by a `quiet` one (the one precedence, `effectOf`), active otherwise. A chat that
 * notifies `off` never reaches here: `pushNew` drops its card.
 */
export function pushLevelOf(
  c: { deadline: string | null; notify?: ChatNotify },
  instructions: Parameters<typeof effectOf>[0],
  now: Date,
  urgentWithinHours = PREFERENCE_DEFAULTS.urgentWithinHours
): PushLevel {
  if (
    urgentWithinHours > 0 &&
    c.deadline !== null &&
    // A passed deadline is urgent no more: the card stays his, and its asker already took its silence.
    Date.parse(c.deadline) > now.getTime() &&
    Date.parse(c.deadline) - now.getTime() <= urgentWithinHours * HOUR
  ) {
    return "time-sensitive";
  }
  if (c.notify === "quiet") {
    return "passive";
  }
  const interrupt = effectOf(instructions, "interrupt", "quiet");
  if (interrupt === undefined) {
    return "active";
  }
  return interrupt ? "time-sensitive" : "passive";
}

const seenStateOf = (
  seen: Seen["seen"],
  looked: string[] | undefined,
  unsentRemovals: Record<string, string>,
  edited: Record<string, string> = {}
): Seen => ({
  ...(Object.keys(edited).length > 0 ? { edited } : {}),
  ...(looked === undefined ? {} : { open: looked }),
  seen,
  ...(Object.keys(unsentRemovals).length > 0 ? { unsentRemovals } : {}),
});

/** Each of `open`'s cards he edited by hand: its `pushId` and his newest edit (`handEditedAt`). */
const editedOf = (open: readonly Open[]): Record<string, string> => {
  const all = readAll();
  return Object.fromEntries(
    open.flatMap((c) => {
      const at = all.get(c.ref)?.handEditedAt;
      return at === undefined ? [] : [[c.pushId, at] as const];
    })
  );
};

/**
 * His hand edit of a card already notified (amendment G): its notification may show his old words, so it is removed
 * from his phone, best effort and once per edit; never a new push. Its Send is refused anyway: it names the `cardVersion` it showed.
 */
const removeEditedNotifications = async (
  edited: Record<string, string>,
  before: Seen
) => {
  // Only a notification he was shown: a card first seen after his edit was never pushed (it is silent), so nothing to remove.
  const changed = Object.entries(edited).flatMap(([pushId, at]) =>
    before.edited?.[pushId] === at || !(pushId in before.seen) ? [] : [pushId]
  );
  if (changed.length === 0) {
    return;
  }
  await notifyRemovals(changed, notifyPhone).catch((e: unknown) =>
    log("run.error", { ...errorOf(e), step: "push.remove-edited" })
  );
};

/** Deduplicated removal timestamps to send on a whole look: fresh removals plus still-fresh failed ones. */
const pendingRemovalsOf = (
  before: Seen | undefined,
  looked: string[] | undefined,
  isWhole: boolean,
  now: Date
): Map<string, string> => {
  const prior: [string, string][] = Object.entries(
    before?.unsentRemovals ?? {}
  );
  if (!isWhole) {
    return new Map<string, string>(prior);
  }
  const lookedSet = new Set<string>(looked);
  const nowMs: number = now.getTime();
  const nowIso: string = now.toISOString();
  const map = new Map<string, string>(
    prior.filter(
      ([id, at]: [string, string]): boolean =>
        !lookedSet.has(id) && nowMs - Date.parse(at) < UNSENT_REMOVAL_FOR_MS
    )
  );
  const freshRemoved: string[] =
    before === undefined
      ? []
      : (before.open ?? []).filter((id: string): boolean => !lookedSet.has(id));
  for (const id of freshRemoved) {
    if (!map.has(id)) {
      map.set(id, nowIso);
    }
  }
  return map;
};

/** Sends pending removals and clears any that succeeded from `SEEN`. */
const settlePendingRemovals = async (
  removalTimestamps: Map<string, string>,
  next: Seen,
  seen: Seen["seen"],
  looked: string[] | undefined,
  nowIso: string,
  edited: Record<string, string>
): Promise<void> => {
  const toRemove: string[] = [...removalTimestamps.keys()];
  if (toRemove.length === 0) {
    return;
  }
  const failedRemovals: string[] = await notifyRemovals(toRemove, notifyPhone);
  const remaining: Record<string, string> = Object.fromEntries(
    failedRemovals.map((id: string): [string, string] => [
      id,
      removalTimestamps.get(id) ?? nowIso,
    ])
  );
  const settled: Seen = seenStateOf(seen, looked, remaining, edited);
  if (!isDeepStrictEqual(next, settled)) {
    writeJson(SEEN, settled);
  }
};

const cardPushesOf = (
  fresh: readonly Open[],
  notify: (draft: Open["draft"]) => "off" | "on" | "quiet",
  projects: ReadonlyMap<string, string>,
  now: Date,
  urgentWithinHours: number
): CardPush[] =>
  fresh.flatMap((c): CardPush[] => {
    const chat: "off" | "on" | "quiet" = notify(c.draft);
    return chat === "off"
      ? []
      : [
          {
            kind: "requestForOwner.new" as const,
            level: pushLevelOf(
              { deadline: c.deadline, notify: chat },
              requestInstructionsOf({
                draft: c.draft,
                matter: c.matter?.id,
                project: projects.get(c.ref),
              }),
              now,
              urgentWithinHours
            ),
            pushId: c.pushId,
          },
        ];
  });

/**
 * Pushes what is new among `open` (in his inbox's order) since the last look, then remembers it; the first run (no
 * state) pushes nothing. A `whole` look holds every open card, and what was open at the last one and is not now is
 * removed from his phone; without it `open` holds only some kinds, and nothing is removed.
 */
async function pushNew(
  open: Open[],
  whole: boolean,
  now = clock(),
  gates = gateStatesOf(now),
  notifyOf = cardNotifyNow
) {
  const { projects, silent } = gates;
  const { urgentWithinHours } = readPreferences();
  const today = dayNow(now);
  const before = readJson<Seen>(SEEN);
  if (!(before || whole)) {
    return;
  }
  const cutoff = daysBefore(today, FORGET_DAYS);
  const seen = Object.fromEntries([
    ...Object.entries(before?.seen ?? {}).filter(([, day]) => day > cutoff),
    ...open.flatMap((c) => [
      [c.pushId, today],
      [subjectIdOf(c), today],
    ]),
  ]);
  const looked = whole ? open.map((c) => c.pushId) : before?.open;
  const removalTimestamps: Map<string, string> = pendingRemovalsOf(
    before,
    looked,
    whole,
    now
  );
  const edited = editedOf(open);
  const next: Seen = seenStateOf(
    seen,
    looked,
    Object.fromEntries(removalTimestamps),
    edited
  );
  // Written before the push, so a new card push that fails is not repeated every look while failed removals persist across crashes.
  if (!isDeepStrictEqual(before, next)) {
    writeJson(SEEN, next);
  }
  if (!before) {
    return;
  }
  if (whole) {
    await settlePendingRemovals(
      removalTimestamps,
      next,
      seen,
      looked,
      now.toISOString(),
      edited
    );
  }
  await removeEditedNotifications(edited, before);
  const fresh = open.filter(
    (c) =>
      c.group === "agent question" &&
      !isSeen(c, before.seen) &&
      !silent.has(c.ref)
  );
  const notify = fresh.length > 0 ? await notifyOf(now) : () => "on" as const;
  await pushInOrder(
    cardPushesOf(fresh, notify, projects, now, urgentWithinHours),
    new Map(fresh.map((c) => [c.pushId, c.ref]))
  );
}

/**
 * How a card's chat notifies now (`chatNotifyOf`, spec §8.2), the chat marks and people read once: its chat's own mark,
 * its 1:1 person's (`personOfChat`), its network's, else `on`; `on` for a card with no chat draft. An `off` chat's card
 * is never pushed (it stays in his inbox, delivered silent); a `quiet` one's is passive.
 */
export async function cardNotifyNow(now: Date) {
  const marks = readChatMarks(now);
  const people = await readPeople();
  const messagingOf = readOnceEach(messagingNow);
  return (
    draft: Partial<Pick<StoredDraft, "channel" | "chat">> | null | undefined
  ): ChatNotify => {
    const source = draft?.channel;
    const m = source ? messagingOf(source) : undefined;
    if (!(source && m && draft?.chat)) {
      return "on";
    }
    const key = m.readChatKeyOf()(draft.chat);
    const summary = m
      .chatList(now, undefined, { chats: [key] })
      .find((c) => c.chat === key);
    return chatNotifyOf(
      marks,
      chatRefOf(source, key),
      summary
        ? personOfChat({ source: SourceName.parse(source), summary }, people)
        : null,
      source
    );
  };
}

/**
 * One at a time, in his inbox's order: the phone shows them as they come. Each one the voice server took is a
 * `requestForOwner.push_accepted` line (the voice server may still skip Apple), by its push id, with its card's id (`ref`,
 * as its `requestForOwner.asked` line names it) and how long the voice server took (`ms`): a slow push reads from
 * `asked` to `push_accepted` to Apple's answer, its `apns.sent` event there (its host, attempts and `ms`).
 */
async function pushInOrder(
  pushes: CardPush[],
  refOf: ReadonlyMap<string, string>
) {
  for (const p of pushes) {
    const started = performance.now();
    if (await notifyPhone(p)) {
      log("requestForOwner.push_accepted", {
        loudness: p.level,
        ms: Math.round(performance.now() - started),
        pushId: p.pushId,
        ref: refOf.get(p.pushId),
      });
    }
  }
}

/** Pushes what is new in his inbox. */
export async function pushNewRequestsForOwner(now = clock()) {
  // A card the gate has not delivered yet (`pending` or `held`) is neither seen nor pushed: it pushes once delivered.
  // Nor a card he put off: its notification goes at this whole look (`pendingRemovalsOf`), as from his screens.
  const gates = gateStatesOf(now);
  const open = (await readInboxRequestsForOwner()).filter(
    (c) => !(gates.notDelivered.has(c.ref) || gates.hidden.has(c.ref))
  );
  await pushNew(open, true, now, gates);
}

/** Pushes the new open requests alone, from the requests' lines: no `readRequestsForOwner`, for while a run holds the memory lock. */
const pushNewSubmittedRequests = (now = clock()) => {
  const gates = gateStatesOf(now);
  return pushNew(
    agentQuestionsNow(now)
      .filter(
        (d) =>
          d.state === "open" &&
          !(gates.notDelivered.has(d.id) || gates.hidden.has(d.id))
      )
      .map((d) => ({
        deadline: d.deadline,
        draft: d.draft,
        group: "agent question" as const,
        matter: d.matter ? { id: d.matter } : null,
        pushId: pushIdOf(d.id),
        ref: d.id,
      })),
    false,
    now,
    gates
  );
};

/** What makes the watcher look at once (`onFileChange`): a request line, or his correction that settles a card (a
 * guessed person named), so its removal reaches his phone in a moment, not at the minute's look. */
export const OWNER_REQUESTS_TRIGGER = {
  dir: MEMORY,
  named: (n: string) =>
    n === basename(OWNER_REQUESTS) || n === basename(CORRECTIONS),
};

/**
 * On a new request line or his correction (`OWNER_REQUESTS_TRIGGER`) and every minute: `pushNewRequestsForOwner`, whose inbox is read again only when what it is read from changed (`readRequestsForOwner`),
 * a run's end, an agent service start and a new day included. A run holding the memory lock (a night's writes are half done) is not
 * read: only a new open request still pushes, from the requests' lines; the run's end shows as the next full look.
 */
export async function pushNewRequestsIfChanged() {
  const failed = (e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.requests_for_owner" });
  // Every minute, not only on a new line: a waiting card that opens after `CONTEST_WAIT` writes none.
  if (isLocked()) {
    await pushNewSubmittedRequests().catch(failed);
    return;
  }
  await pushNewRequestsForOwner().catch(failed);
}
