import type { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWritable } from "../../core/sqlite";
import { isOldShape } from "../../desk-store/desk-shape";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import { openDesk, queue } from "./desk-writes";
import type { StoreStep } from "./store-step";
import {
  askToldStep,
  deskAnchorsStep,
  runStoreSteps,
  UNMAPPED_OUTCOME,
} from "./store-step";

// A made-up registry over a fresh store in a temp folder, never his.

const COPY_OF_FIRST = /^desk-before-first-.*\.sqlite$/;
const COPY_OF_SECOND = /^desk-before-second-.*\.sqlite$/;
const COPY_BEFORE_ASK_TOLD = /^desk-before-2026-12-09-ask-told-.*\.sqlite$/;
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "life-store-step-"));
  dirs.push(dir);
  const path = join(dir, "desk.sqlite");
  openDesk(path).close();
  return { dir, path };
}

const hasNote = (db: Parameters<StoreStep["isBefore"]>[0], note: string) =>
  db.query("select 1 from cursor where name = ?").get(note) !== null;

/** A step that writes its note once, in its transaction; after `ran` when given. */
const step = (id: string, ran: string[], after?: string): StoreStep => ({
  change: (db) => {
    if (after && !hasNote(db, after)) {
      throw new Error(`${after} has not run`);
    }
    ran.push(id);
    db.run("insert into cursor (name, value) values (?, 'done')", [id]);
  },
  id,
  isBefore: (db) => !hasNote(db, id),
});

test("store steps run in order, each behind its own copy, and skip once done", () => {
  const { dir, path } = fresh();
  const ran: string[] = [];
  const steps = [step("first", ran), step("second", ran, "first")];
  runStoreSteps(path, dir, steps);
  runStoreSteps(path, dir, steps);
  expect(ran).toEqual(["first", "second"]);
  expect(
    readdirSync(dir)
      .filter((f) => f.startsWith("desk-before-"))
      .sort()
  ).toEqual([
    expect.stringMatching(COPY_OF_FIRST),
    expect.stringMatching(COPY_OF_SECOND),
  ]);
});

test("a store step that throws rolls back and throws its id, before any later step", () => {
  const { dir, path } = fresh();
  const ran: string[] = [];
  const failing: StoreStep = {
    change: (db) => {
      db.run("insert into cursor (name, value) values ('half', 'written')");
      throw new Error("made-up failure");
    },
    id: "failing",
    isBefore: () => true,
  };
  expect(() => runStoreSteps(path, dir, [failing, step("later", ran)])).toThrow(
    "store step failing: made-up failure"
  );
  expect(ran).toEqual([]);
  const store = openWritable(path, 5000, { strict: true });
  expect(store.query("select name from cursor").all()).toEqual([]);
  store.close();
});

test("the old shape is derived from the schema: a column gone is old, a table gone is not", () => {
  const { path } = fresh();
  const db = openWritable(path, 5000, { strict: true });
  expect(isOldShape(db)).toBe(false);
  db.run("drop table life_work_follow");
  expect(isOldShape(db)).toBe(false);
  db.run("alter table quiet_line drop column eta");
  expect(isOldShape(db)).toBe(true);
  db.close();
  expect(() => openDesk(path)).toThrow("not migrated");
});

/** No active or stopped agent is left holding no open assignment (`endWhenIdle`'s invariant), after a step. */
function expectNoAgentWithoutWork(db: Database) {
  expect(
    db
      .query(
        "select id from agent a where status in ('active', 'stopped') and not exists (select 1 from assignment s where s.agent_id = a.id and s.closed_at is null)"
      )
      .all()
  ).toEqual([]);
}

