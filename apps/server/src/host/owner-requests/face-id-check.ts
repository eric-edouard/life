import { clock, MIN } from "../../core/clock";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { notDone } from "../../core/refused";
import { recordDeliveredIfPending } from "../../memory/needs-owner/answer-owner-request";
import type { SubmittedRequestForOwner } from "../../memory/owner-requests/submitted-request-events";
import { isPlainNoOf } from "../../memory/owner-requests/submitted-request-state";
import { readSubmittedRequestById } from "../../memory/owner-requests/submitted-requests";
import { hasPairedPhone } from "../connector/oauth-store";

// Generic Face ID confirmation tool (`request_owner_face_id`): asks one fixed card with the internal `verifiesOwner`
// mark (`submitOwnerRequest` / `submitAgentRequest`) and waits in a bounded, lock-free read loop by card id.

/** Short deadline for a Face ID confirmation card: a stopped turn leaves the card to expire here. */
export const FACE_ID_DEADLINE_MS = 10 * MIN;
/** Bounded wait per tool call so no client tool timeout cuts it; caller resumes with `ref`. */
export const FACE_ID_WAIT_MS = 50_000;
/** Poll interval for reading card status across processes (host writes answers, agent service reads). */
export const FACE_ID_POLL_MS = 500;
/** How long a check shown inline in his phone's Ask Life stays off his thread and unpushed: past it, he left, so it pushes. */
export const FACE_ID_INLINE_GRACE_MS = 20_000;

export const NO_PAIRED_PHONE_WHY =
  "No paired phone is connected to Life to confirm it's him.";

export type FaceIdResult =
  | { answeredAt: string; ref: string; status: "verified" }
  | { answeredAt: string; note?: string; ref: string; status: "declined" }
  | {
      answeredAt: string;
      note?: string;
      ref: string;
      status: "answered_without_face_id";
    }
  | { ref: string; status: "withdrawn"; why?: string }
  | { deadline: string; ref: string; status: "expired" }
  | { deadline: string; deepLink?: string; ref: string; status: "pending" }
  | { ref?: string; status: "unavailable"; why: string };

export interface FaceIdWaitOptions {
  hasPhone?: () => boolean;
  now?: () => Date;
  /** Optional hook run on each poll while the card is still open (e.g. settling an unlock card once unlocked). */
  onPoll?: (id: string, now: Date) => Promise<void>;
  pollMs?: number;
  sleep?: (ms: number) => Promise<void>;
  waitMs?: number;
}

export interface FaceIdCaller {
  agent?: string;
  askedVia: { via: "connector" | "session"; why: string };
  can: { word: "agent" | "his" };
  ownsFaceIdRequest: (
    d: Pick<SubmittedRequestForOwner, "agent" | "asker">
  ) => boolean;
  /** `heldUntil`: shown inline in his phone's Ask Life, the card is held unseen until then (`FACE_ID_INLINE_GRACE_MS`); only a card that `isInline` may be. */
  submitFaceIdRequest: (
    ask: Record<string, unknown>,
    kind: { isInline: boolean }
  ) => Promise<{ deepLink?: string; heldUntil?: string; id: string }>;
}

/** Human-readable origin line for the card's context (never internal role/server jargon). */
const doorLineOf = (
  caller: Pick<FaceIdCaller, "agent" | "askedVia" | "can">
) =>
  caller.askedVia.via === "session"
    ? caller.can.word === "his"
      ? "Asked from Ask Life."
      : "Asked by your agent."
    : caller.agent !== undefined && caller.agent !== ""
      ? "Asked by a connected agent."
      : "Asked from a connected app.";

/** One kind of Face ID card: the card it asks (pure) and whether a stored card is one of its kind. */
export interface VerifiedCard {
  askOf: (why: string, doorLine: string, now: Date) => Record<string, unknown>;
  /** Whether his phone's Ask Life may confirm it inline (held, with its `face_id` line): never a card whose answer must do more than Face ID. */
  isInline: boolean;
  isOf: (d: SubmittedRequestForOwner) => boolean;
  noun: string;
}

/** The one fixed Face ID confirmation card asked by `request_owner_face_id`. Pure. */
export function faceIdRequestOf(why: string, doorLine: string, now: Date) {
  return {
    ask: "Confirm in Life",
    context: `${why.trim()}\n\n${doorLine}`,
    deadline: new Date(now.getTime() + FACE_ID_DEADLINE_MS).toISOString(),
    onSilence: null,
    options: [
      { id: "confirm", label: "It's me", verifiesOwner: true as const },
      { icon: "no" as const, id: "decline", label: "Not me" },
    ],
    push: "now" as const,
    question: "Confirm it's you?",
    recommended: "confirm",
    title: "Confirm it's you",
  };
}

/** `request_owner_face_id`'s card: a `verifiesOwner` option that unlocks nothing. */
export const FACE_ID_CHECK: VerifiedCard = {
  askOf: faceIdRequestOf,
  isInline: true,
  isOf: (d) =>
    d.options.some((o) => o.verifiesOwner === true) &&
    !d.options.some((o) => o.unlocksHost === true),
  noun: "Face ID check",
};

/**
 * Current outcome of Face ID card `d` at `now`, or undefined while it is still open before its deadline
 * (including deferred via Later or reopened by Undo). Only a standing, wordless pick of the `verifiesOwner` option
 * is `verified`. Either paired owner app can attest it. The result identifies no device or authentication method.
 */
