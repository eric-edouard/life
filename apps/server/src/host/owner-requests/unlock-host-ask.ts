import { clock } from "../../core/clock";
import { notDone } from "../../core/refused";
import { isUnlockOn } from "../../core/settings";
import { withdrawRequestsByLife } from "../../memory/needs-owner/submit-owner-request";
import {
  readOpenSubmittedRequestsWithClosure,
  readSubmittedRequestById,
} from "../../memory/owner-requests/submitted-requests";
import { hostPlatform } from "../platform/host-platform";
import {
  FACE_ID_DEADLINE_MS,
  faceIdOutcomeOf,
  requestOwnerFaceId,
} from "./face-id-check";
import type {
  FaceIdCaller,
  FaceIdResult,
  FaceIdWaitOptions,
  VerifiedCard,
} from "./face-id-check";

// `ask_owner_to_unlock_host` (his yes of 21 Dec 2026, "go ahead, build it";
// plan/2026-12-23-unlock-options.md, section 4): an agent asks him to unlock his computer. It is an ask, not an act: one fixed Face ID card whose
// `unlocksHost` option his phone answers only after its own unlock behind Face ID succeeded (`POST /unlock/start`, then
// `/finish`). Asked through `requestOwnerFaceId` with its own card; never held inline (Ask Life's inline confirm unlocks nothing).

/** Life's withdrawal reason when an open unlock card is settled because the computer is already unlocked. */
export const ALREADY_UNLOCKED_WHY = "Computer is already unlocked.";

/** How often an active `ask_owner_to_unlock_host` wait re-reads macOS lock state to catch unlocks by other routes. */
export const UNLOCK_LOCK_POLL_MS = 2_000;

export type UnlockAskResult =
  | Exclude<FaceIdResult, { status: "verified" }>
  | { answeredAt: string; ref: string; status: "still_locked" }
  | { answeredAt?: string; ref?: string; status: "unlocked" };

/** The one fixed unlock card. Pure. */
export function unlockRequestOf(why: string, doorLine: string, now: Date) {
  return {
    ask: "Unlock your computer",
    context: `${why.trim()}\n\n${doorLine}`,
    deadline: new Date(now.getTime() + FACE_ID_DEADLINE_MS).toISOString(),
    onSilence: null,
    options: [
      {
        id: "unlock",
        label: "Unlock",
        unlocksHost: true as const,
        verifiesOwner: true as const,
      },
      { icon: "no" as const, id: "decline", label: "Not now" },
    ],
    push: "now" as const,
    question: "Unlock your computer?",
    recommended: "unlock",
    title: "Unlock your computer",
  };
}

export const UNLOCK_ASK: VerifiedCard = {
  askOf: unlockRequestOf,
  // Ask Life's inline Face ID confirm unlocks nothing: this card is never held inline.
  isInline: false,
  isOf: (d) => d.options.some((o) => o.unlocksHost === true),
  noun: "unlock ask",
};

/** What `ask_owner_to_unlock_host` reads of the host: injectable for tests. */
export interface UnlockHost {
  isMacHost?: boolean;
  /** His switch in Settings. */
  isOn?: () => boolean;
  /** How often the wait loop checks `readIsLocked` (defaults to `UNLOCK_LOCK_POLL_MS`). */
  lockPollMs?: number;
  /** Null: the lock screen couldn't be read. */
  readIsLocked?: () => Promise<boolean | null>;
}

const openUnlockAskIds = (now: Date): string[] =>
  readOpenSubmittedRequestsWithClosure(now)
    .all.filter(
      (d) => (d.state === "open" || d.state === "held") && UNLOCK_ASK.isOf(d)
    )
    .map((d) => d.id);

/** Withdraws every open or held unlock card once the host is confirmed unlocked. */
export async function withdrawOpenUnlockAsks(now = clock()): Promise<string[]> {
  const ids = openUnlockAskIds(now);
  if (ids.length === 0) {
    return [];
  }
  return await withdrawRequestsByLife(ids, ALREADY_UNLOCKED_WHY, now);
}

