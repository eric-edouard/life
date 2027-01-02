import { clock, DAY } from "../../core/clock";
import { readAppended } from "../../core/jsonl";
import { Correction } from "../../records/correction";
import { deletionsNow } from "../corrections/corrections";
import { readHomeArrival } from "../intake/arrival-home";
import { nextLookOfMatter } from "../matters/matter-attention";
import {
  baselineMarkOf,
  deliveredHoldsOf,
  readMatterDeliveries,
} from "../matters/matter-delivery";
import { readMergedInto, readOpenMatters } from "../matters/matter-index-reads";
import { requestSubjectOf } from "../people/voice-guesses";
import { CORRECTIONS } from "../store/memory-paths";
import { capHoldByDeadline, earliestFutureDeadlineMsOf } from "./later-time";

// His Later (`deferred`) and "Not yet" (`step-not-yet`) on cards and questions in `corrections.jsonl`: one cached fold,
// outside `matters.ts`. A matter's own card (`move:<id>/…`, `matter_<id>`) reads its Later from the matter log's
// `snooze` / `defer` control too (`readLaterUntil`), while `step-not-yet` holds only the check until its persisted
// return time without deferring or snoozing the matter.

interface CardLaterFold {
  deferred: Map<string, string>;
  deferredHome: Map<string, string>;
  latest: Map<string, Extract<Correction, { kind: "deferred" }>>;
  stepNotYet: Map<string, string>;
}

const MOVE = "move:";
const MOVE_STEP = /^(move:[^/]*)\/.*$/;
const MOVE_PARTS = /^move:([^/]+)\/(.+)$/;

/** Raw fold of his `deferred` and `step-not-yet` corrections, cached by `readAppended`. */
const readRawCardLaters = (): CardLaterFold =>
  readAppended<Correction, CardLaterFold>(
    CORRECTIONS,
    Correction,
    () => ({
      deferred: new Map(),
      deferredHome: new Map(),
      latest: new Map(),
      stepNotYet: new Map(),
    }),
    (fold, c) => {
      if (c.kind === "step-not-yet") {
        fold.stepNotYet.set(c.ref, c.until);
        return;
      }
      if (c.kind !== "deferred") {
        return;
      }
      // A voice card's by its group, so an Undo on it after a new guess lifts the Later put on the old one.
      const key = requestSubjectOf(c.ref.replace(MOVE_STEP, "$1"));
      fold.deferred.set(key, c.until);
      fold.latest.set(key, c);
      if (c.home) {
        fold.deferredHome.set(key, c.at);
      } else {
        fold.deferredHome.delete(key);
      }
    }
  );

/** A submitted request's last Later change, including undo and expiry without a new ledger line. */
export const readDraftLaterChanges = (
  now: Date
): ((id: string) => string | undefined) => {
  const { latest, deferredHome } = readRawCardLaters();
  const arrival = deferredHome.size > 0 ? readHomeArrival() : undefined;
  return (id): string | undefined => {
    const change = latest.get(id);
    if (!change) {
      return undefined;
    }
    const { at, until } = change;
    if (Date.parse(until) <= Date.parse(at)) {
      return at;
    }
    const end =
      arrival !== undefined &&
      change.home === true &&
      Date.parse(arrival) > Date.parse(at) &&
      Date.parse(arrival) < Date.parse(until)
        ? arrival
        : until;
    return Date.parse(end) <= now.getTime() ? end : at;
  };
};

/** The key his Later holds on: a your move check's matter (`move:<matter>`, followed through merges), a voice card's group, else the check. */
export const laterKeyOf = (ref: string, matterNow = readMergedInto()) => {
  const key = ref.replace(MOVE_STEP, "$1");
  return key.startsWith(MOVE)
    ? `${MOVE}${matterNow(key.slice(MOVE.length))}`
    : // A voice card's group: Life guessing again whose voice it is never brings back one he put off.
      requestSubjectOf(key);
};