export function faceIdOutcomeOf(
  d: SubmittedRequestForOwner,
  now: Date
): Exclude<FaceIdResult, { status: "pending" | "unavailable" }> | undefined {
  if (d.state === "withdrawn") {
    const why = d.withdrawn?.why;
    return {
      ref: d.id,
      status: "withdrawn",
      ...(why !== undefined && why !== "" ? { why } : {}),
    };
  }
  if (d.state === "answered" && d.answer !== undefined) {
    const verifyOpt = d.options.find((o) => o.verifiesOwner === true);
    const { note } = d.answer;
    if (
      verifyOpt !== undefined &&
      d.answer.options.length === 1 &&
      d.answer.options[0] === verifyOpt.id &&
      (note === undefined || note === "")
    ) {
      return { answeredAt: d.answer.at, ref: d.id, status: "verified" };
    }
    if (
      d.answer.options.some((optId) =>
        d.options.some((o) => o.id === optId && isPlainNoOf(o))
      )
    ) {
      return {
        answeredAt: d.answer.at,
        ...(note !== undefined && note !== "" ? { note } : {}),
        ref: d.id,
        status: "declined",
      };
    }
    return {
      answeredAt: d.answer.at,
      ...(note !== undefined && note !== "" ? { note } : {}),
      ref: d.id,
      status: "answered_without_face_id",
    };
  }
  if (d.state === "lapsed" || Date.parse(d.deadline) <= now.getTime()) {
    return { deadline: d.deadline, ref: d.id, status: "expired" };
  }
  return undefined;
}

/**
 * Bounded, lock-free read loop waiting for card `id` to settle, returning `pending` at `waitMs`. A card held while shown
 * inline (`heldUntil`) is delivered, and so pushed, once that passes still open; a failed delivery never ends the wait
 * (the gate delivers it on its next tick).
 */
export async function waitForFaceId(
  id: string,
  {
    now = clock,
    onPoll,
    pollMs = FACE_ID_POLL_MS,
    sleep = (ms: number) => Bun.sleep(ms),
    waitMs = FACE_ID_WAIT_MS,
  }: FaceIdWaitOptions = {},
  heldUntil?: string
): Promise<Exclude<FaceIdResult, { status: "unavailable" }>> {
  const endMs = now().getTime() + waitMs;
  let current = now();
  let d = readSubmittedRequestById(id, current);
  if (!d) {
    throw notDone(`no Face ID check ${id}.`);
  }
  let settled = faceIdOutcomeOf(d, current);
  let releaseAt = heldUntil === undefined ? undefined : Date.parse(heldUntil);
  while (settled === undefined && current.getTime() < endMs) {
    const remaining = endMs - current.getTime();
    const untilRelease =
      releaseAt === undefined ? remaining : releaseAt - current.getTime();
    await sleep(Math.max(0, Math.min(pollMs, remaining, untilRelease)));
    current = now();
    if (releaseAt !== undefined && current.getTime() >= releaseAt) {
      releaseAt = undefined;
      await recordDeliveredIfPending(
        id,
        { rules: ["face id"], verdict: "deliver" },
        current
      ).catch((e: unknown) =>
        log("agent-service.gate", {
          ...errorOf(e),
          ok: false,
          requestForOwner: id,
        })
      );
    }
    if (onPoll) {
      await onPoll(id, current).catch((e: unknown) =>
        log("run.error", { ...errorOf(e), id, step: "face-id.poll" })
      );
    }
    d = readSubmittedRequestById(id, current);
    if (!d) {
      throw notDone(`no Face ID check ${id}.`);
    }
    settled = faceIdOutcomeOf(d, current);
  }
  return (
    settled ?? {
      deadline: d.deadline,
      ref: d.id,
      status: "pending",
    }
  );
}

/**
 * Runs `request_owner_face_id` (or another `VerifiedCard`, `card`): with `ref`, reads and continues waiting on that
 * card; otherwise submits a new one (unless no paired phone is connected) and waits up to `waitMs`.
 */
export async function requestOwnerFaceId(
  { ref, why }: { ref?: string; why?: string },
  caller: FaceIdCaller,
  opts: FaceIdWaitOptions = {},
  card: VerifiedCard = FACE_ID_CHECK
): Promise<FaceIdResult> {
  const now = opts.now ?? clock;
  const hasPhone = opts.hasPhone ?? hasPairedPhone;
  if (ref !== undefined) {
    const d = readSubmittedRequestById(ref, now());
    if (!d || !card.isOf(d)) {
      throw notDone(`${ref} is no ${card.noun}.`);
    }
    if (!caller.ownsFaceIdRequest(d)) {
      throw notDone(`${ref} was asked by another agent.`);
    }
    const settled = faceIdOutcomeOf(d, now());
    if (settled !== undefined) {
      return settled;
    }
    if (!hasPhone()) {
      return { ref: d.id, status: "unavailable", why: NO_PAIRED_PHONE_WHY };
    }
    return await waitForFaceId(d.id, opts);
  }
  const reason = why?.trim();
  if (reason === undefined || reason === "") {
    throw notDone(
      `give \`why\` (shown on the card) or \`ref\` (a pending ${card.noun}).`
    );
  }
  if (!hasPhone()) {
    return { status: "unavailable", why: NO_PAIRED_PHONE_WHY };
  }
  const { deepLink, heldUntil, id } = await caller.submitFaceIdRequest(
    card.askOf(reason, doorLineOf(caller), now()),
    { isInline: card.isInline }
  );
  const outcome = await waitForFaceId(id, opts, heldUntil);
  return outcome.status === "pending" && deepLink !== undefined
    ? { ...outcome, deepLink }
    : outcome;
}
