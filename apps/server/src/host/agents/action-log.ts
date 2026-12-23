import type { z } from "zod";

import type { ActTurn } from "../../agent-service-reads/agent-reads";
import {
  actTurnsOf,
  agentChangesOf,
} from "../../agent-service-reads/agent-reads";
import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import { AgentAct } from "../../core/agent-acts";
import { MIN } from "../../core/clock";
import { readLinesReverse } from "../../core/file-lines";
import { parseJsonlLine } from "../../core/jsonl";
import { AGENT_ACTS } from "../../core/paths";
import { readStoredAppointments } from "../../memory/appointments/appointments";
import { bubblesOf, shownRecipientOf } from "../../memory/asks/draft";
import {
  CORRECTION_NON_REF_FIELDS,
  deletionsNow,
  refsOfCorrection,
} from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import { isCut, isGone, refKeyOf } from "../../memory/corrections/deletions";
import { readAnsweredCorrectionsPage } from "../../memory/index/answered-checks";
import {
  INSTRUCTIONS,
  OwnerInstruction,
} from "../../memory/matters/instructions";
import { readCardActs } from "../../memory/owner-requests/owner-request-actions";
import type { CardActRow } from "../../memory/owner-requests/owner-request-store";
import {
  APPOINTMENT_EVENTS,
  CORRECTIONS,
  LEDGER,
} from "../../memory/store/memory-paths";
import { turnsWithDeletedTwin } from "../../memory/units/twin-deletions";
import { clip } from "../../memory/units/units";
import { AppointmentEvent } from "../../records/appointment-event";
import { Correction } from "../../records/correction";
import { isListed, LedgerEntry, stands } from "../../records/ledger-entry";
import { OwnerChange } from "../../records/owner-change";
import { AgentChange } from "../../records/registered-agent";
import { parseTurnRef } from "../../voice-server/voice-turns";
import { OWNER_CHANGES } from "../health/owner-changes";

// The action log (after Nod's `usage_get`): what Life did on the owner's word, each act with the words of his that
// allowed it, newest first. Read from the records each act already keeps, never stored again: append-only logs
// (`ledger.jsonl`, `instructions.jsonl`, `owner-changes.jsonl`, `corrections.jsonl`, `appointment-events.jsonl`,
// `agent-acts.jsonl`) stream backwards from EOF via `readLinesReverse`, buffering a bounded `ORDER_SLACK_MS` window
// so lines stamped before an await (`hear.ts`, `todo-list-read.ts`) or appended from another process still emit in
// `at` order, then merge k-way so a page of N reads only the tail. Indexed card acts and answered checks select
// bounded candidates before presentation. What he deleted is left out. In host/: it reads the agent service's store.

/** One act: when, what kind, what it did, the words or answer of his that allowed it, and its record's id. */
interface Act {
  act: string;
  allowedBy: string;
  at: string;
  ref: string;
  what: string;
}

const MAX_WHAT = 300;
const MIN_AGENT_BATCH = 16;
const MAX_AGENT_BATCH = 256;
/**
 * Maximum delay between stamping `at` and appending to a log (`hear.ts`, `todo-list-read.ts`, cross-process agent service
 * appends): rows stay buffered until the reverse scan reads a row older than `at - ORDER_SLACK_MS`.
 */
const ORDER_SLACK_MS = 5 * MIN;

interface HeldRow<Row> {
  ms: number;
  row: Row;
  seq: number;
}

const byNewestThenFile = <Row extends { at: string }>(
  a: HeldRow<Row>,
  b: HeldRow<Row>
): number => b.row.at.localeCompare(a.row.at) || a.seq - b.seq;

/** Groups already-sorted rows by identical `at`, preserving their order within each instant. */
function* groupByInstant<Row extends { at: string }>(
  rows: readonly HeldRow<Row>[]
): Generator<Row[]> {
  let group: Row[] = [];
  let groupAt: string | undefined;
  for (const { row } of rows) {
    if (groupAt !== undefined && row.at !== groupAt) {
      yield group;
      group = [];
    }
    group.push(row);
    groupAt = row.at;
  }
  if (group.length > 0) {
    yield group;
  }
}

/**
 * Reads an append-only JSONL file from EOF backwards, buffering rows until a line older than `at - ORDER_SLACK_MS` is
 * read so late-appended lines still emit in newest-first `at` order, with same-instant ties in original forward file
 * order.
 */