/** The key his "Not yet" holds on: exact step (`move:<matter>/<step>`, following matter merges) or ending matter (`matter_<id>`). */
export const stepNotYetKeyOf = (ref: string, matterNow = readMergedInto()) => {
  const parts = MOVE_PARTS.exec(ref);
  const matter = parts?.[1];
  const step = parts?.[2];
  if (
    typeof matter === "string" &&
    matter !== "" &&
    typeof step === "string" &&
    step !== ""
  ) {
    return `${MOVE}${matterNow(matter)}/${step}`;
  }
  return ref.startsWith("matter_") ? matterNow(ref) : ref;
};

/** His card Laters and "Not yet" holds keyed to where merged matters went: until when (`deferred`, `stepNotYet`), and since when a Later waits for home (`deferredHome`). */
export function readCardLaters(matterNow = readMergedInto()) {
  const raw = readRawCardLaters();
  const foldBy = <V>(
    m: ReadonlyMap<string, V>,
    keyOf: (k: string) => string,
    isNewer: (a: V, b: V) => boolean
  ) => {
    const out = new Map<string, V>();
    for (const [k, v] of m) {
      const key = keyOf(k);
      const had = out.get(key);
      if (had === undefined || isNewer(v, had)) {
        out.set(key, v);
      }
    }
    return out;
  };
  return {
    deferred: foldBy(
      raw.deferred,
      (k) => laterKeyOf(k, matterNow),
      (a, b) => a > b
    ),
    deferredHome: foldBy(
      raw.deferredHome,
      (k) => laterKeyOf(k, matterNow),
      (a, b) => a > b
    ),
    stepNotYet: foldBy(
      raw.stepNotYet,
      (k) => stepNotYetKeyOf(k, matterNow),
      (a, b) => a > b
    ),
  };
}

/** The matter id a matter check ref (`move:<id>/…` or `matter_<id>`) names, followed through merges; else undefined. */
const matterIdOfRef = (key: string, matterNow: (id: string) => string) => {
  if (key.startsWith(MOVE)) {
    return key.slice(MOVE.length);
  }
  return key.startsWith("matter_") ? matterNow(key) : undefined;
};

/**
 * The matter his Later on check `ref` holds now: the one its `deferred` line named, followed to where it was folded;
 * for a line from before it named one, a your move check's own (`laterKeyOf`) or a matter's own id, also followed.
 */
export const laterMatterOf = (ref: string, matterNow = readMergedInto()) => {
  const named = readRawCardLaters().latest.get(
    requestSubjectOf(ref.replace(MOVE_STEP, "$1"))
  )?.matter;
  return typeof named === "string" && named !== ""
    ? matterNow(named)
    : matterIdOfRef(laterKeyOf(ref, matterNow), matterNow);
};

/** Until when his Later or "Not yet" holds check `ref` at `now` (its latest `step-not-yet`, `deferred`, or its matter's log hold, capped by its current future deadline), or undefined once it passed. */
export const laterUntilOf = (
  ref: string,
  now = clock(),
  deadline?: string | null
) => readLaterUntil(now)(ref, deadline);

/** Current future deadline instant for `ref` from any caller-supplied `deadline` plus the live open matter's deadline and step `due` dates. */
function currentDeadlineMsOf(
  ref: string,
  matter: ReturnType<typeof readOpenMatters>[number] | undefined,
  explicitDeadline: string | null | undefined,
  nowMs: number
): number | undefined {
  const candidates: (string | null | undefined)[] = [explicitDeadline];
  if (matter !== undefined) {
    candidates.push(matter.deadline);
    const moveMatch = MOVE_PARTS.exec(ref);
    if (moveMatch?.[2] !== undefined) {
      const stepRef = moveMatch[2];
      const step = matter.steps.find(
        (s) => s.id === stepRef || s.refs.some((r) => r.ref === stepRef)
      );
      if (step !== undefined && step.ending === undefined) {
        candidates.push(step.due);
      }
    } else if (ref.startsWith("matter_")) {
      for (const step of matter.steps) {
        if (step.ending === undefined) {
          candidates.push(step.due);
        }
      }
    }
  }
  return earliestFutureDeadlineMsOf(candidates, nowMs);
}

