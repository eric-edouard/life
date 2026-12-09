import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openWritable } from "../../core/sqlite";
import { isOldShape } from "../../desk-store/desk-shape";
import { appendMatterEvent } from "../../memory/matters/matter-events";
import { openDesk } from "./desk-writes";
import {
  askToldStep,
  runStoreSteps,
  runtimeProfilesStep,
  type StoreStep,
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

test("the runtime-profiles step binds an anchor-only assignment to its step's matter and drops the project fields", () => {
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
  db.run(
    "insert into agent (id, brief, runtime, folder, status, role, created_at) values ('agt_a', 'b', 'fake', '/', 'active', 'personal', ?), ('agt_b', 'b', 'fake', '/', 'active', null, ?)",
    [at, at]
  );
  for (const [id, agent, anchor] of [
    ["asg_mapped", "agt_a", "msg:gmail|d202"],
    ["asg_unmapped", "agt_b", "obs_00000000d299"],
    ["asg_intention", "agt_b", "ins_00000000d201"],
  ] as const) {
    db.run(
      "insert into assignment (id, agent_id, opened_at, opened_by, notes_path, wait_until) values (?, ?, ?, 'desk', '', ?)",
      [id, agent, at, at]
    );
    db.run(
      "insert into anchor (assignment_id, step, added_at) values (?, ?, ?)",
      [id, anchor, at]
    );
  }
  expect(isOldShape(db)).toBe(true);
  db.close();
  runStoreSteps(path, dir, [runtimeProfilesStep(log)]);
  const after = openWritable(path, 5000, { strict: true });
  expect(isOldShape(after)).toBe(false);
  expect(after.query("select id, role from agent order by id").all()).toEqual([
    { id: "agt_a", role: null },
    { id: "agt_b", role: null },
  ]);
  expect(
    after
      .query("select 1 from sqlite_master where name = 'project_handoff'")
      .get()
  ).toBeNull();
  expect(
    after
      .query(
        "select s.id, s.matter_id, (select group_concat(step) from anchor where assignment_id = s.id) anchors from assignment s order by s.id"
      )
      .all()
  ).toEqual([
    { anchors: "ins_00000000d201", id: "asg_intention", matter_id: null },
    { anchors: null, id: "asg_mapped", matter_id: matter },
    { anchors: "obs_00000000d299", id: "asg_unmapped", matter_id: null },
  ]);
  expect(
    after.query("select matter_id, agent_id, lease from matter_work").all()
  ).toEqual([{ agent_id: "agt_a", lease: "idle", matter_id: matter }]);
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
