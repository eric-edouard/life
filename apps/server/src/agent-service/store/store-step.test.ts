import { Database } from "bun:sqlite";
import { afterEach, describe, expect, it, test } from "bun:test";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { copyFile, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import {
  isOldShape,
  NOT_MIGRATED,
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import {
  assignmentSpendOf,
  matterDirectTurnsOf,
  spendStampOf,
  turnsEndedIn,
} from "../../agent-service-reads/agent-service-turn-reads";
import { openWritable } from "../../core/sqlite";
import { appendMatterEvent } from "../../memory/matters/matter-writer";
import { endLostTurns } from "../agent-turns/recover-agent-turns";
import { openAgentServiceStore, queue, writing } from "./agent-service-writes";
import { repointAssignmentToMatter } from "./agent-session-writes";
import type { StoreStep } from "./store-step";
import {
  agentServiceAnchorsStep,
  askToldStep,
  runStoreSteps,
  STORE_STEPS,
  schemaCompleteStep,
  storeIndexesStep,
  turnMatterStep,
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
  openAgentServiceStore(path).close();
  return { dir, path };
}

/** A fresh store put back to `version` (0: unstamped), for steps written in a test. */
const freshAt = (version: number): { dir: string; path: string } => {
  const f = fresh();
  stamp(f.path, version);
  return f;
};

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
  const { dir, path } = freshAt(0);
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
  const { dir, path } = freshAt(0);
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
  expect(storeVersionOf(store)).toBe(0);
  store.close();
});