function* readReverseGroups<Row extends { at: string }>(
  path: string,
  schema: z.ZodType<Row>,
  before?: string
): Generator<Row[]> {
  let held: HeldRow<Row>[] = [];
  let minSeenMs = Number.POSITIVE_INFINITY;
  let seq = 0;
  const hasBefore = typeof before === "string" && before.length > 0;
  const beforeMs = hasBefore ? Date.parse(before) : Number.NaN;
  for (const line of readLinesReverse(path)) {
    if (!line) {
      continue;
    }
    const row = parseJsonlLine(line, schema);
    const ms = Date.parse(row.at);
    minSeenMs = Math.min(minSeenMs, ms);
    seq -= 1;
    if (
      !hasBefore ||
      (Number.isNaN(beforeMs) || Number.isNaN(ms)
        ? row.at < before
        : ms < beforeMs)
    ) {
      held.push({ ms, row, seq });
    }
    const readyAt = minSeenMs + ORDER_SLACK_MS;
    if (!held.some((h) => h.ms > readyAt)) {
      continue;
    }
    const ready: HeldRow<Row>[] = [];
    const keep: HeldRow<Row>[] = [];
    for (const h of held) {
      if (h.ms > readyAt) {
        ready.push(h);
      } else {
        keep.push(h);
      }
    }
    held = keep;
    ready.sort(byNewestThenFile);
    yield* groupByInstant(ready);
  }
  if (held.length > 0) {
    held.sort(byNewestThenFile);
    yield* groupByInstant(held);
  }
}

/** Whether he deleted the words of this turn in the other recording of that moment. */
const isTwinDeleted = (ref: string, deleted: Deletions) => {
  const jobId = parseTurnRef(ref)?.jobId;
  return (
    jobId !== undefined &&
    turnsWithDeletedTwin([jobId], deleted).has(refKeyOf(ref))
  );
};

/** The acts of the ledger: reverse cursor over `LEDGER`; `agent_change` agent service outcomes are joined once for the final page. */
function* ledgerActsGen(
  before: string | undefined,
  deleted: Deletions,
  pendingChanges: Map<Act, AgentChange>
): Generator<Act> {
  for (const group of readReverseGroups(LEDGER, LedgerEntry, before)) {
    for (const e of group) {
      if (
        !(
          isListed(e) &&
          stands(e) &&
          e.instruction &&
          !isGone(e.instruction.ref, deleted) &&
          !isCut(e.instruction.ref, deleted) &&
          !isTwinDeleted(e.instruction.ref, deleted) &&
          !isGone(e.id, deleted)
        )
      ) {
        continue;
      }
      const change = AgentChange.safeParse(e.after.agentChange).data;
      if (change) {
        const act: Act = {
          act: `agent ${change.action}`,
          allowedBy: e.instruction.quote,
          at: e.at,
          ref: e.id,
          what: "",
        };
        pendingChanges.set(act, change);
        yield act;
      } else {
        yield {
          act:
            e.kind === "ask" || e.kind === "auto_add"
              ? e.kind
              : `todo ${e.kind}`,
          allowedBy: e.instruction.quote,
          at: e.at,
          ref: e.id,
          what: clip(e.why, MAX_WHAT),
        };
      }
    }
  }
}

/** Enriches any `agent <action>` ledger acts on the returned page with what the agent service did, in one batched query. */
function withAgentChangeOutcomes(
  acts: Act[],
  pendingChanges: ReadonlyMap<Act, AgentChange>
) {
  const asks = acts.flatMap((a) => (pendingChanges.has(a) ? [a.ref] : []));
  if (asks.length === 0) {
    return acts;
  }
  const read = readAgentServiceStore(
    (db) => agentChangesOf(db, asks),
    new Map()
  );
  const agentService = read.state === "ok" ? read.value : new Map();
  return acts.map((a) => {
    const change = pendingChanges.get(a);
    if (!change) {
      return a;
    }
    // Life's note for the worker is no act, and may restate what he deleted since.
    const { action: _, context: _note, ...rest } = change;
    const row = agentService.get(a.ref);
    let outcome = "not applied yet";
    if (row) {
      outcome = row.error ? `refused: ${row.error}` : "done";
    }
    return {
      ...a,
      what: clip(`${JSON.stringify(rest)}: ${outcome}`, MAX_WHAT),
    };
  });
}

