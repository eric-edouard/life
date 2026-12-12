import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { Push, PushLevel } from "@life/push-relay/push";
import { clock, daysBefore, HOUR } from "../../core/clock";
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
import { DECISIONS } from "../../memory/owner-requests/submitted-request-events";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { readPeople } from "../../memory/people/read-people";
import { decisionSubjectOf } from "../../memory/people/voice-guesses";
import { chatRefOf } from "../../memory/refs/refs";
import { isLocked } from "../../memory/store/memory-lock";
import { CORRECTIONS, MEMORY } from "../../memory/store/memory-paths";
import { dayNow } from "../../memory/time/zone-store";
import type { ChatNotify } from "../../records/chat-mark";
import { notifyPhone } from "../../sources/voice-server/voice-server-push";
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
// wait in the list and push nothing, his yes of 25 Nov 2026, question 18): its kind (`decision.new`), its level
// (`pushLevelOf`) and its `pushId` (an HMAC of its ref under a key that never leaves the Mac). Never a word, a title, a
// question, a name, a count or a ref: it goes through Apple (SECURITY.md). The
// phone reads the card from `read_pending_owner_requests` and writes the notification's text. A card that left his inbox (answered
// anywhere, withdrawn, lapsed) goes as its `pushId` in a background push, and the phone removes its notification. What
// was seen is a small state file of the watcher's, outside `memory/`. A card notifies once per subject (`decisionSubjectOf`):
// one whose ref changes with its question (a voice card's suggested person) is new to the inbox, never to his phone.

export const SEEN = join(WATCH, "seen-decisions.json");
/** A card not open for this many days is forgotten, so one that returns is new again. */
const FORGET_DAYS = 30;

/** The most `pushId`s one removal push carries: Apple's 4 KB payload. */
const REMOVED_MAX = 100;

interface Seen {
  /** The `pushId`s open at the last whole look (`whole`): one gone since is removed from his phone. */
  open?: string[];
  /** Each card's `pushId` and its subject's (`subjectIdOf`), and the last day it was seen open. */
  seen: Record<string, string>;
}

type Open = Pick<
  InboxRequestForOwner,
  "deadline" | "group" | "pushId" | "ref"
> & {
  draft?: StoredDraft | null;
  matter?: { id: string } | null;
};

/** The one push a card has: its kind and its id, never a word of it. */
type CardPush = Extract<Push, { kind: "decision.new" }>;

/** The id a card's subject is seen under: its `pushId` when the subject is its ref. */
const subjectIdOf = (c: Open) => {
  const subject = decisionSubjectOf(c.ref);
  return subject === c.ref ? c.pushId : pushIdOf(subject);
};
const isSeen = (c: Open, seen: Seen["seen"]) =>
  c.pushId in seen || subjectIdOf(c) in seen;

/**
 * The open cards the gate has not read yet (`pending`), those it delivered never to push (`silent`, a sensitive
 * subject), and each one's asking agent's project (`projects`), which his instructions on it hold on as at its gate.
 */
