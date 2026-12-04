import { AgentAct } from "../core/agent-acts";
import { readAppended, rowsOf } from "../core/files";
import { readOwnerChanges } from "../core/owner-changes";
import { AGENT_ACTS } from "../core/paths";
import { readAppointments } from "../memory/appointments";
import { decisionsNow } from "../memory/decisions";
import { type Deletions, isCut, isGone } from "../memory/deletions";
import { readInstructions } from "../memory/instructions";
import {
  APPOINTMENT_EVENTS,
  deletionsNow,
  readCorrections,
  readLedger,
} from "../memory/memory-files";
import { clip } from "../memory/units";
import { AppointmentEvent } from "../records/appointment";
import { isListed, stands } from "../records/ledger-entry";
import type { Correction } from "../records/observation";
import { AgentChange } from "../records/registered-agent";
import { agentChangeOf, readDesk } from "./desk-read";

// The action log (after Nod's `usage_get`): what Life did on the owner's word, each act with the words of his that
// allowed it, newest first. Read from the records each act already keeps, never stored again: the ledger's (a to-do
// item changed, an ask handed to the desk, a change to his agents with what the desk did, with his words quoted), his
// instructions (with his words), his cards' answers that acted (a draft sent, a calendar event written, an Apify run
// started), the owner changes (his settings and directory), his corrections and deletions, and the appointments Life
// wrote to his calendar, his Remove and Undo; and what his agents did on his Mac beyond reading (`core/agent-acts.ts`),
// each with the words he gave its assignment. What he deleted is left out. In host/: it reads the desk's store.

/** One act: when, what kind, what it did, the words or answer of his that allowed it, and its record's id. */
export interface Act {
  act: string;
  allowedBy: string;
  at: string;
  ref: string;
  what: string;
}

const MAX_WHAT = 300;

/** What the desk did with each change to his agents (`agent_change`), by its ask, in one read of its store. */
function agentChangeRowsOf(asks: string[]) {
  const read = readDesk(
    (db) => new Map(asks.map((id) => [id, agentChangeOf(db, id)])),
    new Map()
  );
  return read.state === "ok" ? read.value : new Map();
}

/** The acts of the ledger: each listed line that stands and quotes his words, unless he deleted or cut the words it quotes. A change to his agents reads with what the desk did. */
function ledgerActs(deleted: Deletions): Act[] {
  const lines = readLedger().flatMap((e) =>
    isListed(e) &&
    stands(e) &&
    e.instruction &&
    !isGone(e.instruction.ref, deleted) &&
    !isCut(e.instruction.ref, deleted)
      ? [
          {
            change: AgentChange.safeParse(e.after.agentChange).data,
            e,
            quote: e.instruction.quote,
          },
        ]
      : []
  );
  const desk = agentChangeRowsOf(
    lines.flatMap((l) => (l.change ? [l.e.id] : []))
  );
  return lines.map(({ change, e, quote }) => {
    const base = { allowedBy: quote, at: e.at, ref: e.id };
    if (change) {
      const { action, ...rest } = change;
      const row = desk.get(e.id);
      let outcome = "not applied yet";
      if (row) {
        outcome = row.error ? `refused: ${row.error}` : "done";
      }
      return {
        ...base,
        act: `agent ${action}`,
        what: clip(`${JSON.stringify(rest)}: ${outcome}`, MAX_WHAT),
      };
    }
    return {
      ...base,
      act:
        e.kind === "ask" || e.kind === "auto_add" ? e.kind : `todo ${e.kind}`,
      what: clip(e.why, MAX_WHAT),
    };
  });
}

/** The assignment an act's session was working on at its instant: its agent, and his words or its matter. */
interface ActTurn {
  agent: string;
  assignment: string;
  matter: string | null;
  name: string | null;
  said: string | null;
}

/** Every agent's act, oldest first. ponytail: read whole (incrementally); split by month once it passes a few MB. */
const readAgentActs = () =>
  readAppended(
    AGENT_ACTS,
    AgentAct,
    (last?: AgentAct[]) => [...(last ?? [])],
    (all, a) => {
      all.push(a);
    }
  );

/** What his agents did beyond reading, each with the words he gave its assignment; an act no turn holds, or on a matter he deleted, is left out. */
function agentActs(deleted: Deletions): Act[] {
  const acts = readAgentActs();
  const read = readDesk((db) => {
    const turnAt = db.query<ActTurn, [string, string]>(
      `select t.agent_id as agent, t.assignment_id as assignment, s.matter_id as matter, g.name, s.said
       from turn t join assignment s on s.id = t.assignment_id join agent g on g.id = t.agent_id
       where t.session = ? and t.started_at <= ? order by t.id desc limit 1`
    );
    return acts.map((a) => turnAt.get(a.session, a.at));
  }, []);
  const turns = read.state === "ok" ? read.value : [];
  return acts.flatMap((a, i) => {
    const t = turns[i];
    if (!t || (t.matter && isGone(t.matter, deleted))) {
      return [];
    }
    let allowedBy = "its brief";
    if (t.said) {
      allowedBy = clip(t.said, MAX_WHAT);
    } else if (t.matter) {
      allowedBy = `Life's hand-out of matter ${t.matter}`;
    }
    return [
      {
        act: "agent act",
        allowedBy,
        at: a.at,
        ref: t.assignment,
        what: clip(
          `${t.name ?? t.agent}: ${a.tool}${a.target ? ` ${a.target}` : ""}`,
          MAX_WHAT
        ),
      },
    ];
  });
}

