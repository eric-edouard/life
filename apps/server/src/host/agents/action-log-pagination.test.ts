import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";
import { AgentAct } from "../../core/agent-acts";
import { clock, DAY, SECOND } from "../../core/clock";
import { appendJsonl, rowsOf } from "../../core/jsonl";
import { AGENT_ACTS, DESK_STORE } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { SCHEMA } from "../../desk-store/desk-schema";
import { bubblesOf, shownRecipientOf } from "../../memory/asks/draft";
import { readCorrections } from "../../memory/corrections/corrections";
import type { Deletions } from "../../memory/corrections/deletions";
import { deletionsOf, isCut, isGone } from "../../memory/corrections/deletions";
import {
  Added,
  AnswerWithdrawn,
  DECISIONS,
  DECISIONS_VERSION,
  Ran,
  Sent,
} from "../../memory/decisions/agent-question-lines";
import { agentQuestionsNow } from "../../memory/decisions/agent-questions";
import { answerAgentQuestion } from "../../memory/decisions/answer-agent-question";
import { requestDecision } from "../../memory/decisions/decision-ask";
import {
  INSTRUCTIONS,
  OwnerInstruction,
  readInstructions,
} from "../../memory/ledger/instructions";
import { readLedger } from "../../memory/ledger/read-ledger";
import {
  APPOINTMENT_EVENTS,
  CORRECTIONS,
  FACT_CHECK_ANSWERS,
  FACT_CHECKS,
  LEDGER,
} from "../../memory/store/memory-paths";
import { clip } from "../../memory/units/units";
import { AppointmentEvent } from "../../records/appointment-event";
import { Correction } from "../../records/correction";
import { FactCheck } from "../../records/fact-check";
import { FactCheckAnswer } from "../../records/fact-check-answer";
import { isListed, LedgerEntry, stands } from "../../records/ledger-entry";
import { OwnerChange } from "../../records/owner-change";
import { AgentChange } from "../../records/registered-agent";
import {
  explainedOf,
  queryProblemsOf,
} from "../../test-data/query-plan-fixture";
import { action } from "../../test-data/record-fixtures";
import { OWNER_CHANGES } from "../settings/owner-changes";
import type { Act } from "./action-log";
import { readActionLog } from "./action-log";

const PAGE_SIZE = 50;
const BASE_HISTORY_ROWS = 200;
const HISTORY_GROWTH = 10;
const ROW_STRIDE = 10;
const AGENT_SESSIONS = 20;
const HEX_ID_DIGITS = 12;
const SOURCE_OFFSETS = { correction: 3, appointment: 4, turn: 5, agent: 6 };
const MAX_WHAT = 300;
const DOMAIN_QUERY = /\bfrom\s+(?:matched|agent_change)\b/iu;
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
const APPT_ACTS = {
  created: ["appointment added", "Life's reading, his calendar on"],
  refused: ["appointment removed", "his Remove, or his delete in his calendar"],
  removed: ["appointment withdrawn", "Life's reading: the appointment is gone"],
  restored: ["appointment restored", "his Undo"],
} as const;

const clear = (): void => {
  for (const f of [
    LEDGER,
    INSTRUCTIONS,
    DECISIONS,
    OWNER_CHANGES,
    CORRECTIONS,
    FACT_CHECKS,
    FACT_CHECK_ANSWERS,
    APPOINTMENT_EVENTS,
    AGENT_ACTS,
  ]) {
    rmSync(f, { force: true });
  }
  rmSync(dirname(DESK_STORE), { force: true, recursive: true });
};
beforeEach(clear);
afterEach(clear);

const isoAt = (baseMs: number, offsetSec: number): string =>
  new Date(baseMs + offsetSec * SECOND).toISOString();

const cardOpts = (yesId: string, label: string) => ({
  context: "Context.",
  deadline: new Date(clock().getTime() + DAY).toISOString(),
  onSilence: "drop",
  options: [
    { id: yesId, label },
    { id: "drop", label: "Drop" },
  ],
});

