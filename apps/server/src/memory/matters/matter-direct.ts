import { z } from "zod";

import { clock } from "../../core/clock";
import { requestedWorkSince } from "../../core/settings";
import type { MatterNow } from "../../records/matter-event";
import type { EventFilter } from "../../records/registered-agent";
import { deletionsNow } from "../corrections/corrections";
import { isGone } from "../corrections/deletions";
import { OWNER } from "../identity/read-truth";
import { isReplyMatterKeyOf } from "../replies/reply-matter";
import type { OwnerInstruction } from "./instructions";
import {
  decidingOf,
  effectOf,
  instructionsNow,
  instructionsOn,
  isDirectOn,
  isLiveOf,
  predecessorsOf,
  readInstructions,
} from "./instructions";
import { readMergedInto, readOpenMatters } from "./matter-index-reads";
import { matterSubjectOf } from "./matter-subject";

// Direct-handling predicate (`direct` / `no-direct` instructions) and watch trigger expansion.
/** Whether his `direct` holds on a matter/event, read once per tick. */
export function readIsDirect(now = clock()) {
  const all = readInstructions();
  const replaced = new Set(all.flatMap(predecessorsOf));
  if (
    !all.some((i) => i.effect?.kind === "direct" && isLiveOf(i, replaced, now))
  ) {
    return () => false;
  }
  const lines = instructionsNow(now).filter(
    (i) => i.effect?.kind === "direct" || i.effect?.kind === "no-direct"
  );
  const matterNow = readMergedInto(deletionsNow());
  const open = new Map(readOpenMatters().map((m) => [m.id, m]));
  return (matter: string | null | undefined, payload = "{}") => {
    const m =
      typeof matter === "string" && matter !== ""
        ? open.get(matterNow(matter))
        : undefined;
    const of = m ? matterSubjectOf(m) : {};
    const e = payloadSubjectOf(payload);
    return isDirectOn(
      instructionsOn(lines, {
        ...of,
        channels: [...(of.channels ?? []), ...e.channels],
        matter:
          of.matter ??
          (typeof e.matter === "string" && e.matter !== ""
            ? matterNow(e.matter)
            : undefined),
        people: [...(of.people ?? []), ...e.people],
      })
    );
  };
}

/**
 * Since when the `direct` line `i` has held on its subject: its own time, or that of the `direct` line on the same
 * subject it amended while that one still held, so a rewording never drops work already asked. Pure.
 */
function directSinceOf(
  i: OwnerInstruction,
  byId: ReadonlyMap<string, OwnerInstruction>
): number {
  const at = Date.parse(i.at);
  return Math.min(
    at,
    ...predecessorsOf(i).flatMap((id) => {
      const was = byId.get(id);
      return was?.effect?.kind === "direct" &&
        was.effect.about === i.effect?.about &&
        Date.parse(was.at) < at &&
        (was.until === undefined || Date.parse(was.until) > at)
        ? [directSinceOf(was, byId)]
        : [];
    })
  );
}

/** Since when any `direct` line in force has held; none, no standing ask can hold. */
export function readFirstDirectAt(now = clock()): number | undefined {
  const direct = instructionsNow(now).filter(
    (i) => i.effect?.kind === "direct"
  );
  const byId = new Map(readInstructions().map((i) => [i.id, i]));
  return direct.length > 0
    ? Math.min(...direct.map((i) => directSinceOf(i, byId)))
    : undefined;
}

/** What `isStandingAskOf` reads of a matter's wake; `sender` and `chat` are stamped by code (`withWakingSenders`). */
export interface StandingAskWake {
  source?: {
    at: string;
    channel?: string;
    chat?: string;
    sender?: string;
    sourceRef?: string;
  };
  why: string;
}

/**
 * Whether wake `w` of `m` is his standing ask: his `direct` ("Start work on new messages immediately") holds, as his
 * instructions stand now, on who sent the waking message, its chat or this matter, and the message is no older than that
 * instruction or his requests-only period, nor deleted since. Observer news alone: a watch's person trigger says nothing of
 * what the message serves. The people and projects the model listed on the matter never grant it, but a refusal on any of
 * them still holds. A reply matter is Draft my replies' alone (`isAskedReplyOf`).
 */
