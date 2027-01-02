import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  currentAssignmentOf,
  filtersOf,
  focusCursorOf,
  isFull,
  openAssignmentsOf,
  openTurn,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import type { HandedKind } from "../../agent-service-reads/agent-service-turn-reads";
import { reportingWorkOf } from "../../agent-service-reads/handed-work-reads";
import { matterMeaningSinceCursorOf } from "../../agent-service-reads/meaning-wait-reads";
import { eventChannelsOf } from "../../agent-service-reads/owner-day";
import { waitScheduleCursorOf } from "../../agent-service-reads/reminder-schedule";
import {
  currentSubjectOf,
  hasCurrentWait,
  subjectBoundaryOf,
  subjectCursorOf,
} from "../../agent-service-reads/requested-work";
import { clock } from "../../core/clock";
import { newId } from "../../core/hash";
import { AGENT_SERVICE_ID } from "../../core/life-names";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { requestedWorkSince } from "../../core/settings";
import { unknownInFilterOf } from "../../events/event-match";
import {
  isWaitable,
  MESSAGE_RECEIVED,
  waitChannelsOf,
} from "../../events/events";
import { filterRefusalOf } from "../../events/wait-filters";
import { ask as recordAsk } from "../../host/acts/asks";
import { isOpenableRef } from "../../memory/lookups/find-refs";
import type { MatterEventRefusal } from "../../memory/matters/matter-direct";
import {
  appendMatterEvent,
  appendMatterEvents,
} from "../../memory/matters/matter-direct";
import { matterWatchOf } from "../../memory/matters/matter-document";
import {
  isEligibleForMatterReview,
  stepOfRef,
} from "../../memory/matters/matter-events";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { readPeople } from "../../memory/people/read-people";
import { parseCursor } from "../../memory/reads/changes";
import { isDerivedRefOf } from "../../memory/refs/refs";
import { encode } from "../../memory/store/page-cursor";
import { enabledSources } from "../../memory/units/sources";
import type { MatterWatch } from "../../records/matter-event";
import { sourcesOfMatter } from "../../records/matter-event";
import type { OpenedBy, WaitFilter } from "../../records/registered-agent";
import { MatterId } from "../../wire/matter-id";
import type { ScheduleAction } from "../contracts/wake-rule";
import { waitOf, withStandingOf } from "../contracts/wake-rule";
import { withdrawOpenRequests } from "../owner-requests/owner-request-asks";
import { runtimeFor } from "../runtimes/runtime-for";
import { revokeAgentTurnCredentials } from "../runtimes/session-tool-credentials";
import type { AgentService } from "../store/agent-service-writes";
import {
  clearAssignmentWait,
  closeOpenAssignment,
  forgetShownSteps,
  markTurnHeard,
  openAssignmentMatterIds,
  recordToldWork,
  runAgentServiceTransaction,
  saveCursor,
  saveMeaningSince,
  writeWait,
} from "../store/agent-service-writes";
import {
  addAssignment,
  insertAgent,
  repointAssignmentToMatter,
} from "../store/agent-session-writes";
import { awaitResults } from "../store/handed-results";
import { readAssignmentWaitSchedule } from "./packet-records";

// An assignment's lifecycle, written by the agent service and by an agent's registered agent tools (`agent-tool-mcp.ts`, which checks it is
// active): how an agent is registered, an assignment opened, re-pointed, waited, noted and closed. Each writes its row
// at once; an agent service turn running notes that it was heard from (`heard_at`) and how it will end.

const MAX_BODY_REFS = 6;

const writeStoredMatterBody = (
  s: AssignmentRow,
  text: string,
  opts: { expectedRevision?: number; opId?: string }
): { error: string } | { ok: true } | { skipped: true } => {
  if (typeof s.matter_id !== "string" || s.matter_id.length === 0) {
    return { skipped: true };
  }
  const existing = readMatterById(readMergedInto()(s.matter_id));
  if (!existing) {
    return { skipped: true };
  }
  const expected =
    opts.expectedRevision === undefined
      ? undefined
      : new Map([[existing.id, opts.expectedRevision]]);
  const res = appendMatterEvent(
    {
      at: clock().toISOString(),
      body: text,
      by: "code",
      kind: "revised",
      matterId: existing.id,
      ...(opts.opId !== undefined && opts.opId.length > 0
        ? { opId: opts.opId }
        : {}),
      refs: sourcesOfMatter(existing).slice(0, MAX_BODY_REFS),
    },
    { expectedRevisions: expected }
  );
  if ("refused" in res) {
    if (res.refused === "not_accepted" && existing.body === text) {
      return { ok: true };
    }
    return { error: `matter write refused: ${res.refused}` };
  }
  return { ok: true };
};