test("the desk-anchors step binds a mapped assignment, closes an unmapped one, keeps intentions, and runs once", async () => {
  const { dir, path } = fresh();
  const log = join(dir, "matter-log.jsonl");
  const matter = "matter_00000000d201";
  const at = "2026-12-01T09:00:00.000Z";
  for (const e of [
    {
      at,
      goal: "The deposit is returned",
      kind: "opened",
      origin: "inferred",
      people: [],
      primary: { at, ref: "msg:gmail|d201" },
      projects: [],
    },
    {
      at,
      kind: "step",
      owes: "owner",
      refs: [{ at, ref: "msg:gmail|d202" }],
      stepKind: "todo_item",
      text: "Ask for the deposit",
    },
  ]) {
    expect(
      appendMatterEvent(
        { by: "code", matterId: matter, ...e } as Parameters<
          typeof appendMatterEvent
        >[0],
        { file: log }
      ).refused
    ).toBeUndefined();
  }
  const db = openWritable(path, 5000, { strict: true });
  db.run("alter table agent add column project text");
  db.run("create index agent_by_project on agent (project)");
  db.run("create table project_handoff (project text primary key)");
  db.run("create table answerer_event (id integer primary key)");
  db.run("alter table thread_entry drop column told");
  db.run("alter table assignment add column plan_done integer");
  db.run("alter table assignment add column plan_total integer");
  db.run("alter table assignment add column plan_now text");
  db.run(
    "insert into agent (id, brief, runtime, folder, status, role, created_at) values ('agt_a', 'b', 'fake', '/', 'active', 'personal', ?1), ('agt_b', 'b', 'fake', '/', 'active', null, ?1), ('agt_c', 'b', 'fake', '/', 'stopped', null, ?1), ('agt_d', 'b', 'fake', '/', 'stopped', null, ?1), ('agt_e', 'b', 'fake', '/', 'active', null, ?1)",
    [at]
  );
  for (const [id, agent, anchors] of [
    ["asg_mapped", "agt_a", ["msg:gmail|d202"]],
    ["asg_unmapped", "agt_b", ["obs_00000000d299"]],
    ["asg_stopped", "agt_c", ["obs_00000000d298"]],
    ["asg_stopped_left", "agt_d", ["obs_00000000d296"]],
    ["asg_stopped_kept", "agt_d", ["ins_00000000d202"]],
    ["asg_intention", "agt_e", ["ins_00000000d201", "obs_00000000d297"]],
  ] as const) {
    db.run(
      "insert into assignment (id, agent_id, opened_at, opened_by, notes_path, wait_until) values (?, ?, ?, 'desk', '', ?)",
      [id, agent, at, at]
    );
    for (const anchor of anchors) {
      db.run(
        "insert into anchor (assignment_id, step, added_at) values (?, ?, ?)",
        [id, anchor, at]
      );
    }
  }
  // An open turn on the unmapped one; a settled event and a queued one, each handed to an ended turn.
  db.run(
    "insert into turn (id, agent_id, assignment_id, cause, started_at, begun_at, ended_at, outcome) values (1, 'agt_b', 'asg_unmapped', 'event', ?1, ?1, null, null), (2, 'agt_a', 'asg_mapped', 'event', ?1, ?1, ?1, 'waited'), (3, 'agt_e', 'asg_intention', 'event', ?1, ?1, ?1, 'failed')",
    [at]
  );
  db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at, consumed_at) values ('asg_mapped', 'evt_settled', 'message.received', '{}', ?1, ?1), ('asg_intention', 'evt_queued', 'message.received', '{}', ?1, null)",
    [at]
  );
  db.run(
    "insert into turn_input (turn_id, source, ref, handed_at, applied_at) values (2, 'event', ?1, ?2, ?2), (3, 'event', ?3, ?2, ?2)",
    [`evt_settled@${at}`, at, `evt_queued@${at}`]
  );
  expect(isOldShape(db)).toBe(true);
  db.close();
  runStoreSteps(path, dir, [deskAnchorsStep(log)]);
  runStoreSteps(path, dir, [deskAnchorsStep(log)]);
  expect(
    readdirSync(dir).filter((f) =>
      f.startsWith("desk-before-2026-12-09-desk-anchors-")
    )
  ).toHaveLength(1);
  const after = openWritable(path, 5000, { strict: true });
  expect(isOldShape(after)).toBe(false);
  expect(
    after.query("select id, role, status from agent order by id").all()
  ).toEqual([
    { id: "agt_a", role: null, status: "active" },
    { id: "agt_b", role: null, status: "ended" },
    // A stopped agent left with no open assignment ends; one that keeps another stays stopped.
    { id: "agt_c", role: null, status: "ended" },
    { id: "agt_d", role: null, status: "stopped" },
    { id: "agt_e", role: null, status: "active" },
  ]);
  expect(
    after
      .query(
        "select name from pragma_table_info('assignment') where name like 'plan\\_%' escape '\\'"
      )
      .all()
  ).toEqual([]);
  for (const table of ["project_handoff", "answerer_event"]) {
    expect(
      after.query("select 1 from sqlite_master where name = ?").get(table)
    ).toBeNull();
  }
  expect(
    after
      .query(
        "select s.id, s.matter_id, s.closed_at is not null as closed, s.outcome, (select group_concat(step) from anchor where assignment_id = s.id) anchors from assignment s order by s.id"
      )
      .all()
  ).toEqual([
    {
      anchors: "ins_00000000d201",
      closed: 0,
      id: "asg_intention",
      matter_id: null,
      outcome: null,
    },
    {
      anchors: null,
      closed: 0,
      id: "asg_mapped",
      matter_id: matter,
      outcome: null,
    },
    {
      anchors: null,
      closed: 1,
      id: "asg_stopped",
      matter_id: null,
      outcome: UNMAPPED_OUTCOME,
    },
    {
      anchors: "ins_00000000d202",
      closed: 0,
      id: "asg_stopped_kept",
      matter_id: null,
      outcome: null,
    },
    {
      anchors: null,
      closed: 1,
      id: "asg_stopped_left",
      matter_id: null,
      outcome: UNMAPPED_OUTCOME,
    },
    {
      anchors: null,
      closed: 1,
      id: "asg_unmapped",
      matter_id: null,
      outcome: UNMAPPED_OUTCOME,
    },
  ]);
  expect(
    after.query("select matter_id, agent_id, lease from matter_work").all()
  ).toEqual([{ agent_id: "agt_a", lease: "idle", matter_id: matter }]);
  expectNoAgentWithoutWork(after);
  expect(
    after.query("select turn_id, ref from turn_input order by turn_id").all()
  ).toEqual([{ ref: `evt_queued@${at}`, turn_id: 3 }]);
  // The closed one's open turn is cut: nothing resumes it, and nothing more is queued for it.
  await endLostTurns({ db: after, runtimes: {} });
  expect(after.query("select outcome from turn where id = 1").get()).toEqual({
    outcome: "cut",
  });
  queue(after, "message.received", [
    { assignment: "asg_unmapped", eventId: "evt_late", payload: {} },
  ]);
  expect(
    after.query("select 1 from event where event_id = 'evt_late'").get()
  ).toBeNull();
  after.close();
});