/** Shapes one agent act with its matched agent service turn; undefined when unmatched or deleted. */
function agentActOf(
  a: AgentAct,
  t: ActTurn | null | undefined,
  deleted: Deletions
): Act | undefined {
  if (
    !t ||
    (typeof t.matter === "string" &&
      t.matter.length > 0 &&
      isGone(t.matter, deleted)) ||
    isGone(t.assignment, deleted)
  ) {
    return undefined;
  }
  let allowedBy = "its brief";
  if (typeof t.said === "string" && t.said.length > 0) {
    allowedBy = clip(t.said, MAX_WHAT);
  } else if (typeof t.matter === "string" && t.matter.length > 0) {
    allowedBy = `Life's automatic assignment of matter ${t.matter}`;
  }
  return {
    act: "agent act",
    allowedBy,
    at: a.at,
    ref: t.assignment,
    what: clip(
      `${t.name ?? t.agent}: ${a.tool}${a.target ? ` ${a.target}` : ""}`,
      MAX_WHAT
    ),
  };
}

/** What his agents did beyond reading: reverse cursor over `AGENT_ACTS`, batched into one indexed turn join per chunk. */
function* agentActsGen(
  before: string | undefined,
  deleted: Deletions,
  limit: number
): Generator<Act> {
  let batchSize = Math.max(limit + 1, MIN_AGENT_BATCH);
  const groups = readReverseGroups(AGENT_ACTS, AgentAct, before);
  try {
    let isDone = false;
    while (!isDone) {
      const batch: AgentAct[] = [];
      while (batch.length < batchSize) {
        const step = groups.next();
        if (step.done) {
          isDone = true;
          break;
        }
        batch.push(...step.value);
      }
      if (batch.length === 0) {
        return;
      }
      const read = readAgentServiceStore(
        (db) => actTurnsOf(db, batch),
        [] as (ActTurn | null)[]
      );
      if (read.state !== "ok" || read.value.length === 0) {
        return;
      }
      for (let i = 0; i < batch.length; i += 1) {
        const act = agentActOf(batch[i] as AgentAct, read.value[i], deleted);
        if (act) {
          yield act;
        }
      }
      batchSize = Math.min(batchSize * 2, MAX_AGENT_BATCH);
    }
  } finally {
    groups.return(undefined);
  }
}

/** Each instruction he gave, as Life recorded it, and where he tapped it (`via`): reverse cursor over `INSTRUCTIONS`. */
function* instructionActsGen(
  before: string | undefined,
  deleted: Deletions
): Generator<Act> {
  for (const group of readReverseGroups(
    INSTRUCTIONS,
    OwnerInstruction,
    before
  )) {
    for (const i of group) {
      if (isGone(i.id, deleted)) {
        continue;
      }
      yield {
        act: "instruction",
        allowedBy:
          i.via === "converted"
            ? "a daily limit he had set, not his words"
            : i.said,
        at: i.at,
        ref: i.id,
        what: clip(
          `${i.effect?.kind ?? "rule"} on ${i.scope}${i.via === "tap" ? ", tapped on his screen" : ""}: ${i.text}`,
          MAX_WHAT
        ),
      };
    }
  }
}

/** Each card's canonical fold and continuation live in the request reader. */
function* cardActsGen(
  before: string | undefined,
  deleted: Deletions,
  limit: number
): Generator<Act> {
  let after: CardActRow | undefined;
  while (true) {
    const { acts, more, next } = readCardActs(
      { after, before, limit: limit + 1 },
      deleted
    );
    for (const { act, at, card: d } of acts) {
      const picked =
        d.answer?.options.map(
          (id) => d.options.find((o) => o.id === id)?.label ?? id
        ) ?? [];
      const allowedBy = `his answer ${picked.map((l) => `"${l}"`).join(", ") || "in words"} to "${d.question}"${d.answer?.note ? `: ${d.answer.note}` : ""}`;
      yield {
        act: ({ added: "calendar event", sent: "sent" } as const)[act],
        allowedBy: clip(allowedBy, MAX_WHAT),
        at,
        ref: d.id,
        what: clip(
          act === "sent"
            ? `to ${d.draft ? shownRecipientOf(d.draft) : "?"}: ${(d.draft && bubblesOf(d.draft).join(" ")) || "(a file)"}`
            : d.title,
          MAX_WHAT
        ),
      };
    }
    if (!(more && next)) {
      return;
    }
    after = next;
  }
}