/**
 * Ends `steps` (ids or refs) of assignment `s`'s matter as done by its agent's work, citing `proof` (raw refs showing it):
 * one `step_ended` each through the matter log's writer, which refuses an ending against his reopen. A step already
 * ended is left as it is. A matter with no step of its own closes instead (one `closed`), its shown goal step ended. What ended, and whether the matter closed with its last step; or why nothing was written.
 */
/** What each matter log refusal of a step's ending means to the agent. */
const REFUSED: Partial<Record<MatterEventRefusal, string>> = {
  busy: "the matter log is busy, try again",
  not_accepted:
    "the matter kept it open: a step he reopened stays his until a raw record newer than his reopen shows it done",
};

export function endStepsOfWork(
  s: Pick<AssignmentRow, "matter_id">,
  steps: readonly string[],
  proof: readonly string[]
):
  | { error: string }
  | { ended: string[]; isMatterClosed: boolean; refused?: string[] } {
  const id = MatterId.safeParse(s.matter_id);
  const m = id.success ? readMatterById(readMergedInto()(id.data)) : undefined;
  if (!m) {
    return { error: "Not done: this assignment works no matter." };
  }
  // With no step of its own, a matter shows its goal as one step per raw source (`resolveSteps`): ending one ends the goal.
  const goalRefs = new Set(
    m.steps.length === 0
      ? sourcesOfMatter(m)
          .map((r) => r.ref)
          .filter((r) => !r.startsWith("obs_"))
      : []
  );
  const found = steps.map((ref) => ({ ref, step: stepOfRef(m, ref) }));
  const missing = found
    .filter((f) => !(f.step || goalRefs.has(f.ref)))
    .map((f) => f.ref);
  if (missing.length > 0) {
    return {
      error: `Not done: ${m.id} has no step ${missing.join(", ")} (\`read_matter\` lists its steps).`,
    };
  }
  // A proof is a raw record that opens: never Life's own reading, nor a made-up string (any parses as a conversation).
  const unproven = proof.filter((r) => isDerivedRefOf(r) || !isOpenableRef(r));
  if (unproven.length > 0) {
    return {
      error: `Not done: ${unproven.join(", ")} is no raw record (cite the message, mail, payment or to-do item that shows the step done, as \`read_*\` gave its ref).`,
    };
  }
  const at = clock().toISOString();
  if (goalRefs.size > 0) {
    if (!isEligibleForMatterReview(m)) {
      return { ended: [], isMatterClosed: true };
    }
    const rejected = proof.filter((r) => m.rejectedClosures?.includes(r));
    if (rejected.length > 0) {
      return {
        error: `Not done: he reopened this matter against ${rejected.join(", ")}; cite a newer record.`,
      };
    }
    return closeGoalOnlyMatter(m.id, steps, at, proof);
  }
  const open = [
    ...new Set(
      found.flatMap((f) => (f.step?.ending ? [] : [f.step?.id ?? ""]))
    ),
  ];
  const res = appendMatterEvents(
    open.map((step) => ({
      at,
      by: "code" as const,
      ending: "done" as const,
      kind: "step_ended" as const,
      matterId: m.id,
      refs: proof.map((ref) => ({ at, ref })),
      step,
    }))
  );
  const refused = [
    ...new Set(res.refused.map((r) => REFUSED[r.reason] ?? r.reason)),
  ];
  if (res.events.length === 0 && refused.length > 0) {
    return { error: `Not done: ${refused.join("; ")}.` };
  }
  const now = res.matters.get(m.id);
  return {
    ended: res.events.flatMap((e) => (e.kind === "step_ended" ? [e.step] : [])),
    isMatterClosed: !!now && !isEligibleForMatterReview(now),
    ...(refused.length > 0 && { refused }),
  };
}

