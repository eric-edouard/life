import { isUnlockOn } from "../../core/settings";
import { hostPlatform } from "../platform/host-platform";
import { readIsLocked } from "../platform/unlock-mac";
import { FACE_ID_DEADLINE_MS, requestOwnerFaceId } from "./face-id-check";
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
  /** His switch in Settings. */
  isOn?: () => boolean;
  /** Null: the lock screen couldn't be read. */
  readIsLocked?: () => Promise<boolean | null>;
}

/** Why no unlock can be asked now: not macOS, or he hasn't turned it on. */
const unavailableWhyOf = ({
  isMacHost = hostPlatform.unlocksFromPhone,
  isOn = isUnlockOn,
}: UnlockHost): string | undefined => {
  if (!isMacHost) {
    return "Unlock from phone is macOS only: this host can't be unlocked from the owner's phone.";
  }
  return isOn()
    ? undefined
    : "Unlock from phone is off. He turns it on in Life on his phone.";
};

/**
 * Runs `ask_owner_to_unlock_host`: no new ask unless it can be answered; with `ref`, one asked before is still waited
 * for. His verified answer reads `unlocked` or `still_locked` from the lock screen now.
 */
export async function askOwnerToUnlockHost(
  args: { ref?: string; why?: string },
  caller: FaceIdCaller,
  opts: FaceIdWaitOptions & UnlockHost = {}
): Promise<UnlockAskResult> {
  const why = args.ref === undefined ? unavailableWhyOf(opts) : undefined;
  if (why !== undefined) {
    return { status: "unavailable", why };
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