/** The owner changes: reverse cursor over `OWNER_CHANGES`. */
function* ownerChangeActsGen(
  before: string | undefined,
  deleted: Deletions
): Generator<Act> {
  for (const group of readReverseGroups(OWNER_CHANGES, OwnerChange, before)) {
    for (const { schemaVersion: _, ...c } of group) {
      if (isGone(c.ref, deleted)) {
        continue;
      }
      yield {
        ...c,
        allowedBy: clip(c.allowedBy, MAX_WHAT),
        what: clip(c.what, MAX_WHAT),
      };
    }
  }
}

/** Is any of `refs` gone or cut by what he deleted. */
const hasDeletedRefs = (refs: string[], deleted: Deletions): boolean =>
  refs.some((r) => isGone(r, deleted) || isCut(r, deleted));

/** Shapes one correction line into an `Act`, or undefined when hidden by a later deletion. */
function correctionActOf(c: Correction, deleted: Deletions): Act | undefined {
  const ref = `correction@${c.at}`;
  if (
    isGone(ref, deleted) ||
    (c.kind !== "deleted" && hasDeletedRefs(refsOfCorrection(c), deleted))
  ) {
    return undefined;
  }
  return {
    act: c.kind === "deleted" ? "deleted" : `correction ${c.kind}`,
    allowedBy:
      c.kind === "deleted"
        ? "his words (only their digest is kept)"
        : clip(c.note ?? "his word, not quoted", MAX_WHAT),
    at: c.at,
    ref,
    what: clip(
      [
        ...Object.entries(c)
          .filter(([k]) => !CORRECTION_NON_REF_FIELDS.has(k))
          .map(([k, v]) => `${k} ${JSON.stringify(v)}`),
        ...("cuts" in c && c.cuts.length > 0 ? [`${c.cuts.length} cuts`] : []),
      ].join("; "),
      MAX_WHAT
    ),
  };
}

/** Each correction and deletion in `CORRECTIONS`: reverse cursor over `CORRECTIONS`. */
function* correctionActsGen(
  before: string | undefined,
  deleted: Deletions
): Generator<Act> {
  for (const group of readReverseGroups(CORRECTIONS, Correction, before)) {
    for (const c of group) {
      const act = correctionActOf(c, deleted);
      if (act) {
        yield act;
      }
    }
  }
}

/** Visibility is supplied to the indexed reader before it applies its page limit; pages read on while `more` (a page never splits an instant). */
function* answeredCorrectionActsGen(
  before: string | undefined,
  deleted: Deletions,
  limit: number
): Generator<Act> {
  let cursor = before;
  let isMore = true;
  while (isMore) {
    const page = readAnsweredCorrectionsPage({
      before: cursor,
      keep: (c) => correctionActOf(c, deleted) !== undefined,
      limit: limit + 1,
    });
    for (const c of page.corrections) {
      const act = correctionActOf(c, deleted);
      if (act) {
        yield act;
      }
    }
    cursor = page.corrections.at(-1)?.at;
    isMore = page.more && cursor !== undefined;
  }
}

const APPOINTMENT_ACTS = {
  created: ["appointment added", "Life's reading, his calendar on"],
  refused: ["appointment removed", "his Remove, or his delete in his calendar"],
  removed: ["appointment withdrawn", "Life's reading: the appointment is gone"],
  restored: ["appointment restored", "his Undo"],
} as const;

const appointmentActOf = (
  e: AppointmentEvent,
  titles: ReadonlyMap<string, string>
): Act => {
  const [act, allowedBy] = APPOINTMENT_ACTS[e.op];
  return {
    act,
    allowedBy,
    at: e.at,
    ref: e.appointment,
    what: titles.get(e.appointment) ?? "an appointment no longer ahead",
  };
};