/** Closes step-less matter `id` as done on `proof`, under the same guards as any close of Life's (`isAcceptedOf`). */
function closeGoalOnlyMatter(
  id: string,
  steps: readonly string[],
  at: string,
  proof: readonly string[]
) {
  const res = appendMatterEvents([
    {
      at,
      by: "code",
      ending: "done",
      kind: "closed",
      matterId: id,
      refs: proof.map((ref) => ({ at, ref })),
    },
  ]);
  const refused = res.refused[0]?.reason;
  if (refused === "not_accepted") {
    return {
      error:
        "Not done: the matter kept it open: its close needs a raw record besides the line that raised it, newer than any reopen of his.",
    };
  }
  if (refused) {
    return { error: `Not done: ${REFUSED[refused] ?? refused}.` };
  }
  const now = res.matters.get(id);
  return {
    ended: [...steps],
    isMatterClosed: !!now && !isEligibleForMatterReview(now),
  };
}

/** The wait a new assignment opens with (`openAssignment`): due at once, never its agent's own. */
export const FIRST_TURN_WAIT = "first turn";

/**
 * Writes assignment `assignment`'s subject, replacing the old one (his re-point): binds `matter` in
 * `assignment.matter_id`. Nothing of the old subject counts as shown on the new (`forgetShownSteps`).
 */
export function writeSubject(
  { db }: AgentService,
  _agent: string,
  assignment: string,
  matter: string
) {
  repointAssignmentToMatter(db, assignment, matter);
  forgetShownSteps(db, assignment);
}

/** Opens an assignment for agent `agent` on `matter`, or on a standing `intention` (its `ins_…` id, anchored), else its own. Its id. */
export function openAssignment(
  { db }: AgentService,
  agent: string,
  a: { intention?: string; matter?: string; openedBy: OpenedBy; said?: string }
) {
  const id = newId("asg");
  const now = clock().toISOString();
  const { matter = null, openedBy, said = null } = a;
  db.transaction(() => {
    addAssignment(db, {
      agentId: agent,
      id,
      intention: a.intention,
      matter,
      openedAt: now,
      openedBy,
      said,
      waitReason: FIRST_TURN_WAIT,
    });
  })();
  return id;
}

/** Keep each matter's notes, cards, turns and instructions on their original
 * assignment. The old work can still receive his explicit answer. */
export const focusMatter = (
  service: AgentService,
  agent: string,
  matter: string
): void => {
  const { db } = service;
  const previous = currentAssignmentOf(db, agent, true);
  if (
    previous &&
    previous.closed_at === null &&
    previous.matter_id !== matter
  ) {
    saveCursor(
      db,
      subjectCursorOf(previous.id),
      JSON.stringify(subjectBoundaryOf(db, newId("subject")))
    );
  }
  const target = openAssignmentsOf(db, agent).find(
    (s) => s.matter_id === matter
  );
  const id =
    target?.id ?? openAssignment(service, agent, { matter, openedBy: "owner" });
  saveCursor(db, focusCursorOf(agent), id);
};

/**
 * Registers an agent on his words (`insertAgent`), with its own assignment (on `matter` instead when given): active, its
 * first turn due now, in its standing `role` when it has one (one active or stopped of each: the store refuses a
 * second). Refused while the agent service keeps its most agents.
 */
export function register(
  agentService: AgentService,
  a: Parameters<typeof insertAgent>[1] & { matter?: string }
) {
  const { db } = agentService;
  if (isFull(db)) {
    throw new Error(
      "Not done: the agent service keeps 200 agents active at most."
    );
  }
  return db.transaction(() => {
    const { id } = insertAgent(db, a);
    openAssignment(agentService, id, { matter: a.matter, openedBy: "owner" });
    return id;
  })();
}

/**
 * Writes matter assignment `s`'s matter `watch` event in `matter-log.jsonl`: its wait's message/payment triggers, or
 * `null` (no watch) for a wait without any, a finish, a close or a re-point off it (`applyAgentChanges`). The log refuses a
 * clear on a matter with no watch.
 * Not cleared: a first turn that never began (it set no wait) and his Start on another agent (the new assignment's
 * first `set_assignment_wake_conditions` replaces it).
 */