export function isStandingAskOf(
  m: Pick<
    MatterNow,
    "id" | "matterKey" | "people" | "primary" | "projects" | "sources" | "watch"
  >,
  w: StandingAskWake,
  now = clock()
): boolean {
  const from = w.source;
  if (
    w.why !== "news" ||
    from?.sender === undefined ||
    from.sender === OWNER ||
    isReplyMatterKeyOf(m.matterKey) ||
    (from.sourceRef !== undefined && isGone(from.sourceRef, deletionsNow()))
  ) {
    return false;
  }
  const lines = instructionsNow(now);
  const channels = [from.chat, from.channel].flatMap((c) => c ?? []);
  const asked = instructionsOn(lines, {
    channels,
    matter: m.id,
    people: [from.sender],
  });
  const of = matterSubjectOf(m);
  const all = instructionsOn(lines, {
    ...of,
    channels: [...(of.channels ?? []), ...channels],
    people: [...(of.people ?? []), from.sender],
  });
  if (
    !(isDirectOn(asked) && isDirectOn(all)) ||
    effectOf(all, "offer", "private") === false
  ) {
    return false;
  }
  const byId = new Map(readInstructions().map((i) => [i.id, i]));
  const since = Math.min(
    ...decidingOf(asked, ["direct", "no-direct"]).map((i) =>
      directSinceOf(i, byId)
    )
  );
  const at = Date.parse(from.at);
  const requested = requestedWorkSince();
  return (
    at >= since && (requested === undefined || at >= Date.parse(requested))
  );
}

/** Trigger expansion for one watch's filters (#2254 incoming-only default). Pure. */
export const expandWatchTriggersOf = (
  triggers: readonly EventFilter[]
): EventFilter[] => triggers.map((f) => ({ from_me: false, ...f }));

/** Who and where an agent service event is about, from its payload's facts (`person`, `people`, `chat`, `source` or its `sender` and `chat`, `matter`). Pure. */
function payloadSubjectOf(payload: string) {
  let p: Record<string, unknown> = {};
  try {
    const parsed = z
      .record(z.string(), z.unknown())
      .safeParse(JSON.parse(payload));
    if (parsed.success) {
      p = parsed.data;
    }
  } catch {
    // Not JSON: about nothing.
  }
  const text = (v: unknown) => (typeof v === "string" ? [v] : []);
  const from: Record<string, unknown> =
    typeof p.source === "object" && p.source !== null ? { ...p.source } : {};
  return {
    channels: [...text(p.chat), ...text(p.source), ...text(from.chat)],
    matter: typeof p.matter === "string" ? p.matter : undefined,
    people: [
      ...text(p.person),
      ...text(from.sender),
      ...(Array.isArray(p.people) ? p.people.flatMap(text) : []),
    ],
  };
}

export { applyInstruction } from "./apply-instruction";
export { closeJunkedMatters } from "./close-junked-matters";
export { convertDailyTodoLimit } from "./convert-daily-todo-limit";
export type { ChatState, MatterBatchItem } from "./matter-candidates";
export { isOwedByHim } from "./matter-due";
export { readIsOwnerHolding, readOpenMatterHolders } from "./matter-folds";
export { readHiddenSteps, visibleMatterBookOf } from "./matter-hidden-sources";
export { readLatestMatterChanges, readMatterTitles } from "./matter-titles";
export {
  allowedMatterRefsOf,
  filterVisibleMatterStepsOf,
  isMatterBriefed,
  matterToldOf,
  resolveVisibleMatterSourcesOf,
  visibleRawSourcesSyncOf,
} from "./matter-briefing-input";
export type { MatterEventRefusal } from "./matter-writer";
export { appendMatterEvent, appendMatterEvents } from "./matter-writer";
export type { MoveEnded } from "./move-ended";
export {
  itemsToReopenOf,
  moveEndToUndoOf,
  shownMoveEndsOf,
} from "./move-ended";
export { applyRuleToOpenMatters, retryPausedRules } from "./rule-matches";