/** Resolves one same-instant group of appointment events in forward order, dropping any failed Undo (`restored` + `refused` at the same instant). */
function resolveAppointmentInstant(
  group: readonly AppointmentEvent[],
  deleted: Deletions,
  titles: ReadonlyMap<string, string>
) {
  const kept = group.filter(
    (e) =>
      !(e.observations ?? e.messages ?? []).every(
        (r) => isGone(r, deleted) || isCut(r, deleted)
      )
  );
  const acts: Act[] = [];
  const lastOf = new Map<string, AppointmentEvent>();
  for (const e of kept) {
    const last = lastOf.get(e.appointment);
    lastOf.set(e.appointment, e);
    if (e.op === "refused" && last?.op === "restored" && last.at === e.at) {
      acts.splice(
        acts.findLastIndex((a) => a.ref === e.appointment && a.at === e.at),
        1
      );
    } else {
      acts.push(appointmentActOf(e, titles));
    }
  }
  return acts.filter((a) => !isGone(a.ref, deleted));
}

/** The appointments Life wrote to his calendar or took out, and his Remove and Undo: reverse cursor over `APPOINTMENT_EVENTS`. */
function* appointmentActsGen(
  before: string | undefined,
  deleted: Deletions
): Generator<Act> {
  let titles: Map<string, string> | undefined;
  for (const group of readReverseGroups(
    APPOINTMENT_EVENTS,
    AppointmentEvent,
    before
  )) {
    titles ??= new Map(
      readStoredAppointments()?.appointments.map((a) => [a.id, a.title])
    );
    yield* resolveAppointmentInstant(group, deleted, titles);
  }
}

const nextOf = (gen: Generator<Act>) => {
  const step = gen.next();
  return step.done ? undefined : step.value;
};

/** The index of the newest head (ties broken by generator rank); -1 when every cursor ran out. */
const newestOf = (heads: readonly (Act | undefined)[]): number => {
  let best = -1;
  for (let i = 0; i < heads.length; i += 1) {
    const h = heads[i];
    if (h && (best < 0 || (heads[best] as Act).at.localeCompare(h.at) < 0)) {
      best = i;
    }
  }
  return best;
};

/**
 * Merges newest-first generators k-way: `limit` acts, then every act sharing the last one's instant, so a page never
 * splits one instant and reading on with `before` (strict) loses none (action-log-tie-across-pages).
 */
function mergeCursors(cursors: readonly Generator<Act>[], limit: number) {
  const heads = cursors.map(nextOf);
  const acts: Act[] = [];
  let best = newestOf(heads);
  while (best >= 0) {
    const head = heads[best] as Act;
    if (acts.length >= limit && head.at !== acts.at(-1)?.at) {
      return { acts, more: true };
    }
    acts.push(head);
    heads[best] = nextOf(cursors[best] as Generator<Act>);
    best = newestOf(heads);
  }
  return { acts, more: false };
}

/**
 * The action log, newest first: `limit` acts before `before` (an instant, ISO; default: every one), more only to finish
 * the last one's instant, and whether older ones remain (`more`: read on with `before` the last one's `at`).
 */
function readActionLog(
  q: { before?: string; limit?: number } = {},
  deleted = deletionsNow()
) {
  const limit = q.limit ?? 50;
  // Normalize once to canonical UTC ISO so JSONL and indexed SQLite readers compare instants consistently.
  const rawBefore =
    typeof q.before === "string" && q.before.length > 0 ? q.before : undefined;
  const beforeMs = rawBefore === undefined ? Number.NaN : Date.parse(rawBefore);
  const before = Number.isNaN(beforeMs)
    ? rawBefore
    : new Date(beforeMs).toISOString();
  const pendingChanges = new Map<Act, AgentChange>();
  const cursors = [
    ledgerActsGen(before, deleted, pendingChanges),
    instructionActsGen(before, deleted),
    cardActsGen(before, deleted, limit),
    ownerChangeActsGen(before, deleted),
    correctionActsGen(before, deleted),
    answeredCorrectionActsGen(before, deleted, limit),
    appointmentActsGen(before, deleted),
    agentActsGen(before, deleted, limit),
  ];
  let page: ReturnType<typeof mergeCursors>;
  try {
    page = mergeCursors(cursors, limit);
  } finally {
    for (const c of cursors) {
      c.return(undefined);
    }
  }
  return {
    acts: withAgentChangeOutcomes(page.acts, pendingChanges),
    more: page.more,
  };
}

export type { Act };

export { readActionLog };