export function writeMatterWatch(
  s: { matter_id: string | null },
  watch: MatterWatch | null,
  at: Date,
  opts?: { expectedRevision?: number; waitId?: string }
): { error: string } | { ok: true } {
  // A lone step's assignment (`obs_…`) works no log matter: it has no watch.
  const matter = MatterId.safeParse(s.matter_id);
  if (!matter.success) {
    return { ok: true };
  }
  const canonical = readMergedInto()(matter.data);
  const res = appendMatterEvent(
    {
      at: at.toISOString(),
      by: "code",
      kind: "watch",
      matterId: canonical,
      ...(opts?.waitId !== undefined && opts.waitId.length > 0
        ? { waitId: opts.waitId }
        : {}),
      watch,
    },
    opts?.expectedRevision === undefined
      ? {}
      : { expectedRevisions: new Map([[canonical, opts.expectedRevision]]) }
  );
  if ("refused" in res) {
    if (res.refused === "not_accepted") {
      const current = readMatterById(canonical);
      const waitKey = opts?.waitId ?? watch?.stepId ?? "default";
      const existingWatch =
        current?.waits?.[waitKey] ??
        (waitKey === "default" ? current?.watch : undefined);
      const isAlreadySame =
        watch === null
          ? existingWatch === undefined
          : existingWatch !== undefined &&
            Bun.deepEquals(
              Object.fromEntries(
                Object.entries(existingWatch).filter(([k]) => k !== "since")
              ),
              watch
            );
      if (isAlreadySame) {
        return { ok: true };
      }
    }
    return { error: `matter write refused: ${res.refused}` };
  }
  return { ok: true };
}

/** A reply can arrive before the first listening poll. Record missing source ends
 * before committing the wait, preserving unread rows for all other assignments. */
const prepareMessageWait = ({ db, sources }: AgentService): void => {
  if (requestedWorkSince() === undefined) {
    return;
  }
  const positions = parseCursor(readCursor(db, MESSAGE_RECEIVED) ?? undefined);
  const apps = sources ?? enabledSources().filter(isWaitable);
  const missing = apps.flatMap((source) => {
    if (!source.incoming || positions[source.name] !== undefined) {
      return [];
    }
    try {
      // An unavailable source has no trustworthy end. The poll can resume from
      // its first row because it bounds content reads by the requested wait.
      return [
        [source.name, source.missing?.() ? 0 : source.incoming().end] as const,
      ];
    } catch (error) {
      log("source.read", {
        ...errorOf(error),
        ok: false,
        source: source.name,
        what: "events",
      });
      return [[source.name, 0] as const];
    }
  });
  if (missing.length > 0) {
    saveCursor(
      db,
      MESSAGE_RECEIVED,
      encode({ ...positions, ...Object.fromEntries(missing) })
    );
  }
};

/** Why a wait on `filters` can't be heard (a channel unknown, off or unreadable, a key it can't answer, a person Life doesn't know), or nothing once it can, from now on. */
export const prepareWait = async (
  agentService: AgentService,
  filters: readonly WaitFilter[]
): Promise<string | undefined> => {
  const channels = agentService.channels ?? eventChannelsOf(agentService.db);
  const lists = waitChannelsOf(agentService.sources, channels);
  const refusal = filters
    .map((f) => filterRefusalOf(f, lists, channels))
    .find(Boolean);
  if (refusal || filters.length === 0) {
    return refusal ?? undefined;
  }
  const people = await readPeople();
  const unknown = filters
    .map((f) => unknownInFilterOf(f, people))
    .find(Boolean);
  if (unknown) {
    return unknown;
  }
  prepareMessageWait(agentService);
  return undefined;
};

const priorWaitFiltersOf = (
  db: AgentService["db"],
  cur: AssignmentRow,
  storedMatter: ReturnType<typeof readMatterById>,
  waitKey: string
): ReturnType<typeof filtersOf> => {
  const sqlFilters = hasCurrentWait(db, cur) ? filtersOf(cur) : [];
  if (storedMatter === null || storedMatter === undefined) {
    return sqlFilters;
  }
  const existingWatch =
    storedMatter.waits?.[waitKey] ??
    (waitKey === "default" ? storedMatter.watch : undefined);
  const standingTriggers = existingWatch?.standingTriggers ?? [];
  const standing: ReturnType<typeof filtersOf> = [];
  for (const filter of standingTriggers) {
    standing.push({ ...filter, standing: true });
  }
  return standing.length > 0 ? [...standing, ...sqlFilters] : sqlFilters;
};