function matterHoldUntil(
  m: ReturnType<typeof readOpenMatters>[number],
  marks: ReturnType<typeof readMatterDeliveries>,
  now: Date
): string | undefined {
  const mark = marks === undefined ? baselineMarkOf(m, now) : marks[m.id];
  const holds = deliveredHoldsOf(m, mark);
  if (
    typeof holds.snoozedUntil === "string" &&
    holds.snoozedUntil !== "" &&
    Date.parse(holds.snoozedUntil) > now.getTime()
  ) {
    return holds.snoozedUntil;
  }
  if (typeof holds.deferredAt === "string" && holds.deferredAt !== "") {
    const deferUntil =
      nextLookOfMatter(m) ??
      new Date(Date.parse(holds.deferredAt) + 14 * DAY).toISOString();
    if (Date.parse(deferUntil) > now.getTime()) {
      return deferUntil;
    }
  }
  return undefined;
}

/**
 * His Later and "Not yet" holds as they stand at `now`, read once: until when they hold a check (`laterUntilOf`), for a
 * reader that asks of many checks (his thread asks hundreds). Reads `step-not-yet` corrections, card `deferred`
 * corrections, and open matters' log holds (`snoozedUntil` / `deferredAt`, as their delivery marks spend them:
 * `deliveredHoldsOf`).
 */
export function readLaterUntil(now = clock()) {
  const matterNow = readMergedInto();
  const cards = readCardLaters(matterNow);
  const arrived = readHomeArrival() ?? "";
  const openMatters = new Map(
    readOpenMatters(deletionsNow()).map((m) => [m.id, m])
  );
  const marks = readMatterDeliveries();
  const nowMs = now.getTime();
  return (ref: string, deadline?: string | null) => {
    const key = laterKeyOf(ref, matterNow);
    const matterId = matterIdOfRef(key, matterNow);
    const m =
      typeof matterId === "string" && matterId !== ""
        ? openMatters.get(matterId)
        : undefined;
    const deadlineMs = currentDeadlineMsOf(ref, m, deadline, nowMs);
    const notYetKey = stepNotYetKeyOf(ref, matterNow);
    const notYetUntil = cards.stepNotYet.get(notYetKey);
    if (notYetUntil !== undefined && Date.parse(notYetUntil) > nowMs) {
      return capHoldByDeadline(notYetUntil, deadlineMs, nowMs);
    }
    // An ending card's "Not yet" (`matter_<id>`) also holds its reopened `move:<id>/*` step until its return time (capped by that step's own current deadline).
    const matterNotYetUntil =
      typeof matterId === "string" && matterId !== "" && ref.startsWith(MOVE)
        ? cards.stepNotYet.get(matterId)
        : undefined;
    if (
      matterNotYetUntil !== undefined &&
      Date.parse(matterNotYetUntil) > nowMs
    ) {
      return capHoldByDeadline(matterNotYetUntil, deadlineMs, nowMs);
    }
    const until = cards.deferred.get(key);
    if (
      typeof until === "string" &&
      until !== "" &&
      Date.parse(until) > nowMs
    ) {
      const home = cards.deferredHome.get(key);
      if (typeof home === "string" && home !== "" && arrived > home) {
        if (!m || m.snoozedUntil === until) {
          return undefined;
        }
      } else {
        return capHoldByDeadline(until, deadlineMs, nowMs);
      }
    }
    return m
      ? capHoldByDeadline(matterHoldUntil(m, marks, now), deadlineMs, nowMs)
      : undefined;
  };
}

export { effectiveAskAgainAtOf } from "./later-time";
export { sinceOf } from "./submitted-request-state";
export { ownerRequestsText } from "./owner-request-text";
export {
  isStaleVersion,
  OwnerAnswerFields,
  OwnerAnswerInput,
  STALE_WORDS,
} from "./owner-request-version";
