import { existsSync } from "node:fs";
import type { z } from "zod";
import { AgentAct } from "../core/agent-acts";
import { clock } from "../core/clock";
import { readLinesReverse } from "../core/files";
import { off } from "../core/outputs";
import { OWNER_CHANGES, OwnerChange } from "../core/owner-changes";
import { AGENT_ACTS, DESK_STORE } from "../core/paths";
import {
  type ActTurn,
  actTurnsOf,
  agentChangesOf,
} from "../desk-store/agent-reads";
import { readDesk } from "../desk-store/desk-read";
import { readAppointments } from "../memory/appointments";
import type { AgentQuestion } from "../memory/decisions/agent-question-lines";
import { agentQuestionsNow } from "../memory/decisions/agent-questions";
import { type Deletions, isCut, isGone } from "../memory/deletions";
import { bubblesOf, shownRecipientOf } from "../memory/draft";
import { INSTRUCTIONS, OwnerInstruction } from "../memory/instructions";
import {
  APPOINTMENT_EVENTS,
  CORRECTIONS,
  deletionsNow,
  LEDGER,
  readAnsweredCorrections,
} from "../memory/memory-files";
import { clip } from "../memory/units";
import { AppointmentEvent } from "../records/appointment";
import { isListed, LedgerEntry, stands } from "../records/ledger-entry";
import { Correction } from "../records/observation";
import { AgentChange } from "../records/registered-agent";

// The action log (after Nod's `usage_get`): what Life did on the owner's word, each act with the words of his that
// allowed it, newest first. Read from the records each act already keeps, never stored again: pure append logs in time
// order (`ledger.jsonl`, `instructions.jsonl`, `owner-changes.jsonl`, `corrections.jsonl`, `appointment-events.jsonl`,
// `agent-acts.jsonl`) stream backwards from EOF via `readLinesReverse` and merge k-way so a page of N reads only the
// tail; stateful folds (`decisions.jsonl` via `agentQuestionsNow`, `fact-check-answers.jsonl` + `fact-checks.jsonl` via
// `readAppended`) keep their incremental readers. What he deleted is left out. In host/: it reads the desk's store.

/** One act: when, what kind, what it did, the words or answer of his that allowed it, and its record's id. */
export interface Act {
  act: string;
  allowedBy: string;
  at: string;
  ref: string;
  what: string;
}

const MAX_WHAT = 300;
const MIN_AGENT_BATCH = 16;
const MAX_AGENT_BATCH = 256;

interface ActCursor {
  close: () => void;
  next: () => Act | undefined;
}

const cursorOf = (gen: Generator<Act>): ActCursor => ({
  close: () => {
    gen.return(undefined);
  },
  next: () => {
    const step = gen.next();
    return step.done ? undefined : step.value;
  },
});

/**
 * Yields rows of an append-only JSONL file from EOF backwards, grouped by identical `at` in their original forward file
 * order so same-instant ties and same-instant cancellations stay identical to a forward scan.
 */
function* reverseGroupsOf<Row extends { at: string }>(
  path: string,
  schema: z.ZodType<Row>,
  before?: string
): Generator<Row[]> {
  let group: Row[] = [];
  let groupAt: string | undefined;
  for (const line of readLinesReverse(path)) {
    if (!line) {
      continue;
    }
    const row = schema.parse(JSON.parse(line));
    if (before && !(row.at < before)) {
      continue;
    }
    if (groupAt !== undefined && row.at !== groupAt) {
      yield group.reverse();
      group = [];
    }
    group.push(row);
    groupAt = row.at;
  }
  if (group.length > 0) {
    yield group.reverse();
  }
}

/** The acts of the ledger: reverse cursor over `LEDGER`; `agent_change` desk outcomes are joined once for the final page. */
function* ledgerActsGen(
  before: string | undefined,
  deleted: Deletions,
  pendingChanges: Map<string, AgentChange>
): Generator<Act> {
  for (const group of reverseGroupsOf(LEDGER, LedgerEntry, before)) {
    for (const e of group) {
      if (
        !(
          isListed(e) &&
          stands(e) &&
          e.instruction &&
          !isGone(e.instruction.ref, deleted) &&
          !isCut(e.instruction.ref, deleted) &&
          !isGone(e.id, deleted)
        )
      ) {
        continue;
      }
      const change = AgentChange.safeParse(e.after.agentChange).data;
      if (change) {
        pendingChanges.set(e.id, change);
        yield {
          act: `agent ${change.action}`,
          allowedBy: e.instruction.quote,
          at: e.at,
          ref: e.id,
          what: "",
        };
        continue;
      }
      yield {
        act:
          e.kind === "ask" || e.kind === "auto_add" ? e.kind : `todo ${e.kind}`,
        allowedBy: e.instruction.quote,
        at: e.at,
        ref: e.id,
        what: clip(e.why, MAX_WHAT),
      };
    }
  }
}