const applyScheduleAction = (
  db: AgentService["db"],
  assignmentId: string,
  action: ScheduleAction
): void => {
  if (action === "clear") {
    saveCursor(db, waitScheduleCursorOf(assignmentId), null);
  } else if (typeof action === "object") {
    saveCursor(
      db,
      waitScheduleCursorOf(assignmentId),
      JSON.stringify(action.set)
    );
  }
};

const commitCanonicalMatterWatch = (params: {
  afterCommit?: (cur: AssignmentRow) => void;
  agentService: AgentService;
  asked: Extract<ReturnType<typeof waitOf>, { wait: unknown }>;
  at: Date;
  cur: AssignmentRow;
  merged: {
    wait: NonNullable<
      Extract<ReturnType<typeof withStandingOf>, { wait: unknown }>["wait"]
    >;
  };
  storedMatter: NonNullable<ReturnType<typeof readMatterById>>;
}):
  | { error: string }
  | {
      arrived?: string[];
      wait: NonNullable<
        Extract<ReturnType<typeof withStandingOf>, { wait: unknown }>["wait"]
      >;
    } => {
  const { afterCommit, agentService, asked, at, cur, merged, storedMatter } =
    params;
  const waitKey = asked.wait.waitId ?? asked.wait.stepId ?? "default";
  const existingWatch =
    storedMatter.waits?.[waitKey] ??
    (waitKey === "default" ? storedMatter.watch : undefined);
  const schedule =
    waitKey !== "default" || asked.scheduleAction === "clear"
      ? undefined
      : asked.scheduleAction === "keep"
        ? existingWatch?.schedule
        : asked.scheduleAction.set.schedule;
  const scheduleZone =
    schedule === undefined
      ? undefined
      : typeof asked.scheduleAction === "object"
        ? asked.scheduleAction.set.zone
        : existingWatch?.scheduleZone;
  let watch: MatterWatch | null;
  if (asked.wait.cancel) {
    watch = null;
  } else {
    const built = matterWatchOf({
      afterRef: asked.wait.afterRef,
      effectiveAt: asked.wait.effectiveAt,
      events: merged.wait.events,
      fallbackReason: asked.wait.fallbackReason,
      reason: merged.wait.reason,
      schedule,
      scheduleZone,
      stepId: asked.wait.stepId,
      until: merged.wait.until,
    });
    if (built === undefined) {
      return {
        error:
          "invalid wait: cannot represent as canonical Matter watch (check stepId, filters, or until)",
      };
    }
    watch = built;
  }
  const written = writeMatterWatch(cur, watch, at, {
    expectedRevision: asked.wait.expectedRevision,
    waitId: asked.wait.waitId ?? asked.wait.stepId,
  });
  if ("error" in written) {
    return written;
  }
  const parsedMatter = MatterId.safeParse(cur.matter_id);
  const canonical = parsedMatter.success
    ? readMergedInto()(parsedMatter.data)
    : undefined;
  const arrived = runAgentServiceTransaction(agentService.db, () => {
    clearAssignmentWait(agentService.db, cur.id);
    // Canonical Matter assignments store recurrence on `MatterWatch.schedule` alone.
    saveCursor(agentService.db, waitScheduleCursorOf(cur.id), null);
    if (canonical !== undefined) {
      saveMeaningSince(
        agentService.db,
        matterMeaningSinceCursorOf(canonical, waitKey),
        watch?.triggers ?? [],
        new Date(watch?.effectiveAt ?? at)
      );
    }
    markTurnHeard(agentService.db, cur, "waited");
    afterCommit?.(cur);
    return awaitResults(agentService.db, cur.id, asked.wait.results ?? []);
  });
  return arrived.length > 0 ? { ...merged, arrived } : merged;
};

/**
 * `set_assignment_wake_conditions`: assignment `s`'s new wait, or why it is refused (the old wait then stands): a channel unknown, off or that
 * cannot be read, keys a filter's channels cannot answer, a person who is no one Life knows, or an account not his.
 * `results` names the assignments whose result it waits for; those already in come back as `arrived` and wake it at once.
 * On a canonical Matter assignment, writes to `matter-log.jsonl` first and clears the SQL wait so `matter-waits.ts` is the sole scheduler.
 */