test("ask-told-store-step: a stored ask.spoken event is old-shape until the step names it ask.told, payload and all kept", () => {
  const { dir, path } = fresh();
  const db = openWritable(path, 5000, { strict: true });
  for (const [id, name] of [
    ["ask_t1", "ask.spoken"],
    ["ask_t2", "message.received"],
  ] as const) {
    db.run(
      "insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_t', ?, ?, '{\"ask\":\"ask_t1\"}', '2026-12-01T09:00:00.000Z')",
      [id, name]
    );
  }
  expect(isOldShape(db)).toBe(true);
  db.close();
  expect(() => openDesk(path)).toThrow("not migrated");
  runStoreSteps(path, dir, [askToldStep]);
  const rows = () => {
    const after = openWritable(path, 5000, { strict: true });
    try {
      expect(isOldShape(after)).toBe(false);
      return after
        .query("select event_id, name, payload from event order by event_id")
        .all();
    } finally {
      after.close();
    }
  };
  const renamed = [
    { event_id: "ask_t1", name: "ask.told", payload: '{"ask":"ask_t1"}' },
    {
      event_id: "ask_t2",
      name: "message.received",
      payload: '{"ask":"ask_t1"}',
    },
  ];
  expect(rows()).toEqual(renamed);
  // A second run finds nothing to rename: no second copy, the rows as they were.
  runStoreSteps(path, dir, [askToldStep]);
  expect(rows()).toEqual(renamed);
  expect(
    readdirSync(dir).filter((f) => COPY_BEFORE_ASK_TOLD.test(f))
  ).toHaveLength(1);
});
