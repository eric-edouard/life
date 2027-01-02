import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  filtersOf,
  readCursor,
} from "../../agent-service-reads/agent-service-read";
import { reportingWorkOf } from "../../agent-service-reads/handed-work-reads";
import { matterMeaningSinceCursorOf } from "../../agent-service-reads/meaning-wait-reads";
import { eventChannelsOf } from "../../agent-service-reads/owner-day";
import { waitScheduleCursorOf } from "../../agent-service-reads/reminder-schedule";
import { hasCurrentWait } from "../../agent-service-reads/requested-work";
import { clock } from "../../core/clock";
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
import { appendMatterEvent } from "../../memory/matters/matter-direct";
import { matterWatchOf } from "../../memory/matters/matter-document";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { readPeople } from "../../memory/people/read-people";
import { parseCursor } from "../../memory/reads/changes";
import { encode } from "../../memory/store/page-cursor";
import { enabledSources } from "../../memory/units/sources";
import type { MatterWatch } from "../../records/matter-event";
import type { WaitFilter } from "../../records/registered-agent";
import { MatterId } from "../../wire/matter-id";
import type { ScheduleAction } from "../contracts/wake-rule";
import { waitOf, withStandingOf } from "../contracts/wake-rule";
import type { AgentService } from "../store/agent-service-writes";
import {
  runAgentServiceTransaction,
  saveCursor,
  saveMeaningSince,
  writeWait,
} from "../store/agent-service-writes";
import {
  clearAssignmentWait,
  openAssignmentMatterIds,
} from "../store/assignment-store-writes";
import { awaitResults } from "../store/handed-results";
import { markTurnHeard } from "../store/turn-writes";
import { readAssignmentWaitSchedule } from "./packet-records";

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
        [
          source.name,
          (source.missing?.() ?? "") !== "" ? 0 : source.incoming().end,
        ] as const,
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
  if ((refusal ?? "") !== "" || filters.length === 0) {
    return refusal ?? undefined;
  }
  const people = await readPeople();
  const unknown = filters
    .map((f) => unknownInFilterOf(f, people))
    .find(Boolean);
  if (typeof unknown === "string" && unknown !== "") {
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