/**
 * Checks whether any unlock card is open; only then reads the lock screen, and withdraws open unlock cards when strict
 * `readLocked() === false` (never on `null`). Zero subprocesses when no unlock card is open.
 */
export async function withdrawOpenUnlockAsksIfUnlocked(
  readLocked: () => Promise<boolean | null> = hostPlatform.readIsLocked,
  now = clock()
): Promise<string[]> {
  const ids = openUnlockAskIds(now);
  if (ids.length === 0) {
    return [];
  }
  if ((await readLocked()) !== false) {
    return [];
  }
  return await withdrawRequestsByLife(ids, ALREADY_UNLOCKED_WHY, now);
}

/**
 * Runs `ask_owner_to_unlock_host`: never asks a card when the computer already reads unlocked, withdraws open unlock
 * cards and returns `unlocked` as soon as it unlocks while waiting or on `ref` resume, and reads the lock screen after
 * a verified answer (`unlocked` or `still_locked`).
 */
export async function askOwnerToUnlockHost(
  args: { ref?: string; why?: string },
  caller: FaceIdCaller,
  opts: FaceIdWaitOptions & UnlockHost = {}
): Promise<UnlockAskResult> {
  const now = opts.now ?? clock;
  const readLocked = opts.readIsLocked ?? hostPlatform.readIsLocked;
  const isMacHost = opts.isMacHost ?? hostPlatform.unlocksFromPhone;
  const isOn = opts.isOn ?? isUnlockOn;
  const lockPollMs = opts.lockPollMs ?? UNLOCK_LOCK_POLL_MS;

  if (args.ref === undefined) {
    if (!isMacHost) {
      return {
        status: "unavailable",
        why: "Unlock from phone is macOS only: this host can't be unlocked from the owner's phone.",
      };
    }
    const reason = args.why?.trim();
    if (reason === undefined || reason === "") {
      throw notDone(
        `give \`why\` (shown on the card) or \`ref\` (a pending ${UNLOCK_ASK.noun}).`
      );
    }
    if ((await readLocked()) === false) {
      await withdrawOpenUnlockAsks(now());
      return { status: "unlocked" };
    }
    if (!isOn()) {
      return {
        status: "unavailable",
        why: "Unlock from phone is off. He turns it on in Life on his phone.",
      };
    }
  } else {
    const current = now();
    const d = readSubmittedRequestById(args.ref, current);
    if (!d || !UNLOCK_ASK.isOf(d)) {
      throw notDone(`${args.ref} is no ${UNLOCK_ASK.noun}.`);
    }
    if (!caller.ownsFaceIdRequest(d)) {
      throw notDone(`${args.ref} was asked by another agent.`);
    }
    if (
      faceIdOutcomeOf(d, current) === undefined &&
      (await readLocked()) === false
    ) {
      await withdrawOpenUnlockAsks(current);
      return { ref: d.id, status: "unlocked" };
    }
  }

  let lastLockCheckMs = now().getTime();
  const outcome = await requestOwnerFaceId(
    args,
    caller,
    {
      ...opts,
      onPoll: async (_id, current) => {
        if (current.getTime() - lastLockCheckMs < lockPollMs) {
          return;
        }
        lastLockCheckMs = current.getTime();
        if ((await readLocked()) === false) {
          await withdrawOpenUnlockAsks(current);
        }
      },
    },
    UNLOCK_ASK
  );
  if (outcome.status === "verified") {
    const isLocked = await readLocked();
    return {
      answeredAt: outcome.answeredAt,
      ref: outcome.ref,
      // Only a lock screen read unlocked is `unlocked`; unreadable is never taken for it.
      status: isLocked === false ? "unlocked" : "still_locked",
    };
  }
  if (
    outcome.status === "withdrawn" &&
    outcome.why === ALREADY_UNLOCKED_WHY &&
    (await readLocked()) === false
  ) {
    return { ref: outcome.ref, status: "unlocked" };
  }
  return outcome;
}