export async function setAssignmentWakeConditions(
  agentService: AgentService,
  s: AssignmentRow,
  input: unknown,
  at = clock(),
  beforeCommit?: () => AssignmentRow,
  afterCommit?: (cur: AssignmentRow) => void
) {
  const isCurrent = hasCurrentWait(agentService.db, s);
  const r = waitOf(
    input,
    at.getTime(),
    readAssignmentWaitSchedule(agentService.db, s)
  );
  if (!("wait" in r)) {
    return r;
  }
  const scheduleAction =
    !isCurrent && r.scheduleAction === "keep" ? "clear" : r.scheduleAction;
  const resolved = { ...r, scheduleAction };
  const asked = resolved.wait;
  const stranger = asked.results?.find(
    (from) => reportingWorkOf(agentService.db, from, s.id).length === 0
  );
  if (stranger !== undefined) {
    return { error: `${stranger} has no work that reports to you` };
  }
  const refusal = await prepareWait(agentService, asked.events);
  if (refusal !== undefined) {
    return { error: refusal };
  }
  const cur = beforeCommit ? beforeCommit() : s;
  const parsedMatter = MatterId.safeParse(cur.matter_id);
  const storedMatter = parsedMatter.success
    ? readMatterById(readMergedInto()(parsedMatter.data))
    : undefined;
  const waitKey = asked.waitId ?? asked.stepId ?? "default";
  const merged = withStandingOf(
    priorWaitFiltersOf(agentService.db, cur, storedMatter, waitKey),
    asked
  );
  if (!("wait" in merged)) {
    return merged;
  }
  if (storedMatter !== null && storedMatter !== undefined) {
    return commitCanonicalMatterWatch({
      afterCommit,
      agentService,
      asked: resolved,
      at,
      cur,
      merged,
      storedMatter,
    });
  }
  const arrived = runAgentServiceTransaction(agentService.db, () => {
    const active = beforeCommit ? beforeCommit() : cur;
    writeWait(agentService.db, active.id, merged.wait, false);
    applyScheduleAction(agentService.db, active.id, resolved.scheduleAction);
    markTurnHeard(agentService.db, active, "waited");
    afterCommit?.(active);
    return awaitResults(agentService.db, active.id, asked.results ?? []);
  });
  writeMatterWatch(cur, matterWatchOf(merged.wait) ?? null, at, {
    waitId: asked.waitId ?? asked.stepId,
  });
  return arrived.length > 0 ? { ...merged, arrived } : merged;
}

/**
 * What follows an assignment `s` that ended:
 * - For a Matter (`s.matter_id`), ending a session releases compute only — the Matter owns its durable working
 *   document, waits, and open owner requests, so ending the session never wipes the Matter's watch or open cards.
 * - For a direct non-Matter task, withdraws its open cards cleanly on finish.
 */
export const clearEndedAssignmentWork = async (
  agentService: AgentService,
  s: Pick<AssignmentRow, "agent_id" | "id" | "matter_id">,
  why = "its agent finished"
): Promise<void> => {
  await withdrawOpenRequests(agentService.db, s, why, {
    isKeepingDeliveredMatter: Boolean(s.matter_id),
  });
};

/** Clears every active watch on matter `matterId` now: its worker works it no more. When `db` is given, keeps watches if another open assignment still works the same canonical Matter. */
export const clearWatchOf = (
  matterId: string,
  db?: AgentService["db"]
): void => {
  const matter = MatterId.safeParse(matterId);
  if (!matter.success) {
    return;
  }
  const merged = readMergedInto();
  const canonical = merged(matter.data);
  if (
    db !== undefined &&
    openAssignmentMatterIds(db).some((id) => merged(id) === canonical)
  ) {
    return;
  }
  const current = readMatterById(canonical);
  const waitIds = Object.keys(current?.waits ?? {}).filter(
    (k) => k !== "default"
  );
  const at = clock();
  writeMatterWatch({ matter_id: canonical }, null, at);
  for (const waitId of waitIds) {
    writeMatterWatch({ matter_id: canonical }, null, at, { waitId });
  }
};