function gateStatesOf(now: Date) {
  const open = agentQuestionsNow(now).filter((d) => d.state === "open");
  const states = open.map((d) => [d.id, deliveryOf(d, now)] as const);
  return {
    pending: new Set(
      states.flatMap(([id, x]) => (x.state === "pending" ? [id] : []))
    ),
    projects: new Map(
      open.flatMap((d) => (d.project ? [[d.id, d.project] as const] : []))
    ),
    silent: new Set(
      states.flatMap(([id, x]) =>
        x.state === "delivered" && x.silent ? [id] : []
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

/**
 * Pushes what is new among `open` (in his inbox's order) since the last look, then remembers it; the first run (no
 * state) pushes nothing. A `whole` look holds every open card, and what was open at the last one and is not now is
 * removed from his phone; without it `open` holds only some kinds, and nothing is removed.
 */
async function pushNew(
  open: Open[],
  whole: boolean,
  now = clock(),
  notifyOf = cardNotifyNow
) {
  const { projects, silent } = gateStatesOf(now);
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
  const next: Seen = { ...(looked ? { open: looked } : {}), seen };
  // Written before the push, so one that fails is not repeated every look: the inbox still tells him.
  if (!isDeepStrictEqual(before, next)) {
    writeJson(SEEN, next);
  }
  if (!before) {
    return;
  }
  const removed = whole
    ? (before.open ?? []).filter((id) => !looked?.includes(id))
    : [];
  // ponytail: past REMOVED_MAX at once, the phone's next whole read of the inbox removes the rest.
  if (removed.length > 0) {
    await notifyPhone({
      kind: "decisions.removed",
      removed: removed.slice(0, REMOVED_MAX),
    });
  }
  const fresh = open.filter(
    (c) =>
      c.group === "agent question" &&
      !isSeen(c, before.seen) &&
      !silent.has(c.ref)
  );
  const notify = fresh.length > 0 ? await notifyOf(now) : () => "on" as const;
  const pushes: CardPush[] = fresh.flatMap((c) => {
    const chat = notify(c.draft);
    return chat === "off"
      ? []
      : [
          {
            kind: "decision.new" as const,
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
  await pushInOrder(pushes);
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
  return (draft: StoredDraft | null | undefined): ChatNotify => {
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
 * `decision.push_accepted` line (the voice server may still skip Apple), by its push id; Apple's answer is its `apns.sent` event there.
 */
async function pushInOrder(pushes: CardPush[]) {
  for (const p of pushes) {
    // biome-ignore lint/performance/noAwaitInLoops: in his inbox's order
    if (await notifyPhone(p)) {
      log("decision.push_accepted", { loudness: p.level, pushId: p.pushId });
    }
  }
}

/** Pushes what is new in his inbox. */
export async function pushNewRequestsForOwner(now = clock()) {
  // A card the gate has not read yet is neither seen nor pushed: it pushes once delivered.
  const { pending } = gateStatesOf(now);
  const open = (await readInboxRequestsForOwner()).filter(
    (c) => !pending.has(c.ref)
  );
  await pushNew(open, true, now);
}

/** Pushes the new open decisions alone, from the decisions' lines: no `readRequestsForOwner`, for while a run holds the memory lock. */
const pushNewSubmittedRequests = () =>
  pushNew(
    agentQuestionsNow()
      .filter((d) => d.state === "open" && deliveryOf(d).state !== "pending")
      .map((d) => ({
        deadline: d.deadline,
        draft: d.draft,
        group: "agent question" as const,
        matter: d.matter ? { id: d.matter } : null,
        pushId: pushIdOf(d.id),
        ref: d.id,
      })),
    false
  );

/** What makes the watcher look at once (`onFileChange`): a decision line, or his correction that settles a card (a
 * guessed person named), so its removal reaches his phone in a moment, not at the minute's look. */
export const DECISIONS_TRIGGER = {
  dir: MEMORY,
  named: (n: string) =>
    n === basename(DECISIONS) || n === basename(CORRECTIONS),
};

/**
 * On a new decision line or his correction (`DECISIONS_TRIGGER`) and every minute: `pushNewRequestsForOwner`, whose inbox is read again only when what it is read from changed (`readRequestsForOwner`),
 * a run's end, an agent service start and a new day included. A run holding the memory lock (a night's writes are half done) is not
 * read: only a new open decision still pushes, from the decisions' lines; the run's end shows as the next full look.
 */
export async function pushNewRequestsIfChanged() {
  const failed = (e: Error) =>
    log("run.error", { ...errorOf(e), step: "watch.decisions" });
  // Every minute, not only on a new line: a waiting card that opens after `CONTEST_WAIT` writes none.
  if (isLocked()) {
    await pushNewSubmittedRequests().catch(failed);
    return;
  }
  await pushNewRequestsForOwner().catch(failed);
}