/** Each instruction he gave, as Life recorded it. */
const instructionActs = (): Act[] =>
  readInstructions().map((i) => ({
    act: "instruction",
    allowedBy: i.said,
    at: i.at,
    ref: i.id,
    what: clip(`${i.effect ?? "rule"} on ${i.scope}: ${i.text}`, MAX_WHAT),
  }));

/** What his answers to cards did outside Life: each draft sent, each calendar event written, each Apify run started. */
const cardActs = (): Act[] =>
  decisionsNow().flatMap((d) => {
    if (!d.answer) {
      return [];
    }
    const picked = d.answer.options.map(
      (id) => d.options.find((o) => o.id === id)?.label ?? id
    );
    const allowedBy = `his answer ${picked.map((l) => `"${l}"`).join(", ") || "in words"} to "${d.question}"${d.answer.note ? `: ${d.answer.note}` : ""}`;
    const sent = d.sends.flatMap((s) =>
      s.kind === "sent"
        ? [
            {
              act: "sent",
              at: s.at,
              what: `to ${d.drafts[s.draftIndex ?? 0]?.to ?? "?"}: ${d.drafts[s.draftIndex ?? 0]?.text ?? "(a file)"}`,
            },
          ]
        : []
    );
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
  });

/** The owner changes: each change to his settings or directory, with his words or tap. */
const ownerChangeActs = (): Act[] =>
  readOwnerChanges().map(({ schemaVersion: _, ...c }) => ({
    ...c,
    allowedBy: clip(c.allowedBy, MAX_WHAT),
    what: clip(c.what, MAX_WHAT),
  }));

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

/**
 * Each correction he made (his fact-check answers included), a deletion as `deleted`, with his note when the line kept
 * it (a deletion keeps only a digest of his words); one about something he deleted since is no act.
 */
const correctionActs = (deleted: Deletions): Act[] =>
  readCorrections().flatMap((c) =>
    c.kind !== "deleted" && touchesDeleted(aboutOf(c), deleted)
      ? []
      : [
          {
            act: c.kind === "deleted" ? "deleted" : `correction ${c.kind}`,
            allowedBy:
              c.kind === "deleted"
                ? "his words (only their digest is kept)"
                : clip(c.note ?? "his word, not quoted", MAX_WHAT),
            at: c.at,
            ref: `correction@${c.at}`,
            what: clip(
              [
                ...Object.entries(c)
                  .filter(([k]) => !ABOUT.has(k))
                  .map(([k, v]) => `${k} ${JSON.stringify(v)}`),
                ...("cuts" in c && c.cuts.length > 0
                  ? [`${c.cuts.length} cuts`]
                  : []),
              ].join("; "),
              MAX_WHAT
            ),
          },
        ]
  );

const APPOINTMENT_ACTS = {
  created: ["appointment added", "Life's reading, his calendar on"],
  refused: ["appointment removed", "his Remove, or his delete in his calendar"],
  removed: ["appointment withdrawn", "Life's reading: the appointment is gone"],
  restored: ["appointment restored", "his Undo"],
} as const;

/**
 * The appointments Life wrote to his calendar or took out, and his Remove and Undo. An Undo that failed (its no written
 * again at the same instant) is no act, nor is that no; nor is an appointment read only from what he deleted since.
 */
function appointmentActs(deleted: Deletions): Act[] {
  const titles = new Map(
    readAppointments()?.appointments.map((a) => [a.id, a.title]) ?? []
  );
  const events = rowsOf(APPOINTMENT_EVENTS, AppointmentEvent).filter(
    (e) =>
      !(e.observations ?? e.messages ?? []).every(
        (r) => isGone(r, deleted) || isCut(r, deleted)
      )
  );
  const acts: Act[] = [];
  const lastOf = new Map<string, AppointmentEvent>();
  for (const e of events) {
    const last = lastOf.get(e.appointment);
    lastOf.set(e.appointment, e);
    if (e.op === "refused" && last?.op === "restored" && last.at === e.at) {
      // The sync between the two may have written another appointment's line: drop this one's Undo by its ref.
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
  return acts;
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
  const acts = [
    ...ledgerActs(deleted),
    ...instructionActs(),
    ...cardActs(),
    ...ownerChangeActs(),
    ...correctionActs(deleted),
    ...appointmentActs(deleted),
    ...agentActs(deleted),
  ]
    .filter((a) => (!q.before || a.at < q.before) && !isGone(a.ref, deleted))
    .sort((a, b) => b.at.localeCompare(a.at));
  return { acts: acts.slice(0, limit), more: acts.length > limit };
}
