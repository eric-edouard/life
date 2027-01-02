import { basename, join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import type { Push, PushLevel } from "@life/push-relay/push";

import { clock, DAY, daysBefore, HOUR } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { pushIdOf } from "../../core/push-id";
import { SourceName } from "../../core/source-name";
import type { StoredDraft } from "../../memory/asks/draft";
import { deletionsNow } from "../../memory/corrections/corrections";
import type { Party } from "../../memory/identity/party";
import { readDraftShown } from "../../memory/lookups/find-refs";
import { effectOf } from "../../memory/matters/instructions";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { deliveryOf } from "../../memory/owner-requests/owner-request-delivery";
import {
  requestInstructionsOf,
  withDraftPerson,
} from "../../memory/owner-requests/owner-request-problems";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import {
  isHiddenByDeletion,
  readAll,
} from "../../memory/owner-requests/submitted-request-state";
import type { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import type { NetworkIdentity } from "../../memory/people/read-people";
import {
  readPeople,
  withNetworkIdentity,
} from "../../memory/people/read-people";
import { requestSubjectOf } from "../../memory/people/voice-naming";
import { chatRefOf } from "../../memory/refs/refs";
import { isLocked } from "../../memory/store/memory-lock";
import { CORRECTIONS, MEMORY } from "../../memory/store/memory-paths";
import { dayNow } from "../../memory/time/zone-store";
import {
  notifyPhone,
  notifyRemovals,
} from "../../phone-push/voice-server-push";
import type { ChatNotify } from "../../records/chat-mark";
import { ME } from "../../records/people-file";
import { WATCH } from "../../voice-server/voice-store";
import { personOfChat } from "../messaging/chat-list";
import {
  chatNotifyOf,
  messagingNow,
  readChatMarks,
  readOnceEach,
} from "../messaging/chat-marks";
import { readHiddenSubjectsNow } from "../messaging/hidden-in-life";
import { readListedRequests } from "../open-requests/open-requests";

// A push for each agent's card the gate delivers, once, the only push of cards (the v4 plan, bundle E; Life's own checks
// wait in the list and push nothing, his yes of 25 Nov 2026, question 18, except a broken setup, pushed by `look-for-broken-setup.ts` and removed here once fixed): its kind (`requestForOwner.new`), its level
// (`pushLevelOf`) and its `pushId` (an HMAC of its ref under a key that never leaves the Mac). Never a word, a title, a
// question, a name, a count or a ref: it goes through Apple (SECURITY.md). The
// phone reads the card from `read_pending_owner_requests` and writes the notification's text. A card that left the open requests (answered
// anywhere, withdrawn, lapsed) goes as its `pushId` in a background push, and the phone removes its notification. What
// was seen is a small state file of the watcher's, outside `memory/`. A card notifies once per subject (`requestSubjectOf`):
// one whose ref changes with its question (a voice card's suggested person) is new to the open requests, never to his phone.

export const SEEN = join(WATCH, "seen-requests-for-owner.json");
/** A card not open for this many days is forgotten, so one that returns is new again. */
const FORGET_DAYS = 30;
/** A card removal still unsent this long after it left is dropped: a foreground sync cleans up older notifications. */
const UNSENT_REMOVAL_FOR_MS: number = DAY;

interface Seen {
  /** Each open card's `pushId` and his newest hand edit of it (`handEditedAt`): a newer edit removes its notification, once. */
  edited?: Record<string, string>;
  /** Each failed scheduled send's `pushId` and its `notSent.at`: pushed once per failure even when silent, edited or previously seen. */
  failedScheduled?: Record<string, string>;
  /** The `pushId`s open at the last whole look (`whole`): one gone since is removed from his phone. */
  open?: string[];
  /** Each card's `pushId` and its subject's (`subjectIdOf`), and the last day it was seen open. */
  seen: Record<string, string>;
  /** Removal `pushId`s whose push the voice server did not take, keyed by first failure instant (idempotent retry, bounded to a day). */
  unsentRemovals?: Record<string, string>;
}

type Open = Pick<
  OpenRequestForOwner,
  "deadline" | "group" | "pushId" | "ref"
> & {
  draft?: StoredDraft | null;
  mailParty?: { ref: string } | null;
  matter?: { id: string; onlyParty?: { ref?: string } | null } | null;
  networkIdentity?: { party?: { ref: string } | null } | null;
  onMatters?: readonly { id: string }[] | null;
  subject?: string | null;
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
 * The open cards whose push is still to come (`pending` or `held`, on his screens or not),
 * those delivered never to push (`silent`, a sensitive subject), and each one's asking agent's project (`projects`),
 * which his instructions on it hold on as at its gate.
 */
function gateStatesOf(now: Date) {
  const cards = agentQuestionsNow(now);
  const open = cards.filter((d) => d.state === "open");
  const states = open.map((d) => [d.id, deliveryOf(d, now)] as const);
  const isShown = readDraftShown("push", now);
  return {
    /** The open cards the gate delivered: a card not here (answered meanwhile, still held) has nothing to say. */
    delivered: new Set(
      states.flatMap(([id, x]) => (x.state === "delivered" ? [id] : []))
    ),
    /** Open cards pushes leave out by the one visibility rule (`DRAFT_READERS.push`): put off, deleted, waiting. */
    hidden: new Set(open.flatMap((d) => (isShown(d) ? [] : [d.id]))),
    notDelivered: new Set(
      states.flatMap(([id, x]) => (x.state === "delivered" ? [] : [id]))
    ),
    projects: new Map(
      open.flatMap((d) =>
        d.project !== undefined && d.project !== ""
          ? [[d.id, d.project] as const]
          : []
      )
    ),
    // His hand edit counts as silent (amendment O): a card he already wrote himself is never pushed as new.
    silent: new Set(
      open.flatMap((d, i) => {
        const state = states[i]?.[1];
        return state?.state === "delivered" &&
          (state.silent === true || d.handEditedAt !== undefined)
          ? [d.id]
          : [];
      })
    ),
  };
}

/** How near its deadline a card's push breaks through a Focus. */
const URGENT_WITHIN = 3 * HOUR;

/**
 * A delivered card's push, the one rule: passive under his `quiet` on it, its deadline included (the gate holds an
 * agent's card then; this is a card it never reads, or his words since); else time-sensitive (iOS lets one through a
 * Focus) within `URGENT_WITHIN` of its deadline; else passive when its chat
 * notifies `quiet` (`chatNotifyOf`: the mark is the narrowest, latest line, so it holds over an `interrupt`, as
 * `effectOf` would rank it); else raised by an `interrupt` on it (the one precedence, `effectOf`), active otherwise. A
 * chat that notifies `off` never reaches here: `pushNew` drops its card.
 */
export function pushLevelOf(
  c: { deadline: string | null; notify?: ChatNotify },
  instructions: Parameters<typeof effectOf>[0],
  now: Date
): PushLevel {
  const interrupt = effectOf(instructions, "interrupt", "quiet");
  if (interrupt === false) {
    return "passive";
  }
  if (
    c.deadline !== null &&
    // A passed deadline is urgent no more: the card stays his, and its asker already took its silence.
    Date.parse(c.deadline) > now.getTime() &&
    Date.parse(c.deadline) - now.getTime() <= URGENT_WITHIN
  ) {
    return "time-sensitive";
  }
  if (c.notify === "quiet") {
    return "passive";
  }
  return interrupt ? "time-sensitive" : "active";
}

const seenStateOf = (
  seen: Seen["seen"],
  looked: string[] | undefined,
  unsentRemovals: Record<string, string>,
  edited: Record<string, string> = {},
  failedScheduled: Record<string, string> = {}
): Seen => ({
  ...(Object.keys(edited).length > 0 ? { edited } : {}),
  ...(Object.keys(failedScheduled).length > 0 ? { failedScheduled } : {}),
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

/** Sends pending removals and clears any that succeeded from `SEEN`. Returns the removals still unsent. */
const settlePendingRemovals = async (
  removalTimestamps: Map<string, string>,
  next: Seen,
  seen: Seen["seen"],
  looked: string[] | undefined,
  nowIso: string,
  edited: Record<string, string>
): Promise<Record<string, string>> => {
  const toRemove: string[] = [...removalTimestamps.keys()];
  if (toRemove.length === 0) {
    return {};
  }
  const failedRemovals: string[] = await notifyRemovals(toRemove, notifyPhone);
  const remaining: Record<string, string> = Object.fromEntries(
    failedRemovals.map((id: string): [string, string] => [
      id,
      removalTimestamps.get(id) ?? nowIso,
    ])
  );
  const settled: Seen = seenStateOf(
    seen,
    looked,
    remaining,
    edited,
    next.failedScheduled
  );
  if (!isDeepStrictEqual(next, settled)) {
    writeJson(SEEN, settled);
  }
  return remaining;
};

/** `none`: decided, and it stays quiet for good, like a card already seen, whatever changes after. */
export type CardPushLevel = PushLevel | "none";

/**
 * How loud each of `open`'s cards may notify his phone now, by its ref, for a phone that notifies from its own read
 * (`read_life_conversation`): the push's own rule (`decideLevels`). A card left out is not decided in this read, so it is
 * neither notified nor seen: Life's own check, one the gate has not delivered, one he put off or deleted, or one
 * answered since `open` was read.
 */
export async function cardPushLevelsNow(
  open: readonly Omit<Open, "pushId">[],
  now: Date
): Promise<Map<string, CardPushLevel>> {
  const gates = gateStatesOf(now);
  return await decideLevels(
    open.filter((c) => gates.delivered.has(c.ref) && !gates.hidden.has(c.ref)),
    now,
    gates,
    cardNotifyNow
  );
}

/** Resolves whether each card targets a hidden person, chat or matter (read once per push pass). */
async function hiddenMatcherNow(now: Date) {
  const visibility = await readHiddenSubjectsNow(now);
  return (c: Omit<Open, "pushId">) => visibility.isRequestHidden(c);
}

/** The one rule, on cards the gate let through: `none` for one delivered silent, edited by hand, hidden in Life, or whose chat notifies `off`. */
async function decideLevels(
  cards: readonly Omit<Open, "pushId">[],
  now: Date,
  gates: ReturnType<typeof gateStatesOf>,
  notifyOf: typeof cardNotifyNow,
  isHiddenOf?: (c: Omit<Open, "pushId">) => boolean
): Promise<Map<string, CardPushLevel>> {
  const agents = cards.filter((c) => c.group === "agent question");
  const isHidden = isHiddenOf ?? (await hiddenMatcherNow(now));
  const silent = agents.flatMap((c) =>
    gates.silent.has(c.ref) || isHidden(c) ? [[c.ref, "none"] as const] : []
  );
  const mayPush = agents.filter(
    (c) => !(gates.silent.has(c.ref) || isHidden(c))
  );
  if (mayPush.length === 0) {
    return new Map(silent);
  }
  const notify = await notifyOf(now);
  const people = await readPeople();
  return new Map([
    ...silent,
    ...mayPush.map((c) => {
      const chat = notify(c.draft);
      return [
        c.ref,
        chat === "off"
          ? "none"
          : pushLevelOf(
              { deadline: c.deadline, notify: chat },
              requestInstructionsOf(
                withDraftPerson(people, {
                  draft: c.draft,
                  matter: c.matter?.id,
                  project: gates.projects.get(c.ref),
                })
              ),
              now
            ),
      ] as const;
    }),
  ]);
}

/**
 * Pushes what is new among `open` (in their order) since the last look, then remembers it; the first run (no
 * state) pushes nothing. A `whole` look holds every open card, and what was open at the last one and is not now (or
 * became hidden in Life) is removed from his phone; hidden cards stay recorded in `seen` without pushing so unhiding
 * never floods duplicate backlogged notifications. Without `whole`, `open` holds only some kinds, and nothing is removed.
 */
async function pushNew(
  open: Open[],
  whole: boolean,
  now = clock(),
  gates = gateStatesOf(now),
  notifyOf = cardNotifyNow
) {
  const today = dayNow(now);
  const before = readJson<Seen>(SEEN);
  if (!(before || whole)) {
    return;
  }
  const isHidden = await hiddenMatcherNow(now);
  const cutoff = daysBefore(today, FORGET_DAYS);
  const edited = editedOf(open);
  if (!before) {
    const seen: Record<string, string> = Object.fromEntries(
      open.flatMap((c): [string, string][] => [
        [c.pushId, today],
        [subjectIdOf(c), today],
      ])
    );
    const looked = open.filter((c) => !isHidden(c)).map((c) => c.pushId);
    writeJson(SEEN, seenStateOf(seen, looked, {}, edited));
    return;
  }
  const fresh = open.filter((c) => !isSeen(c, before.seen));
  const levels = await decideLevels(fresh, now, gates, notifyOf, isHidden);
  const toPush = fresh.flatMap((c): { card: Open; push: CardPush }[] => {
    const level = levels.get(c.ref);
    return level === undefined || level === "none"
      ? []
      : [
          {
            card: c,
            push: { kind: "requestForOwner.new", level, pushId: c.pushId },
          },
        ];
  });
  const toPushIds = new Set(toPush.map((x) => x.card.pushId));
  // Cards that will be pushed stay out of `seen` and `open` until `notifyPhone` accepts them, so a failed push retries
  // while the card stays open and never emits a spurious removal if it closes first. Silent/hidden/off-chat cards are
  // marked seen immediately so unhiding never floods.
  const seen: Record<string, string> = Object.fromEntries([
    ...Object.entries(before.seen).filter(([, day]) => day > cutoff),
    ...open
      .filter((c) => !toPushIds.has(c.pushId))
      .flatMap((c): [string, string][] => [
        [c.pushId, today],
        [subjectIdOf(c), today],
      ]),
  ]);
  const beforeOpen = new Set(before.open);
  const looked = whole
    ? open
        .filter(
          (c) => !isHidden(c) && (c.pushId in seen || beforeOpen.has(c.pushId))
        )
        .map((c) => c.pushId)
    : before.open;
  const removalTimestamps: Map<string, string> = pendingRemovalsOf(
    before,
    looked,
    whole,
    now
  );
  const failedScheduled = before.failedScheduled ?? {};
  const next: Seen = seenStateOf(
    seen,
    looked,
    Object.fromEntries(removalTimestamps),
    edited,
    failedScheduled
  );
  if (!isDeepStrictEqual(before, next)) {
    writeJson(SEEN, next);
  }
  const remainingRemovals = whole
    ? await settlePendingRemovals(
        removalTimestamps,
        next,
        seen,
        looked,
        now.toISOString(),
        edited
      )
    : (before.unsentRemovals ?? {});
  await removeEditedNotifications(edited, before);
  const accepted = new Set<string>();
  try {
    await pushInOrder(
      toPush.map((x) => x.push),
      new Map(toPush.map((x) => [x.card.pushId, x.card.ref])),
      accepted
    );
  } finally {
    if (accepted.size > 0) {
      for (const { card: c } of toPush) {
        if (accepted.has(c.pushId)) {
          seen[c.pushId] = today;
          seen[subjectIdOf(c)] = today;
        }
      }
      const nextLooked = whole
        ? open
            .filter(
              (c) =>
                !isHidden(c) && (c.pushId in seen || beforeOpen.has(c.pushId))
            )
            .map((c) => c.pushId)
        : before.open;
      writeJson(
        SEEN,
        seenStateOf(
          seen,
          nextLooked,
          remainingRemovals,
          edited,
          failedScheduled
        )
      );
    }
  }
}

/**
 * How a card's chat notifies now (`chatNotifyOf`, spec §8.2), the chat marks and people read once: its chat's own mark,
 * its 1:1 person's (`personOfChat`), its network's, else `on`; `on` for a card with no chat draft. An `off` chat's card
 * is never pushed (it stays in the open requests, delivered silent); a `quiet` one's is passive.
 */
export async function cardNotifyNow(now: Date) {
  const marks = readChatMarks(now);
  const people = await readPeople();
  const messagingOf = readOnceEach(messagingNow);
  return (
    draft: Partial<Pick<StoredDraft, "channel" | "chat">> | null | undefined
  ): ChatNotify => {
    const source = draft?.channel;
    const chat = draft?.chat;
    const m =
      source !== undefined && source !== "" ? messagingOf(source) : undefined;
    if (
      source === undefined ||
      source === "" ||
      m === undefined ||
      chat === undefined ||
      chat === ""
    ) {
      return "on";
    }
    const key = m.readChatKeyOf()(chat);
    const summary = m
      .chatList(now, undefined, { chats: [key], only: true })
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
 * One at a time, in their order: the phone shows them as they come. Each one the voice server took is a
 * `requestForOwner.push_accepted` line (the voice server may still skip Apple), by its push id, with its card's id (`ref`,
 * as its `requestForOwner.asked` line names it) and how long the voice server took (`ms`): a slow push reads from
 * `asked` to `push_accepted` to Apple's answer, its `apns.sent` event there (its host, attempts and `ms`).
 */
async function pushInOrder(
  pushes: CardPush[],
  refOf: ReadonlyMap<string, string>,
  accepted: Set<string>
) {
  for (const p of pushes) {
    const started = performance.now();
    if (await notifyPhone(p)) {
      accepted.add(p.pushId);
      log("requestForOwner.push_accepted", {
        loudness: p.level,
        ms: Math.round(performance.now() - started),
        pushId: p.pushId,
        ref: refOf.get(p.pushId),
      });
    }
  }
}

/** Pushes what is new in the open requests. */
export async function pushNewRequestsForOwner(now = clock()) {
  // A card the gate has not delivered yet (`pending` or `held`) is neither seen nor pushed: it pushes once delivered.
  // Nor a card he put off: its notification goes at this whole look (`pendingRemovalsOf`), as from his screens.
  const gates = gateStatesOf(now);
  const open = (await readListedRequests()).filter(
    (c) => !(gates.notDelivered.has(c.ref) || gates.hidden.has(c.ref))
  );
  await pushNew(open, true, now, gates);
}

const OWNER_REF = `person:${ME}`;

interface LockedDraftCard {
  confirm: LockedDraftCard[];
  draft: StoredDraft | null;
  mailParty?: Party;
  networkIdentity?: NetworkIdentity | null;
  ref: string;
}

/** Pushes the new open requests alone, from the requests' lines: no `readRequestsForOwner`, for while a run holds the memory lock. */
const pushNewSubmittedRequests = async (now = clock()) => {
  const gates = gateStatesOf(now);
  const eligible = agentQuestionsNow(now).filter(
    (d) =>
      d.state === "open" &&
      !(gates.notDelivered.has(d.id) || gates.hidden.has(d.id))
  );
  if (eligible.length === 0) {
    return await pushNew([], false, now, gates);
  }
  const people = await readPeople();
  const mergedInto = readMergedInto();
  const open: Open[] = eligible.map((d) => {
    const matterId =
      d.matter !== undefined && d.matter !== ""
        ? mergedInto(d.matter)
        : undefined;
    const storedMatter =
      matterId !== undefined ? readMatterById(matterId) : undefined;
    const nonOwnerPeople = storedMatter
      ? [
          ...new Set(
            storedMatter.people
              .map((p) => people.canon(p))
              .filter((p) => p !== OWNER_REF)
          ),
        ]
      : [];
    const onlyParty =
      nonOwnerPeople.length === 1 && nonOwnerPeople[0] !== undefined
        ? { ref: nonOwnerPeople[0] }
        : undefined;
    const seedCard: LockedDraftCard = {
      confirm: [],
      draft: d.draft ?? null,
      ref: d.id,
    };
    const identified = withNetworkIdentity(seedCard, new Map(), people);
    return {
      deadline: d.deadline,
      draft: d.draft,
      group: "agent question" as const,
      ...(identified.mailParty !== undefined
        ? { mailParty: identified.mailParty }
        : {}),
      matter:
        matterId !== undefined
          ? { id: matterId, ...(onlyParty ? { onlyParty } : {}) }
          : null,
      ...(identified.networkIdentity !== undefined &&
      identified.networkIdentity !== null
        ? { networkIdentity: identified.networkIdentity }
        : {}),
      pushId: pushIdOf(d.id),
      ref: d.id,
      subject: d.subject ?? null,
    };
  });
  return await pushNew(open, false, now, gates);
};

/** What makes the watcher look at once (`onFileChange`): a request line, or his correction that settles a card (a
 * guessed person named), so its removal reaches his phone in a moment, not at the minute's look. */
export const OWNER_REQUESTS_TRIGGER = {
  dir: MEMORY,
  named: (n: string) =>
    n === basename(OWNER_REQUESTS) || n === basename(CORRECTIONS),
};

/**
 * Pushes a failed scheduled send once (`requestForOwner.new`, opaque `pushId` only), even if the card was delivered
 * silent (such as `via: "ask"`), hand-edited, or already pushed before approval. Records the failure's `notSent.at` in
 * `SEEN` so neither a repeat call nor a regular `pushNew` pass pushes it a second time. `not_accepted`: still owed (the
 * network is often not back yet when a computer wakes); owed for a day at most.
 */
export async function pushFailedScheduledCard(
  card: ReturnType<typeof readSubmittedRequestById>,
  id: string,
  now = clock(),
  notify = notifyPhone
): Promise<"not_accepted" | "not_owed" | "pushed"> {
  if (
    !card ||
    card.state !== "open" ||
    card.notSent === undefined ||
    Date.parse(card.notSent.at) + DAY < now.getTime() ||
    isHiddenByDeletion(deletionsNow().refs, card)
  ) {
    return "not_owed";
  }
  const pushId = pushIdOf(id);
  if (readJson<Seen>(SEEN)?.failedScheduled?.[pushId] === card.notSent.at) {
    return "not_owed";
  }
  const push: CardPush = {
    kind: "requestForOwner.new",
    level: "active",
    pushId,
  };
  const started = performance.now();
  const accepted = await notify(push);
  if (!accepted) {
    return "not_accepted";
  }
  log("requestForOwner.push_accepted", {
    loudness: push.level,
    ms: Math.round(performance.now() - started),
    pushId,
    ref: id,
    scheduledFailed: true,
  });
  // Read after the push: the regular look may have written meanwhile.
  const before = readJson<Seen>(SEEN);
  const today = dayNow(now);
  const subject = requestSubjectOf(id);
  const subjectId = subject === id ? pushId : pushIdOf(subject);
  const seen: Seen["seen"] = {
    ...before?.seen,
    [pushId]: today,
    [subjectId]: today,
  };
  const looked =
    before?.open === undefined
      ? undefined
      : before.open.includes(pushId)
        ? before.open
        : [...before.open, pushId];
  const failedScheduled = {
    ...before?.failedScheduled,
    [pushId]: card.notSent.at,
  };
  writeJson(
    SEEN,
    seenStateOf(
      seen,
      looked,
      before?.unsentRemovals ?? {},
      before?.edited ?? {},
      failedScheduled
    )
  );
  return "pushed";
}

/**
 * On a new request line or his correction (`OWNER_REQUESTS_TRIGGER`) and every minute: `pushNewRequestsForOwner`, whose open requests are read again only when what it is read from changed (`readRequestsForOwner`),
 * a run's end, an agent service start and a new day included. A run holding the memory lock (a night's writes are half done) is not
 * read: only a new open request still pushes, from the requests' lines; the run's end shows as the next full look.
 */
export async function pushNewRequestsIfChanged() {
  // Every minute, not only on a new line: a waiting card that opens after `CONTEST_WAIT` writes none.
  if (isLocked()) {
    await pushNewSubmittedRequests();
    return;
  }
  await pushNewRequestsForOwner();
}