describe("the old shape", () => {
  it("a column gone is old; a table SCHEMA lacks is ignored; a table of SCHEMA gone is old to openAgentServiceStore only", () => {
    const { path } = fresh();
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run("create table retired_one (x text)");
    const withRetired = isOldShape(db);
    db.run("drop table life_work_follow");
    const shapes = [withRetired, isOldShape(db), isOldShape(db, true)];
    db.run("alter table quiet_line drop column eta");
    shapes.push(isOldShape(db));
    db.close();
    expect(shapes).toStrictEqual([false, false, true, true]);
  });

  it("openAgentServiceStore refuses a store below the last step's version, and opens it once stamped", () => {
    const { path } = fresh();
    stamp(path, STORE_VERSION - 1);
    const below = isRefused(path);
    stamp(path, STORE_VERSION);
    expect([below, isRefused(path)]).toStrictEqual([true, false]);
  });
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
  db.run("pragma user_version = 0");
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
  const steps = [agentServiceAnchorsStep(log), askToldStep, storeIndexesStep];
  runStoreSteps(path, dir, steps);
  runStoreSteps(path, dir, steps);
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
  const { dir, path } = freshAt(1);
  const steps = [agentServiceAnchorsStep(join(dir, "none.jsonl")), askToldStep];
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
  db.close();
  expect(() => openAgentServiceStore(path)).toThrow("not migrated");
  runStoreSteps(path, dir, steps);
  const rows = () => {
    const after = openWritable(path, 5000, { strict: true });
    try {
      expect(storeVersionOf(after)).toBe(2);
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
  runStoreSteps(path, dir, steps);
  expect(rows()).toEqual(renamed);
  expect(
    readdirSync(dir).filter((f) => COPY_BEFORE_ASK_TOLD.test(f))
  ).toHaveLength(1);
});

// The store at each version, built from the frozen version-2 shape (`agent-service/test-support/desk-store-v2.sql`), never from
// `SCHEMA`: a change to `SCHEMA` no step makes shows as a stepped store unlike a fresh one.
const V2_SHAPE = join(import.meta.dir, "../test-support/desk-store-v2.sql");
const AT = "2026-12-01T09:00:00.000Z";
const WAIT_MS = 5000;
const SPACES = /\s+/gu;
const VERSIONS = Array.from(
  { length: STORE_VERSION + 1 },
  (_: unknown, version: number): number => version
);
/** Version 2 put back to version 0: the shape the 9 Dec 2026 steps changed, with a row for each step to map. */
const V0_CHANGES: string[] = [
  "alter table agent add column project text",
  "create index agent_by_project on agent (project)",
  "create table project_handoff (project text primary key)",
  "create table answerer_event (id integer primary key)",
  "alter table thread_entry drop column told",
  "alter table assignment add column plan_done integer",
  "alter table assignment add column plan_total integer",
  "alter table assignment add column plan_now text",
  // #2981's indexes and #2757's table, absent from a store last opened before them (parity audit M1).
  ...[
    "event_pending",
    "event_by_event_id",
    "event_by_name_received",
    "session_by_ref",
    "session_by_agent",
    "turn_by_session",
    "thread_entry_by_deleted",
    "thread_entry_reacted",
  ].map((index: string): string => `drop index if exists ${index}`),
  "drop table if exists role_runtime_seen",
  `insert into agent (id, brief, runtime, folder, status, role, created_at) values ('agt_v', 'b', 'fake', '/', 'active', 'personal', '${AT}')`,
  `insert into assignment (id, agent_id, opened_at, opened_by, notes_path, wait_until) values ('asg_v', 'agt_v', '${AT}', 'owner', '', '${AT}')`,
  `insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_v', 'ask_v', 'ask.spoken', '{}', '${AT}')`,
];
const MAPPED_ROWS = {
  agents: [{ id: "agt_v", role: "none", status: "active" }],
  events: [{ eventId: "ask_v", name: "ask.told" }],
};

interface StoreShape {
  indexes: string[];
  tables: { columns: unknown[]; name: string }[];
}
interface VersionedStore {
  dir: string;
  path: string;
  steps: StoreStep[];
}

/** The steps as `STORE_STEPS` holds them, the first reading a matter log in `dir` that is not there. */
const stepsIn = (dir: string): StoreStep[] => [
  agentServiceAnchorsStep(join(dir, "no-matters.jsonl")),
  askToldStep,
  storeIndexesStep,
  schemaCompleteStep,
  turnMatterStep,
];

const stamp = (path: string, version: number): void => {
  const db = openWritable(path, WAIT_MS, { strict: true });
  db.run(`pragma user_version = ${version}`);
  db.close();
};

/** A store at `version`, stamped or not (0: unstamped either way). */
const storeAt = async (
  version: number,
  isStamped: boolean
): Promise<VersionedStore> => {
  const dir = await mkdtemp(join(tmpdir(), "life-store-version-"));
  dirs.push(dir);
  const path = join(dir, "desk.sqlite");
  const db = openWritable(path, WAIT_MS, { strict: true });
  db.run(`${await Bun.file(V2_SHAPE).text()};\n${V0_CHANGES.join(";\n")};`);
  db.close();
  runStoreSteps(path, dir, stepsIn(dir).slice(0, version));
  if (!isStamped) {
    stamp(path, 0);
  }
  return { dir, path, steps: stepsIn(dir) };
};

/** A store's shape, comparable across ways of making it: each table's columns, and each index's definition. */
const shapeOf = (db: Database): StoreShape => ({
  indexes: db
    .query<{ name: string; sql: string | undefined }, []>(
      "select name, sql from sqlite_master where type = 'index' order by name"
    )
    .all()
    .map(
      ({ name, sql }: { name: string; sql: string | undefined }): string =>
        `${name}: ${(sql ?? "").replace(SPACES, " ")}`
    ),
  tables: db
    .query<{ name: string }, []>(
      "select name from sqlite_master where type = 'table' order by name"
    )
    .all()
    .map(({ name }: { name: string }) => ({
      columns: db
        .query(
          "select name, type, [notnull], dflt_value, pk from pragma_table_info(?) order by name"
        )
        .all(name),
      name,
    })),
});

const FRESH = ((): StoreShape => {
  const db = new Database(":memory:");
  db.run(SCHEMA);
  const shape = shapeOf(db);
  db.close();
  return shape;
})();

/** The store at `path`: its shape, version and the rows the steps map. */
const storeOf = (
  path: string
): { rows: typeof MAPPED_ROWS; shape: StoreShape; version: number } => {
  const db = openWritable(path, WAIT_MS, { strict: true });
  const store = {
    rows: {
      agents: db
        .query<{ id: string; role: string; status: string }, []>(
          "select id, coalesce(role, 'none') as role, status from agent"
        )
        .all(),
      events: db
        .query<{ eventId: string; name: string }, []>(
          "select event_id as eventId, name from event"
        )
        .all(),
    },
    shape: shapeOf(db),
    version: storeVersionOf(db),
  };
  db.close();
  return store;
};

/** The store at `version`, stamped or not, after the helper's step run, and the version `openAgentServiceStore` then opens. */
const steppedFrom = async (
  version: number,
  isStamped: boolean
): Promise<{
  from: string;
  opened: number;
  store: ReturnType<typeof storeOf>;
}> => {
  const { dir, path, steps } = await storeAt(version, isStamped);
  runStoreSteps(path, dir, steps);
  const db = openAgentServiceStore(path);
  const opened = storeVersionOf(db);
  db.close();
  return { from: `${version} ${isStamped}`, opened, store: storeOf(path) };
};

const STAMPINGS = [true, false];

/** How many rows each step's change makes when run again on the stepped store at `path`. */
const changesRunAgain = (path: string, steps: StoreStep[]): number[] => {
  const db = openWritable(path, WAIT_MS, { strict: true });
  const totalChanges = (): number =>
    db.query<{ n: number }, []>("select total_changes() as n").get()?.n ?? 0;
  const changes = steps.map((s: StoreStep): number => {
    const before = totalChanges();
    writing(db, (): void => s.change(db));
    return totalChanges() - before;
  });
  db.close();
  return changes;
};

const copiesIn = async (dir: string): Promise<string[]> =>
  (await readdir(dir)).filter((f: string): boolean =>
    f.startsWith("desk-before-")
  );

const isRefused = (path: string): boolean => {
  try {
    openAgentServiceStore(path).close();
    return false;
  } catch (error) {
    return String(error).includes(NOT_MIGRATED);
  }
};

/** A store at `version` copied over a fresh one, as a restore does: refused until the helper's steps run on it. */
const restoredFrom = async (
  version: number,
  isStamped: boolean
): Promise<{ refused: boolean; shape: StoreShape; version: number }> => {
  const old = await storeAt(version, isStamped);
  const live = fresh();
  await rm(live.path);
  await copyFile(old.path, live.path);
  const refused = isRefused(live.path);
  runStoreSteps(live.path, live.dir, old.steps);
  openAgentServiceStore(live.path).close();
  const { shape, version: now } = storeOf(live.path);
  return { refused, shape, version: now };
};

const LAST_UNSCOPED_VERSION = 4;
const OLD_SPEND = 2.5;
const upgradeWithSpend = async (): Promise<{ dir: string; path: string }> => {
  const { dir, path } = await storeAt(LAST_UNSCOPED_VERSION, true);
  const before = openWritable(path, WAIT_MS, { strict: true });
  before.run(`update assignment set matter_id = 'a' where id = 'asg_v';
    insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, cost_usd, search_usd)
    values (1, 'agt_v', 'asg_v', 'event', '${AT}', '${AT}', 2, 0.5);
    insert into spending_stop_decision (assignment_id, decision_id, turn_id, approve_option, asked_at)
    values ('asg_v', 'old', 1, 'keep_going', '${AT}')`);
  before.close();
  runStoreSteps(path, dir);
  return { dir, path };
};

describe("desk-turn-matter", () => {
  it("backs up the unscoped history before adding the matter column", async () => {
    const { dir } = await upgradeWithSpend();
    const copies = (await copiesIn(dir)).filter((name) =>
      name.startsWith(`desk-before-${turnMatterStep.id}-`)
    );
    expect(copies).toHaveLength(1);
    const backup = new Database(join(dir, copies[0] ?? ""), { readonly: true });
    expect(storeVersionOf(backup)).toBe(LAST_UNSCOPED_VERSION);
    expect(backup.query("select cost_usd from turn").values()).toStrictEqual([
      [2],
    ]);
    backup.close();
  });

  it("keeps the old cap without guessing a matter or granting approval", async () => {
    const { path } = await upgradeWithSpend();
    const db = openAgentServiceStore(path);
    expect(assignmentSpendOf(db, "asg_v").usd).toBe(OLD_SPEND);
    expect(spendStampOf(db, "asg_v").bound).toStrictEqual([]);
    expect(matterDirectTurnsOf(db, "a")).toStrictEqual([]);
    const [turn] = turnsEndedIn(db, AT, "2026-12-02");
    expect(turn?.matter_id).toBeNull();
    expect(turn?.cost_usd).toBe(2);
    db.close();
  });
  it("keeps the upgrade cap on its original assignment matter after another start", async () => {
    const { dir, path } = await upgradeWithSpend();
    const db = openAgentServiceStore(path);
    repointAssignmentToMatter(db, "asg_v", "b");
    db.close();
    runStoreSteps(path, dir);
    const reopened = openAgentServiceStore(path);
    expect(assignmentSpendOf(reopened, "asg_v").usd).toBe(0);
    repointAssignmentToMatter(reopened, "asg_v", "a");
    expect(assignmentSpendOf(reopened, "asg_v").usd).toBe(OLD_SPEND);
    reopened.close();
  });
});
describe("agent service store versions", () => {
  it("case desk-store-steps-from-every-version: a store at any version 0..5 (v0 without #2981's indexes or role_runtime_seen), stamped or not, steps to the fresh shape, its rows mapped once", async () => {
    expect(STORE_STEPS.map((s: StoreStep): string => s.id)).toStrictEqual(
      stepsIn("").map((s: StoreStep): string => s.id)
    );
    const stepped = await Promise.all(
      VERSIONS.flatMap((v: number) =>
        STAMPINGS.map((isStamped: boolean) => steppedFrom(v, isStamped))
      )
    );
    expect(stepped).toStrictEqual(
      VERSIONS.flatMap((v: number) =>
        STAMPINGS.map((isStamped: boolean) => ({
          from: `${v} ${isStamped}`,
          opened: STORE_VERSION,
          store: { rows: MAPPED_ROWS, shape: FRESH, version: STORE_VERSION },
        }))
      )
    );
  });

  it("case desk-store-steps-from-every-version: steps are idempotent: run again, or each change run again, nothing changes", async () => {
    const { dir, path, steps } = await storeAt(0, false);
    runStoreSteps(path, dir, steps);
    const once = storeOf(path);
    const copies = await copiesIn(dir);
    runStoreSteps(path, dir, steps);
    expect({
      changes: changesRunAgain(path, steps),
      copies: await copiesIn(dir),
      store: storeOf(path),
    }).toStrictEqual({
      changes: steps.map((): number => 0),
      copies,
      store: once,
    });
    expect(copies).toHaveLength(STORE_VERSION);
  });
});

describe("agent service store versions: restores and shape fixtures", () => {
  it("case desk-store-steps-from-every-version: a restored older copy is refused until the helper's step run brings it up", async () => {
    expect([
      await restoredFrom(1, true),
      await restoredFrom(0, false),
    ]).toStrictEqual([
      { refused: true, shape: FRESH, version: STORE_VERSION },
      { refused: true, shape: FRESH, version: STORE_VERSION },
    ]);
  });

  it("case desk-store-steps-from-every-version: a step SCHEMA lacks, or SCHEMA with an index no step makes, fails the fresh-equals-stepped comparison", async () => {
    const extra: StoreStep = {
      change: (db: Database): void => {
        db.run("create index test_extra on agent (name)");
      },
      id: "test-extra",
      isBefore: (): boolean => true,
    };
    const stepped = await storeAt(0, false);
    runStoreSteps(stepped.path, stepped.dir, [...stepped.steps, extra]);
    expect(storeOf(stepped.path).shape).not.toStrictEqual(FRESH);
    const unstepped = new Database(":memory:");
    unstepped.run(`${SCHEMA};\ncreate index test_unstepped on agent (name);`);
    expect(shapeOf(unstepped)).not.toStrictEqual(FRESH);
    unstepped.close();
  });
});