/** Enriches any `agent <action>` ledger acts on the returned page with what the desk did, in one batched query. */
function withAgentChangeOutcomes(
  acts: Act[],
  pendingChanges: ReadonlyMap<string, AgentChange>
) {
  const asks = acts.flatMap((a) =>
    a.act !== "agent act" && pendingChanges.has(a.ref) ? [a.ref] : []
  );
  if (asks.length === 0) {
    return acts;
  }
  const read = readDesk((db) => agentChangesOf(db, asks), new Map());
  const desk = read.state === "ok" ? read.value : new Map();
  return acts.map((a) => {
    const change =
      a.act === "agent act" ? undefined : pendingChanges.get(a.ref);
    if (!change) {
      return a;
    }
    const { action: _, ...rest } = change;
    const row = desk.get(a.ref);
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

/** Shapes one agent act with its matched desk turn; undefined when unmatched or deleted. */
function agentActOf(
  a: AgentAct,
  t: ActTurn | null | undefined,
  deleted: Deletions
): Act | undefined {
  if (
    !t ||
    (t.matter && isGone(t.matter, deleted)) ||
    isGone(t.assignment, deleted)
  ) {
    return undefined;
  }
  let allowedBy = "its brief";
  if (t.said) {
    allowedBy = clip(t.said, MAX_WHAT);
  } else if (t.matter) {
    allowedBy = `Life's hand-out of matter ${t.matter}`;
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
  if (off("desk") || !existsSync(DESK_STORE)) {
    return;
  }
  let batchSize = Math.max(limit + 1, MIN_AGENT_BATCH);
  const groups = reverseGroupsOf(AGENT_ACTS, AgentAct, before);
  try {
    let done = false;
    while (!done) {
      const batch: AgentAct[] = [];
      while (batch.length < batchSize) {
        const step = groups.next();
        if (step.done) {
          done = true;
          break;
        }
        batch.push(...step.value);
      }
      if (batch.length === 0) {
        return;
      }
      const read = readDesk(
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
  for (const group of reverseGroupsOf(INSTRUCTIONS, OwnerInstruction, before)) {
    for (const i of group) {
      if (isGone(i.id, deleted)) {
        continue;
      }
      yield {
        act: "instruction",
        allowedBy: i.said,
        at: i.at,
        ref: i.id,
        what: clip(
          `${i.effect ?? "rule"} on ${i.scope}${i.via === "tap" ? ", tapped on his screen" : ""}: ${i.text}`,
          MAX_WHAT
        ),
      };
    }
  }
}

const cardActsCache = new WeakMap<AgentQuestion[], Act[]>();

/** What his answers to cards did outside Life (state fold via `agentQuestionsNow`, memoized per snapshot). */
function cardActsSorted(): Act[] {
  const questions = agentQuestionsNow(clock(), { withTyped: true });
  const cached = cardActsCache.get(questions);
  if (cached) {
    return cached;
  }
  const acts = questions
    .flatMap((d) => {
      if (!d.answer) {
        return [];
      }
      const picked = d.answer.options.map(
        (id) => d.options.find((o) => o.id === id)?.label ?? id
      );
      const allowedBy = `his answer ${picked.map((l) => `"${l}"`).join(", ") || "in words"} to "${d.question}"${d.answer.note ? `: ${d.answer.note}` : ""}`;
      const sent =
        d.send?.kind === "sent"
          ? [
              {
                act: "sent",
                at: d.send.at,
                what: `to ${d.draft ? shownRecipientOf(d.draft) : "?"}: ${(d.draft && bubblesOf(d.draft).join(" ")) || "(a file)"}`,
              },
            ]
          : [];
      const added =
        d.added && !d.added.error
          ? [{ act: "calendar event", at: d.added.at, what: d.title }]
          : [];
      const ran =
        d.ran && !d.ran.error
          ? [{ act: "apify run", at: d.ran.at, what: d.title }]
          : [];
      return [...sent, ...added, ...ran].map((a) => ({
        ...a,
        allowedBy: clip(allowedBy, MAX_WHAT),
        ref: d.id,
        what: clip(a.what, MAX_WHAT),
      }));
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  cardActsCache.set(questions, acts);
  return acts;
}

function* cardActsGen(
  before: string | undefined,
  deleted: Deletions
): Generator<Act> {
  for (const a of cardActsSorted()) {
    if ((!before || a.at < before) && !isGone(a.ref, deleted)) {
      yield a;
    }
  }
}

/** The owner changes: reverse cursor over `OWNER_CHANGES`. */
function* ownerChangeActsGen(
  before: string | undefined,
  deleted: Deletions
): Generator<Act> {
  for (const group of reverseGroupsOf(OWNER_CHANGES, OwnerChange, before)) {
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

/** The fields of a correction that are no part of what it is about (a deletion's cuts are counted, never shown). */
const ABOUT = new Set([
  "at",
  "cuts",
  "kind",
  "note",
  "oldHashes",
  "said",
  "schemaVersion",
  "shown",
  "withSources",
]);

/** The refs and ids a correction is about, by the values of its fields (its words aside). */
const aboutOf = (c: Correction) =>
  Object.entries(c)
    .filter(([k]) => !ABOUT.has(k))
    .flatMap(([, v]) => [v].flat())
    .filter((v): v is string => typeof v === "string");

/** Is any of `refs` gone or cut by what he deleted. */
const touchesDeleted = (refs: string[], deleted: Deletions) =>
  refs.some((r) => isGone(r, deleted) || isCut(r, deleted));

/** Shapes one correction line into an `Act`, or undefined when hidden by a later deletion. */
function correctionActOf(c: Correction, deleted: Deletions): Act | undefined {
  const ref = `correction@${c.at}`;
  if (
    isGone(ref, deleted) ||
    (c.kind !== "deleted" && touchesDeleted(aboutOf(c), deleted))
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
          .filter(([k]) => !ABOUT.has(k))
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
  for (const group of reverseGroupsOf(CORRECTIONS, Correction, before)) {
    for (const c of group) {
      const act = correctionActOf(c, deleted);
      if (act) {
        yield act;
      }
    }
  }
}

/** His latest answered corrections (state fold via incremental `readAnsweredCorrections`). */
function* answeredCorrectionActsGen(
  before: string | undefined,
  deleted: Deletions
): Generator<Act> {
  const acts = readAnsweredCorrections()
    .flatMap((c) => {
      const act = correctionActOf(c, deleted);
      return act && (!before || act.at < before) ? [act] : [];
    })
    .sort((a, b) => b.at.localeCompare(a.at));
  yield* acts;
}

const APPOINTMENT_ACTS = {
  created: ["appointment added", "Life's reading, his calendar on"],
  refused: ["appointment removed", "his Remove, or his delete in his calendar"],
  removed: ["appointment withdrawn", "Life's reading: the appointment is gone"],
  restored: ["appointment restored", "his Undo"],
} as const;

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
      continue;
    }
    const [act, allowedBy] = APPOINTMENT_ACTS[e.op];
    acts.push({
      act,
      allowedBy,
      at: e.at,
      ref: e.appointment,
      what: titles.get(e.appointment) ?? "an appointment no longer ahead",
    });
  }
  return acts.filter((a) => !isGone(a.ref, deleted));
}

/** The appointments Life wrote to his calendar or took out, and his Remove and Undo: reverse cursor over `APPOINTMENT_EVENTS`. */
function* appointmentActsGen(
  before: string | undefined,
  deleted: Deletions
): Generator<Act> {
  let titles: Map<string, string> | undefined;
  for (const group of reverseGroupsOf(
    APPOINTMENT_EVENTS,
    AppointmentEvent,
    before
  )) {
    titles ??= new Map(
      readAppointments()?.appointments.map((a) => [a.id, a.title]) ?? []
    );
    yield* resolveAppointmentInstant(group, deleted, titles);
  }
}

/** Merges newest-first cursors k-way (ties broken by cursor rank), pulling at most `limit + 1` acts. */
function mergeCursors(cursors: readonly ActCursor[], limit: number) {
  const heads = cursors.map((c) => c.next());
  const collected: Act[] = [];
  while (collected.length <= limit) {
    let best = -1;
    for (let i = 0; i < heads.length; i += 1) {
      const h = heads[i];
      if (h && (best < 0 || (heads[best] as Act).at.localeCompare(h.at) < 0)) {
        best = i;
      }
    }
    if (best < 0) {
      break;
    }
    collected.push(heads[best] as Act);
    if (collected.length > limit) {
      break;
    }
    heads[best] = (cursors[best] as ActCursor).next();
  }
  return collected;
}

/**
 * The action log, newest first: at most `limit` acts before `before` (an instant, ISO; default: every one), and whether older
 * ones remain (`more`: read on with `before` the last one's `at`).
 */
export function readActionLog(
  q: { before?: string; limit?: number } = {},
  deleted = deletionsNow()
) {
  const limit = q.limit ?? 50;
  const pendingChanges = new Map<string, AgentChange>();
  const cursors = [
    cursorOf(ledgerActsGen(q.before, deleted, pendingChanges)),
    cursorOf(instructionActsGen(q.before, deleted)),
    cursorOf(cardActsGen(q.before, deleted)),
    cursorOf(ownerChangeActsGen(q.before, deleted)),
    cursorOf(correctionActsGen(q.before, deleted)),
    cursorOf(answeredCorrectionActsGen(q.before, deleted)),
    cursorOf(appointmentActsGen(q.before, deleted)),
    cursorOf(agentActsGen(q.before, deleted, limit)),
  ];
  let collected: Act[];
  try {
    collected = mergeCursors(cursors, limit);
  } finally {
    for (const c of cursors) {
      c.close();
    }
  }
  const acts = withAgentChangeOutcomes(
    collected.slice(0, limit),
    pendingChanges
  );
  return { acts, more: collected.length > limit };
}