/**
 * The one end of an assignment `s` with `outcome` (its agent ended when it has no other open): its row closed, its
 * events given back and its matter's lease released in one transaction (`closeOpenAssignment`), then what follows it
 * (`clearEndedAssignmentWork`). `inTx` runs first in it: what it owes on work handed to it. The turn it ran in ends by itself; the tick's close also stops it (`closeAssignment`).
 */
export const endAssignment = async (
  agentService: AgentService,
  s: Pick<AssignmentRow, "agent_id" | "id" | "matter_id">,
  outcome: string,
  inTx?: (db: AgentService["db"]) => void
): Promise<void> => {
  runAgentServiceTransaction(agentService.db, () => {
    inTx?.(agentService.db);
    closeOpenAssignment(agentService.db, s.id, { outcome });
    markTurnHeard(agentService.db, s, "finished");
  });
  await clearEndedAssignmentWork(
    agentService,
    s,
    outcome === "its matter is done" || outcome === "its matter is missing"
      ? outcome
      : "its agent finished"
  );
};

/** Stops the agent service's own run of agent `id`'s open turn (`turn`, read before whatever closes it), if it has one (`Runtime.stop`): every end, and his stop. A failure is logged. */
export async function stopOpenRun(
  agentService: AgentService,
  id: string,
  turn = openTurn(agentService.db, id)
) {
  revokeAgentTurnCredentials(agentService.db, id);
  if (!turn?.session) {
    return;
  }
  await runtimeFor(agentService, agentOf(agentService.db, id)?.runtime ?? "")
    ?.stop(turn.session)
    .catch((error: unknown) =>
      log("agent-service.runtime", {
        agent: id,
        ...errorOf(error),
        ok: false,
        what: "stop",
      })
    );
}

/**
 * Updates the durable working Markdown document for a Matter (`s.matter_id`) directly in `matter-log.jsonl`
 * (single source of truth shared by `read_matter` and fresh sessions, deletion-safe and revision-tracked).
 * Refuses stale `expectedRevision` writes without marking the turn heard; direct non-Matter tasks keep no notebook file.
 */
export function replaceMatterWorkNotes(
  agentService: AgentService,
  s: AssignmentRow,
  text: string,
  opts: { expectedRevision?: number; opId?: string } = {}
):
  | { error: string }
  | { ok: true; persisted: true }
  | { note: string; ok: true; persisted: false } {
  const written = writeStoredMatterBody(s, text, opts);
  if ("error" in written) {
    return written;
  }
  markTurnHeard(agentService.db, s);
  if ("skipped" in written) {
    return {
      note: "This assignment has no Matter; work notes were not persisted (quiet line updated if provided). Create a Matter or keep state in set_assignment_wake_conditions.",
      ok: true,
      persisted: false,
    };
  }
  return { ok: true, persisted: true };
}

/**
 * Writes the one ledger ask that hands his words `said` to open assignment `place` under `ref` (idempotent on `ref`),
 * and records it in `told_work` when tied to a thread entry. Returns the ask's id.
 */
export function tellAssignment(
  agentService: AgentService,
  place: string,
  said: string,
  {
    context,
    entry,
    kind,
    matter,
    ref,
    reportsTo,
  }: {
    context?: string;
    entry?: number;
    kind?: HandedKind;
    matter?: string;
    ref: string;
    reportsTo?: string;
  }
) {
  const subjectRef = currentSubjectOf(agentService.db, place)?.ref;
  const line = recordAsk(
    { at: clock().toISOString(), quote: said, ref },
    {
      agent: AGENT_SERVICE_ID,
      to: place,
      ...(subjectRef !== undefined && { subjectRef }),
      ...(context !== undefined && { context }),
      ...(entry !== undefined && { entry, kind }),
      ...(reportsTo !== undefined && { reportsTo }),
      ...(matter !== undefined && { matter }),
    },
    "connector",
    "his words through Tell Life to one agent"
  );
  if (
    requestedWorkSince() !== undefined &&
    line.after.subjectRef !== subjectRef
  ) {
    throw new Error(
      "The assignment’s subject changed before this handoff was retried."
    );
  }
  recordToldWork(agentService.db, line);
  return line.id;
}