const agentActRow = (
  at: string,
  session: string,
  tool: string,
  target: string
): AgentAct => ({ at, schemaVersion: 1, session, target, tool });

const askChange = (at: string, id: string, agent: string): LedgerEntry =>
  action({
    after: {
      agent: "desk",
      agentChange: { action: "stop", agent },
      confidence: "high",
    },
    at,
    id,
    kind: "ask",
  });

const hexId = (prefix: string, n: number): string =>
  `${prefix}_${n.toString(16).padStart(HEX_ID_DIGITS, "0")}`;

/** Whole-history reference oracle matching pre-pagination readActionLog semantics, proving exact page parity. */
function referenceActionLog(
  q: { before?: string; limit?: number },
  deleted: Deletions
): { acts: Act[]; more: boolean } {
  const db = new Database(DESK_STORE, { readonly: true, strict: true });
  try {
    const ledger = readLedger()
      .filter(
        (e) =>
          isListed(e) &&
          stands(e) &&
          e.instruction &&
          !isGone(e.instruction.ref, deleted) &&
          !isCut(e.instruction.ref, deleted)
      )
      .map((e) => {
        const change = AgentChange.safeParse(e.after.agentChange).data;
        const base = {
          allowedBy: e.instruction?.quote ?? "",
          at: e.at,
          ref: e.id,
        };
        if (change) {
          const { action: kind, ...rest } = change;
          const row = db
            .query<{ error: string | null }, [string]>(
              "select error from agent_change where ask = ?"
            )
            .get(e.id);
          let outcome = "not applied yet";
          if (row) {
            outcome = row.error ? `refused: ${row.error}` : "done";
          }
          return {
            ...base,
            act: `agent ${kind}`,
            what: clip(`${JSON.stringify(rest)}: ${outcome}`, MAX_WHAT),
          };
        }
        return {
          ...base,
          act:
            e.kind === "ask" || e.kind === "auto_add"
              ? e.kind
              : `todo ${e.kind}`,
          what: clip(e.why, MAX_WHAT),
        };
      });
    const instructions = readInstructions().map((i) => ({
      act: "instruction",
      allowedBy: i.said,
      at: i.at,
      ref: i.id,
      what: clip(
        `${i.effect ?? "rule"} on ${i.scope}${i.via === "tap" ? ", tapped on his screen" : ""}: ${i.text}`,
        MAX_WHAT
      ),
    }));
    const cards = agentQuestionsNow(clock(), { withTyped: true }).flatMap(
      (d) => {
        if (!d.answer) {
          return [];
        }
        const picked = d.answer.options.map(
          (id) => d.options.find((o) => o.id === id)?.label ?? id
        );
        const allowedBy = `his answer ${picked.map((l) => `"${l}"`).join(", ") || "in words"} to "${d.question}"${d.answer.note ? `: ${d.answer.note}` : ""}`;
        const items = [
          ...(d.send?.kind === "sent"
            ? [
                {
                  act: "sent",
                  at: d.send.at,
                  what: `to ${d.draft ? shownRecipientOf(d.draft) : "?"}: ${(d.draft && bubblesOf(d.draft).join(" ")) || "(a file)"}`,
                },
              ]
            : []),
          ...(d.added && !d.added.error
            ? [{ act: "calendar event", at: d.added.at, what: d.title }]
            : []),
          ...(d.ran && !d.ran.error
            ? [{ act: "apify run", at: d.ran.at, what: d.title }]
            : []),
        ];
        return items.map((a) => ({
          ...a,
          allowedBy: clip(allowedBy, MAX_WHAT),
          ref: d.id,
          what: clip(a.what, MAX_WHAT),
        }));
      }
    );
    const ownerChanges = rowsOf(OWNER_CHANGES, OwnerChange).map(
      ({ schemaVersion: _, ...c }) => ({
        ...c,
        allowedBy: clip(c.allowedBy, MAX_WHAT),
        what: clip(c.what, MAX_WHAT),
      })
    );
    const corrections = readCorrections().flatMap((c) => {
      const refs = Object.entries(c)
        .filter(([k]) => !ABOUT.has(k))
        .flatMap(([, v]) => [v].flat())
        .filter((v): v is string => typeof v === "string");
      if (
        c.kind !== "deleted" &&
        refs.some((r) => isGone(r, deleted) || isCut(r, deleted))
      ) {
        return [];
      }
      return [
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
      ];
    });
    const apptActs: Act[] = [];
    const lastOf = new Map<string, AppointmentEvent>();
    for (const e of rowsOf(APPOINTMENT_EVENTS, AppointmentEvent).filter(
      (x) =>
        !(x.observations ?? x.messages ?? []).every(
          (r) => isGone(r, deleted) || isCut(r, deleted)
        )
    )) {
      const last = lastOf.get(e.appointment);
      lastOf.set(e.appointment, e);
      if (e.op === "refused" && last?.op === "restored" && last.at === e.at) {
        apptActs.splice(
          apptActs.findLastIndex(
            (a) => a.ref === e.appointment && a.at === e.at
          ),
          1
        );
        continue;
      }
      const [act, allowedBy] = APPT_ACTS[e.op];
      apptActs.push({
        act,
        allowedBy,
        at: e.at,
        ref: e.appointment,
        what: "an appointment no longer ahead",
      });
    }
    const agent = rowsOf(AGENT_ACTS, AgentAct).flatMap((a) => {
      const t = db
        .query<
          {
            agent: string;
            assignment: string;
            matter: string | null;
            name: string | null;
            said: string | null;
          },
          [string, string]
        >(
          "select t.agent_id as agent, t.assignment_id as assignment, s.matter_id as matter, g.name, s.said from turn t join assignment s on s.id = t.assignment_id join agent g on g.id = t.agent_id where t.session = ? and t.started_at <= ? and cause not in ('compaction', 'continued_on_mac') order by t.id desc limit 1"
        )
        .get(a.session, a.at);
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
    const limit = q.limit ?? 50;
    const all = [
      ...ledger,
      ...instructions,
      ...cards,
      ...ownerChanges,
      ...corrections,
      ...apptActs,
      ...agent,
    ]
      .filter(
        (a) =>
          (!(typeof q.before === "string" && q.before.length > 0) ||
            a.at < q.before) &&
          !isGone(a.ref, deleted)
      )
      .sort((a, b) => b.at.localeCompare(a.at));
    return { acts: all.slice(0, limit), more: all.length > limit };
  } finally {
    db.close();
  }
}

test("paginated readActionLog matches the whole-history oracle across all 7 sources, ties, overrides and deletions", async (): Promise<void> => {
  setSettings({ desk: { defaultRuntime: "claude", runtimes: { claude: {} } } });
  mkdirSync(dirname(DESK_STORE), { recursive: true });
  const db = new Database(DESK_STORE, { create: true, strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into agent (id, name, brief, runtime, folder, status, created_at) values ('agt_0a', 'Garden', '', 'claude', '', 'active', ''), ('agt_0b', null, '', 'claude', '', 'active', '')"
  );
  db.run(
    "insert into assignment (id, said, matter_id, agent_id, opened_at, opened_by, notes_path, wait_until) values ('asg_1', 'fix gate', null, 'agt_0a', '', 'owner', '', ''), ('asg_2', null, 'mat_9', 'agt_0b', '', 'owner', '', ''), ('asg_3', 'kept', null, 'agt_0a', '', 'owner', '', '')"
  );
  db.run(
    "insert into turn (agent_id, assignment_id, session, started_at, cause) values ('agt_0a', 'asg_1', 's1', '2026-12-01T00:00:00.000Z', 'start'), ('agt_0a', 'asg_3', 's1', '2026-12-01T00:10:00.000Z', 'start'), ('agt_0b', 'asg_2', 's2', '2026-12-01T00:00:00.000Z', 'start')"
  );
  db.run(
    "insert into agent_change (ask, agent_id, error, applied_at) values ('entry_000000000002', 'agt_0a', null, '2026-12-01T00:05:00.000Z'), ('entry_000000000003', null, 'busy', '2026-12-01T00:06:00.000Z')"
  );
  db.close();

  const tie = "2026-12-01T00:15:00.000Z";
  appendJsonl(LEDGER, LedgerEntry, [
    action({
      at: "2026-12-01T00:01:00.000Z",
      id: hexId("entry", 1),
      why: "first todo",
    }),
    askChange("2026-12-01T00:05:00.000Z", hexId("entry", 2), "agt_0a"),
    askChange("2026-12-01T00:06:00.000Z", hexId("entry", 3), "agt_0b"),
    askChange(tie, hexId("entry", 4), "agt_0c"),
    action({ at: tie, id: hexId("entry", 5), why: "second at tie" }),
    action({
      at: "2026-12-01T00:18:00.000Z",
      id: hexId("entry", 6),
      result: "failed",
    }),
  ]);
  appendJsonl(INSTRUCTIONS, OwnerInstruction, [
    {
      at: "2026-12-01T00:02:00.000Z",
      id: hexId("ins", 1),
      said: "keep it short",
      schemaVersion: 1,
      scope: "all",
      text: "Short",
    },
    {
      at: tie,
      effect: "quiet",
      id: hexId("ins", 2),
      replaces: hexId("ins", 1),
      said: "be quiet",
      schemaVersion: 1,
      scope: "all",
      text: "Quiet",
      via: "tap",
    },
    {
      at: tie,
      id: hexId("ins", 3),
      said: "second rule at tie",
      schemaVersion: 1,
      scope: "all",
      text: "Second",
    },
  ]);
  appendJsonl(OWNER_CHANGES, OwnerChange, [
    {
      act: "setting",
      allowedBy: "his tap",
      at: "2026-12-01T00:03:00.000Z",
      ref: "budget.monthlyUsd",
      schemaVersion: 1,
      what: "budget set to 30",
    },
    {
      act: "directory",
      allowedBy: "his words",
      at: tie,
      ref: "truth/people.yaml",
      schemaVersion: 1,
      what: "updated Kit",
    },
  ]);
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-12-01T00:04:00.000Z",
      kind: "outdated",
      note: "done already",
      observations: [hexId("obs", 1)],
      schemaVersion: 1,
    },
    {
      at: tie,
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["mat_9"],
      said: "drop mat 9",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  appendJsonl(FACT_CHECKS, FactCheck, [
    {
      at: "2026-12-01T00:00:30.000Z",
      date: "2026-12-01",
      endedBy: hexId("obs", 99),
      group: "person:kit",
      kind: "plan",
      ref: hexId("obs", 10),
      schemaVersion: 1,
      source: "whatsapp",
      text: "Life thinks this is done",
      units: [hexId("unit", 1)],
    },
  ]);
  appendJsonl(FACT_CHECK_ANSWERS, FactCheckAnswer, [
    {
      answer: "false",
      at: "2026-12-01T00:07:00.000Z",
      note: "wrong",
      ref: hexId("obs", 11),
      schemaVersion: 1,
    },
    // Overridden by undo: must disappear from the action log.
    {
      answer: null,
      at: "2026-12-01T00:08:00.000Z",
      ref: hexId("obs", 11),
      schemaVersion: 1,
    },
    // Ending check answered true -> outdated correction.
    {
      answer: "true",
      at: "2026-12-01T00:09:00.000Z",
      note: "yes finished",
      ref: hexId("obs", 10),
      schemaVersion: 1,
    },
  ]);
  const apptBase = {
    appointment: hexId("apt", 1),
    calendar: "cal",
    event: "ev1",
    observations: [hexId("obs", 20)],
    schemaVersion: 1 as const,
  };
  appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, [
    { ...apptBase, at: "2026-12-01T00:11:00.000Z", op: "created" },
    { ...apptBase, at: tie, op: "restored" },
    {
      ...apptBase,
      appointment: hexId("apt", 2),
      at: tie,
      event: "ev2",
      op: "created",
    },
    { ...apptBase, at: tie, op: "refused" },
  ]);
  appendJsonl(AGENT_ACTS, AgentAct, [
    agentActRow("2026-12-01T00:04:30.000Z", "s1", "Write", "a.ts"),
    agentActRow("2026-12-01T00:12:00.000Z", "s2", "Write", "b.ts"),
    agentActRow(tie, "s1", "Bash", "git status"),
    agentActRow(tie, "s1", "Write", "c.ts"),
    agentActRow("2026-12-01T00:16:00.000Z", "missing", "Bash", "x"),
  ]);

  const card1 = await requestDecision("planner", {
    ...cardOpts("yes", "Run it"),
    question: "Run scraper?",
    title: "Scraper",
  });
  await answerAgentQuestion(card1.id, ["yes"]);
  appendJsonl(DECISIONS, Ran, [
    {
      at: "2026-12-01T00:13:00.000Z",
      id: card1.id,
      kind: "ran",
      runId: "run_1",
      schemaVersion: DECISIONS_VERSION,
    },
  ]);
  const card2 = await requestDecision("planner", {
    ...cardOpts("add", "Add"),
    question: "Add event?",
    title: "Lunch",
  });
  await answerAgentQuestion(card2.id, ["add"]);
  appendJsonl(DECISIONS, Added, [
    {
      at: "2026-12-01T00:14:00.000Z",
      eventId: "cal_1",
      id: card2.id,
      kind: "added",
      schemaVersion: DECISIONS_VERSION,
    },
  ]);
  // Undone card must produce no act.
  const card3 = await requestDecision("planner", {
    ...cardOpts("send", "Send"),
    question: "Send?",
    title: "Undone",
  });
  await answerAgentQuestion(card3.id, ["send"]);
  appendJsonl(DECISIONS, Sent, [
    {
      at: "2026-12-01T00:14:30.000Z",
      eventId: "msg_1",
      id: card3.id,
      kind: "sent",
      schemaVersion: DECISIONS_VERSION,
    },
  ]);
  appendJsonl(DECISIONS, AnswerWithdrawn, [
    {
      at: "2026-12-01T00:14:40.000Z",
      id: card3.id,
      kind: "answer-withdrawn",
      schemaVersion: DECISIONS_VERSION,
      unsent: "msg_1",
    },
  ]);

  const deleted = deletionsOf(
    readCorrections().filter((c) => c.kind === "deleted")
  );
  const fullRef = referenceActionLog({ limit: 500 }, deleted);
  expect(readActionLog({ limit: 500 }, deleted)).toStrictEqual(fullRef);
  expect(readActionLog({ limit: 0 }, deleted)).toStrictEqual({
    acts: [],
    more: true,
  });

  // Walk page by page with `before` and confirm exact parity at every step.
  const distinctInstants = [...new Set(fullRef.acts.map((a) => a.at))];
  for (const before of [undefined, ...distinctInstants]) {
    for (const limit of [1, 4, 10]) {
      expect(readActionLog({ before, limit }, deleted)).toStrictEqual(
        referenceActionLog({ before, limit }, deleted)
      );
    }
  }
});

// Regression case: action-log-bounded-cursor-and-turn-join
test("action-log-bounded-cursor-and-turn-join: readActionLog({ limit: 50 }) keeps rows parsed and SQLite queries flat as history grows 10x", async (): Promise<void> => {
  setSettings({ desk: { defaultRuntime: "claude", runtimes: { claude: {} } } });

  const seedAndMeasure = async (perSource: number) => {
    clear();
    mkdirSync(dirname(DESK_STORE), { recursive: true });
    const db = new Database(DESK_STORE, { create: true, strict: true });
    db.run(SCHEMA);
    db.run(
      "insert into agent (id, name, brief, runtime, folder, status, created_at) values ('agt_0a', 'Garden', '', 'claude', '', 'active', '')"
    );
    db.run(
      "insert into assignment (id, said, matter_id, agent_id, opened_at, opened_by, notes_path, wait_until) values ('asg_1', 'maintain garden', null, 'agt_0a', '', 'owner', '', '')"
    );
    const baseMs = Date.parse("2026-01-01T00:00:00.000Z");
    const insertTurn = db.query(
      "insert into turn (agent_id, assignment_id, session, started_at, cause) values ('agt_0a', 'asg_1', ?, ?, 'start')"
    );
    const insertChange = db.query(
      "insert into agent_change (ask, agent_id, error, applied_at) values (?, 'agt_0a', null, ?)"
    );
    const ledgerRows: LedgerEntry[] = [];
    const instructionRows: OwnerInstruction[] = [];
    const ownerChangeRows: OwnerChange[] = [];
    const correctionRows: Correction[] = [];
    const appointmentRows: AppointmentEvent[] = [];
    const agentActRows: AgentAct[] = [];

    db.transaction(() => {
      for (let i = 0; i < perSource; i += 1) {
        const t = i * ROW_STRIDE;
        const entryId = hexId("entry", i + 1);
        const ledgerAt = isoAt(baseMs, t);
        if (i % 5 === 0) {
          insertChange.run(entryId, ledgerAt);
          ledgerRows.push(askChange(ledgerAt, entryId, "agt_0a"));
        } else {
          ledgerRows.push(
            action({ at: ledgerAt, id: entryId, why: `todo ${i}` })
          );
        }
        instructionRows.push({
          at: isoAt(baseMs, t + 1),
          id: hexId("ins", i + 1),
          said: `rule ${i}`,
          schemaVersion: 1,
          scope: "all",
          text: `Rule ${i}`,
        });
        ownerChangeRows.push({
          act: "setting",
          allowedBy: "his tap",
          at: isoAt(baseMs, t + 2),
          ref: `setting.${i}`,
          schemaVersion: 1,
          what: `changed ${i}`,
        });
        correctionRows.push({
          at: isoAt(baseMs, t + SOURCE_OFFSETS.correction),
          kind: "outdated",
          note: `note ${i}`,
          observations: [hexId("obs", i + 1)],
          schemaVersion: 1,
        });
        appointmentRows.push({
          appointment: hexId("apt", i + 1),
          at: isoAt(baseMs, t + SOURCE_OFFSETS.appointment),
          calendar: "cal",
          event: `ev_${i}`,
          observations: [hexId("obs", i + 1)],
          op: "created",
          schemaVersion: 1,
        });
        const session = `s_${i % AGENT_SESSIONS}`;
        const turnAt = isoAt(baseMs, t + SOURCE_OFFSETS.turn);
        insertTurn.run(session, turnAt);
        agentActRows.push(
          agentActRow(
            isoAt(baseMs, t + SOURCE_OFFSETS.agent),
            session,
            "Write",
            `file_${i}.ts`
          )
        );
      }
    })();
    db.close();

    appendJsonl(LEDGER, LedgerEntry, ledgerRows);
    appendJsonl(INSTRUCTIONS, OwnerInstruction, instructionRows);
    appendJsonl(OWNER_CHANGES, OwnerChange, ownerChangeRows);
    appendJsonl(CORRECTIONS, Correction, correctionRows);
    appendJsonl(APPOINTMENT_EVENTS, AppointmentEvent, appointmentRows);
    appendJsonl(AGENT_ACTS, AgentAct, agentActRows);

    // Seed fixed-size state folds (cards + fact-check answers) so all 7 sources are active.
    const card = await requestDecision("planner", {
      ...cardOpts("run", "Run"),
      question: "Run?",
      title: "Job",
    });
    await answerAgentQuestion(card.id, ["run"]);
    appendJsonl(DECISIONS, Ran, [
      {
        at: isoAt(baseMs, perSource * ROW_STRIDE - 1),
        id: card.id,
        kind: "ran",
        runId: "run_seed",
        schemaVersion: DECISIONS_VERSION,
      },
    ]);
    appendJsonl(FACT_CHECK_ANSWERS, FactCheckAnswer, [
      {
        answer: "outdated",
        at: isoAt(baseMs, perSource * ROW_STRIDE - 2),
        note: "old",
        ref: hexId("obs", perSource * ROW_STRIDE),
        schemaVersion: 1,
      },
    ]);

    const deleted = deletionsOf([]);

    // Measure a cold readActionLog({ limit: PAGE_SIZE }) BEFORE running the whole-history oracle.
    let parsedRows = 0;
    const origParse = JSON.parse;
    const parseSpy = spyOn(JSON, "parse").mockImplementation((...args) => {
      parsedRows += 1;
      return origParse(...args);
    });
    let result!: ReturnType<typeof readActionLog>;
    let queries: ReturnType<typeof explainedOf>;
    try {
      queries = explainedOf(() => {
        result = readActionLog({ limit: PAGE_SIZE }, deleted);
      }, "readActionLog");
    } finally {
      parseSpy.mockRestore();
    }

    const expected = referenceActionLog({ limit: PAGE_SIZE }, deleted);
    expect(result).toStrictEqual(expected);
    expect(result.acts).toHaveLength(PAGE_SIZE);
    expect(result.more).toBe(true);
    const domainQueries = queries.filter((q) => DOMAIN_QUERY.test(q.sql));
    expect(
      queryProblemsOf(domainQueries, [
        "event",
        "turn",
        "session",
        "thread_entry",
      ])
    ).toStrictEqual({});
    return {
      domainQueries: domainQueries.length,
      parsedRows,
      totalQueries: queries.length,
    };
  };

  const small = await seedAndMeasure(BASE_HISTORY_ROWS);
  const large = await seedAndMeasure(BASE_HISTORY_ROWS * HISTORY_GROWTH);

  // 10x more history (12,000+ JSONL rows and 2,000 turns vs 1,200 rows and 200 turns):
  // rows parsed and SQLite queries stay flat and bounded.
  expect(large.parsedRows).toBeLessThanOrEqual(small.parsedRows);
  expect(large.parsedRows).toBeLessThan(400);
  expect(large.totalQueries).toBeLessThanOrEqual(small.totalQueries);
  expect(small.domainQueries).toBe(2);
  expect(large.domainQueries).toBe(2);
});

const actionReaderSpies = async () => {
  const [cards, checks] = await Promise.all([
    import("../../memory/decisions/card-acts"),
    import("../../memory/index/answered-checks"),
  ]);
  return {
    cards: spyOn(cards, "readCardActs"),
    checks: spyOn(checks, "readAnsweredCorrectionsPage"),
    deleted: { ...deletionsOf([]), refs: new Set(["obs_00000000ab01"]) },
  };
};

test("action-log-window: one owner-reader page per source includes an over-fetch row and filters hidden answers before the limit", async (): Promise<void> => {
  const readers = await actionReaderSpies();
  const query = { before: "2026-12-01T00:15:00.000Z", limit: PAGE_SIZE };
  try {
    readActionLog(query, readers.deleted);
    expect({
      cards: readers.cards.mock.calls.map(([q]) => q),
      checks: readers.checks.mock.calls.map(([q]) => q),
    }).toStrictEqual({
      cards: [{ ...query, limit: PAGE_SIZE + 1 }],
      checks: [{ ...query, limit: PAGE_SIZE + 1, keep: expect.any(Function) }],
    });
    const keep = readers.checks.mock.calls[0]?.[0].keep;
    expect([
      keep?.({
        at: query.before,
        kind: "wrong",
        observations: ["obs_00000000ab01"],
        schemaVersion: 1,
      }),
      keep?.({
        at: query.before,
        kind: "wrong",
        observations: ["obs_00000000ab02"],
        schemaVersion: 1,
      }),
    ]).toStrictEqual([false, true]);
  } finally {
    readers.cards.mockRestore();
    readers.checks.mockRestore();
  }
});
