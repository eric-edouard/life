import { hostPlatform } from "../platform/host-platform";
import { readIsLocked, UNLOCK_PAUSED } from "../platform/unlock-mac";
import {
  FACE_ID_DEADLINE_MS,
  type FaceIdCaller,
  type FaceIdResult,
  type FaceIdWaitOptions,
  requestOwnerFaceId,
  type VerifiedCard,
} from "./face-id-check";

// `ask_owner_to_unlock_host` (his yes of 21 Dec 2026, "go ahead, build it"; plan/2026-12-21-your-host-and-your-data.md,
// Part 4, PR3): an agent asks him to unlock his computer. It is an ask, not an act: one fixed Face ID card whose
// `unlocksHost` option his phone answers only after its own Face ID-signed unlock (`LifeStore.unlockHost`). Asked through
// `requestOwnerFaceId` with its own card; never held inline (Ask Life's inline confirm unlocks nothing).

export type UnlockAskResult =
  | Exclude<FaceIdResult, { status: "verified" }>
  | { answeredAt: string; ref: string; status: "still_locked" | "unlocked" };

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
  /** Null: the lock screen couldn't be read. */
  readIsLocked?: () => Promise<boolean | null>;
}

/** Why no unlock can be asked now: not macOS, or paused. */
const unavailableWhyOf = ({
  isMacHost = hostPlatform.unlocksFromPhone,
}: UnlockHost): string =>
  isMacHost
    ? UNLOCK_PAUSED
    : "Unlock from iPhone is macOS only: this host can't be unlocked from the owner's phone.";

/**
 * Runs `ask_owner_to_unlock_host`: no new ask while unlock is paused; with `ref`, one asked before is still waited for.
 * His verified answer reads `unlocked` or `still_locked` from the lock screen now.
 */
export async function askOwnerToUnlockHost(
  args: { ref?: string; why?: string },
  caller: FaceIdCaller,
  opts: FaceIdWaitOptions & UnlockHost = {}
): Promise<UnlockAskResult> {
  if (args.ref === undefined) {
    return { status: "unavailable", why: unavailableWhyOf(opts) };
  }
  const outcome = await requestOwnerFaceId(args, caller, opts, UNLOCK_ASK);
  if (outcome.status !== "verified") {
    return outcome;
  }
  const isLocked = await (opts.readIsLocked ?? readIsLocked)();
  return {
    answeredAt: outcome.answeredAt,
    ref: outcome.ref,
    // Only a lock screen read unlocked is `unlocked`; unreadable is never taken for it.
    status: isLocked === false ? "unlocked" : "still_locked",
  };
}
