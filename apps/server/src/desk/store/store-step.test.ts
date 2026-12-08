import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { APP_FOLDERS } from "../../core/platform";
import { gitOut } from "../../core/proc";
import {
  agentOf,
  agentWaitOf,
  anchorsOf,
  currentAssignmentOf,
  handedSteps,
  heldByAgents,
} from "../../desk-store/desk-read";
import {
  MOVE_TABLES,
  ONE_AGENT_PER_ROLE,
  SCHEMA,
} from "../../desk-store/desk-schema";
import { isOldShape, NOT_MIGRATED } from "../../desk-store/desk-shape";
import { AgentWait } from "../../records/registered-agent";
import { openDesk } from "./desk-writes";
import {
  stepFallbackModel,
  stepFollowsAndStops,
  stepGithubWaits,
  stepMatterIds,
  stepMoves,
  stepRoleCheck,
  stepRoles,
  stepStore,
  stepTurnInput,
  stepTurnModel,
  stepTurnSearchCost,
} from "./store-step";

// The desk's store step (agents and matters, PR 1) on a made-up store of the old shape: same agents, each wait, anchor,
// event, turn and note found on its assignment, the holds unchanged; run twice; refused, rolled back, or skipped.

const OLD = `
create table agent (id text primary key, brief text not null, runtime text not null, folder text not null, project text, model text, effort text, session text, link text, status text not null, wait_events text not null default '[]', wait_until text, wait_reason text, wait_is_default integer not null default 0, notes text not null default '', created_at text not null, ended_at text, outcome text, why_not_started text, stopped_at text, is_handed_out integer not null default 0, check (status <> 'active' or wait_until is not null));
create table session (agent_id text not null, runtime text not null, ref text not null, link text not null, started_at text not null, ended_at text, why_ended text, context_at_first_call integer);
create table event (agent_id text not null, event_id text not null, name text not null, payload text not null, received_at text not null, handed integer not null default 0, consumed_at text, dropped_at text, unique (agent_id, event_id));
create table turn (id integer primary key, agent_id text not null, session text, cause text not null, started_at text not null, begun_at text, heard_at text, reminded_at text, ended_at text, outcome text, tokens_in integer, tokens_cached integer, tokens_out integer, context_used integer);
create index turn_by_agent on turn (agent_id, id);
create table cursor (name text primary key, value text not null);
create table anchor (agent_id text not null, step text not null, added_at text not null, primary key (agent_id, step));
create index anchor_by_step on anchor (step);
create index event_dropped on event (agent_id, dropped_at) where dropped_at is not null;
`;
const T = "2026-11-18T09:00:00.000Z";
const BACKUP_FILE = /^desk-before-assignments-.*\.sqlite$/;
const ROLES_BACKUP_FILE = /^desk-before-roles-.*\.sqlite$/;
const MATTER_IDS_BACKUP_FILE = /^desk-before-matter-ids-.*\.sqlite$/;
const ROLE_CHECK_BACKUP_FILE = /^desk-before-role-check-.*\.sqlite$/;
const TURN_MODEL_BACKUP_FILE = /^desk-before-turn-model-.*\.sqlite$/;
const FOLLOWS_AND_STOPS_BACKUP_FILE =
  /^desk-before-follows-and-stops-.*\.sqlite$/;
const TURN_SEARCH_COST_BACKUP_FILE =
  /^desk-before-turn-search-cost-.*\.sqlite$/;
const GITHUB_WAITS_BACKUP_FILE = /^desk-before-github-waits-.*\.sqlite$/;
const WAIT = JSON.stringify([{ chat: "Test Ana" }]);

/** A made-up store of the old shape, and an agents repo (a git repo) with the project agents' homes. */
function oldDesk() {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const repo = join(dir, "agents");
  for (const home of ["project-test-house", "personal"]) {
    mkdirSync(join(repo, home), { recursive: true });
  }
  gitOut(repo, ["init", "-q"]);
  gitOut(repo, ["config", "user.email", "test@example.com"]);
  gitOut(repo, ["config", "user.name", "Test"]);
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(OLD);
  const agent = (
    id: string,
    o: Partial<Record<string, string | number | null>>
  ) =>
    db.run(
      "insert into agent (id, brief, runtime, folder, project, status, wait_events, wait_until, wait_reason, notes, created_at, ended_at, outcome, why_not_started, is_handed_out) values (?, 'Test brief', 'fake', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [
        id,
        o.folder ?? dir,
        o.project ?? null,
        o.status ?? "active",
        o.wait_events ?? "[]",
        o.wait_until ?? null,
        o.wait_reason ?? null,
        o.notes ?? "",
        T,
        o.ended_at ?? null,
        o.outcome ?? null,
        o.why_not_started ?? null,
        o.is_handed_out ?? 0,
      ]
    );
  agent("agt_000000000001", {
    notes: "Test notes: the house's people",
    project: "test-house",
    wait_until: "2026-11-19T09:00:00.000Z",
  });
  agent("agt_000000000002", {
    is_handed_out: 1,
    notes: "Test notes: waiting on Ana",
    wait_events: WAIT,
    wait_reason: "Ana's reply",
    wait_until: "2026-11-18T12:00:00.000Z",
  });
  agent("agt_000000000003", {
    ended_at: "2026-11-18T10:00:00.000Z",
    is_handed_out: 1,
    status: "ended",
    why_not_started: "it did not begin",
  });
  agent("agt_000000000004", {
    folder: join(repo, "personal"),
    project: "test-admin",
    status: "stopped",
    wait_until: T,
  });
  for (const [id, step] of [
    ["agt_000000000002", "obs_test_a"],
    ["agt_000000000002", "obs_test_b"],
    ["agt_000000000003", "obs_test_c"],
  ]) {
    db.run("insert into anchor (agent_id, step, added_at) values (?, ?, ?)", [
      id as string,
      step as string,
      T,
    ]);
  }
  db.run(
    "insert into event (agent_id, event_id, name, payload, received_at) values ('agt_000000000002', 'whatsapp:m1', 'message.received', '{}', ?)",
    [T]
  );
  db.run(
    "insert into turn (agent_id, cause, started_at, begun_at, ended_at, outcome) values ('agt_000000000002', 'first turn', ?, ?, ?, 'waited')",
    [T, T, T]
  );
  db.run(
    "insert into session (agent_id, runtime, ref, link, started_at) values ('agt_000000000002', 'fake', 's1', 'l1', ?)",
    [T]
  );
  db.close();
  return { dir, path, repo };
}

/** What the old code's hold rows were, by its own query, in the new names. */
const oldHolds = (path: string) =>
  new Database(path, { readonly: true })
    .query<Record<string, string | number | null>, [string]>(
      "select a.id as agent, a.ended_at as closedAt, a.is_handed_out, a.outcome, a.status, n.step, a.why_not_started as whyNotStarted from anchor n join agent a on a.id = n.agent_id where a.ended_at is null or a.ended_at >= ?1"
    )
    .all("2000-01-01")
    .map(({ is_handed_out, ...h }) => ({
      ...h,
      openedBy: is_handed_out === 1 ? "desk" : "owner",
    }));

test("the step carries every agent to its assignment: waits, anchors, events, turns and notes, the holds unchanged; a second run leaves it be", () => {
  const { dir, path, repo } = oldDesk();
  const holds = oldHolds(path);
  expect(stepStore(path, dir, repo)).toBe("migrated");
  expect(stepStore(path, dir, repo)).toBe("in shape");
  expect(readdirSync(dir).some((f) => f.startsWith("desk-before-"))).toBe(true);
  const db = openDesk(path);
  const count = (t: string) =>
    db.query<{ n: number }, []>(`select count(*) as n from ${t}`).get()?.n;
  expect([
    count("agent"),
    count("assignment"),
    count("anchor"),
    count("event"),
    count("turn"),
    count("session"),
  ]).toEqual([4, 4, 3, 1, 1, 1]);
  // A migrated wait with no reason still reads as a wait an agent can send back to set_wait.
  const noReason = currentAssignmentOf(db, "agt_000000000001");
  const a1 = agentOf(db, "agt_000000000001");
  const { isDefault, ...held } =
    (a1 && noReason && agentWaitOf(a1, noReason)) || {};
  expect(AgentWait.safeParse(held).success).toBe(true);
  const s = currentAssignmentOf(db, "agt_000000000002");
  expect(s).toMatchObject({
    closed_at: null,
    opened_at: T,
    opened_by: "desk",
    wait_events: WAIT,
    wait_reason: "Ana's reply",
    wait_until: "2026-11-18T12:00:00.000Z",
  });
  expect(anchorsOf(db, s?.id ?? "")).toEqual(["obs_test_a", "obs_test_b"]);
  expect(readFileSync(s?.notes_path ?? "", "utf8")).toBe(
    "Test notes: waiting on Ana"
  );
  expect(
    db
      .query(
        "select assignment_id from event union all select assignment_id from turn"
      )
      .all()
  ).toEqual([{ assignment_id: s?.id }, { assignment_id: s?.id }]);
  expect(currentAssignmentOf(db, "agt_000000000003")).toMatchObject({
    closed_at: "2026-11-18T10:00:00.000Z",
    why_not_started: "it did not begin",
  });
  // A stopped agent's assignment stays open, due at its old deadline.
  expect(currentAssignmentOf(db, "agt_000000000004")).toMatchObject({
    closed_at: null,
    wait_until: T,
  });
  expect(heldByAgents(db)).toEqual(
    expect.arrayContaining(holds.map((h) => expect.objectContaining(h)))
  );
  expect(heldByAgents(db)).toHaveLength(holds.length);
  expect(gitOut(repo, ["log", "--format=%s"])).toBe(
    "desk: each agent's notes as its assignment's file"
  );
  db.close();
});

test("a step that fails leaves the old store, refused by openDesk; two failed starts then a success keep one copy and commit only its notes", () => {
  const { dir, path, repo } = oldDesk();
  const unrelated = join(repo, "assignments", "unrelated", "NOTES.md");
  mkdirSync(dirname(unrelated), { recursive: true });
  writeFileSync(unrelated, "Test: someone else's work");
  // Its repo gone for two starts: the notes cannot be committed.
  renameSync(join(repo, ".git"), join(dir, "git-aside"));
  for (const _ of [1, 2]) {
    expect(() => stepStore(path, dir, repo)).toThrow("git add");
    expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  }
  const db = new Database(path, { readonly: true });
  expect(isOldShape(db)).toBe(true);
  expect(db.query("select count(*) as n from agent").get()).toEqual({ n: 4 });
  db.close();
  renameSync(join(dir, "git-aside"), join(repo, ".git"));
  expect(stepStore(path, dir, repo)).toBe("migrated");
  expect(readdirSync(dir).filter((f) => f.startsWith("desk-before-"))).toEqual([
    expect.stringMatching(BACKUP_FILE),
  ]);
  expect(gitOut(repo, ["status", "--porcelain"])).toBe(
    "?? assignments/unrelated/"
  );
  expect(readFileSync(unrelated, "utf8")).toBe("Test: someone else's work");
});

test("an interrupted backup leaves one partial that the next start replaces: one copy remains, whole", () => {
  const { dir, path, repo } = oldDesk();
  writeFileSync(join(dir, "desk-before-assignments-partial"), "cut off");
  expect(stepStore(path, dir, repo)).toBe("migrated");
  const copies = readdirSync(dir).filter((f) => f.startsWith("desk-before-"));
  expect(copies).toEqual([expect.stringMatching(BACKUP_FILE)]);
  const copy = new Database(join(dir, copies[0] ?? ""), { readonly: true });
  expect(isOldShape(copy)).toBe(true);
  copy.close();
});

test("a store from before the late columns (begun_at, context_used, why_not_started…) migrates with their old backfills", () => {
  const { dir, path, repo } = oldDesk();
  const db = new Database(path);
  db.run("drop index turn_by_agent");
  for (const [table, column] of [
    ["turn", "begun_at"],
    ["turn", "context_used"],
    ["agent", "why_not_started"],
    ["agent", "stopped_at"],
    ["agent", "is_handed_out"],
    ["session", "context_at_first_call"],
  ]) {
    db.run(`alter table ${table} drop column ${column}`);
  }
  db.run(
    "update agent set outcome = 'not started: it did not begin' where id = 'agt_000000000003'"
  );
  db.close();
  expect(stepStore(path, dir, repo)).toBe("migrated");
  const after = openDesk(path);
  expect(currentAssignmentOf(after, "agt_000000000003")).toMatchObject({
    opened_by: "owner",
    outcome: null,
    why_not_started: "it did not begin",
  });
  expect(after.query("select begun_at, context_used from turn").all()).toEqual([
    { begun_at: T, context_used: null },
  ]);
  after.close();
});

test("the step is refused without an agents repo, or with a project agent's home missing, naming it; skipped on the app's state", () => {
  const { dir, path, repo } = oldDesk();
  expect(() => stepStore(path, dir, undefined)).toThrow(
    "desk.agentsRepo is not set"
  );
  const bare = mkdtempSync(join(tmpdir(), "life-step-"));
  expect(() => stepStore(path, dir, bare)).toThrow(
    `agt_000000000001's home ${join(bare, "project-test-house")}`
  );
  expect(existsSync(join(bare, "assignments"))).toBe(false);
  expect(stepStore(path, APP_FOLDERS.state, repo)).toBe("skipped");
  const db = new Database(path, { readonly: true });
  expect(isOldShape(db)).toBe(true);
  db.close();
});

test("a store from before roles is refused by openDesk; the roles step carries the Personal flag into `role` behind its own copy, once, and one agent per role stands", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(
    SCHEMA.replace(
      "role text,",
      "is_personal integer not null default 0,"
    ).replace(
      "one_agent_per_role on agent (role) where role is not null",
      "one_personal_agent on agent (is_personal) where is_personal = 1"
    )
  );
  for (const [id, personal] of [
    ["agt_000000000001", 1],
    ["agt_000000000002", 0],
  ] as const) {
    db.run(
      "insert into agent (id, brief, runtime, folder, status, is_personal, created_at) values (?, 'Test brief', 'claude', '/tmp', 'active', ?, ?)",
      [id, personal, T]
    );
  }
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepRoles(path, dir)).toBe("migrated");
  expect(stepRoles(path, dir)).toBe("in shape");
  expect(readdirSync(dir).filter((f) => f.startsWith("desk-before-"))).toEqual([
    expect.stringMatching(ROLES_BACKUP_FILE),
  ]);
  const after = openDesk(path);
  expect(after.query("select id, role from agent order by id").all()).toEqual([
    { id: "agt_000000000001", role: "personal" },
    { id: "agt_000000000002", role: null },
  ]);
  expect(() =>
    after.run("update agent set role = 'personal' where id = ?", [
      "agt_000000000002",
    ])
  ).toThrow("UNIQUE");
  after.close();
});

test("a store whose agents check their role is refused by openDesk; the step rebuilds them without the check behind its own copy, once, every row and index kept, and a new role stored", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  // As `stepRoles` left his store: `role`, with its check, added last.
  db.run(
    SCHEMA.replace("  role text,\n", "").replace(`${ONE_AGENT_PER_ROLE};`, "")
  );
  db.run(
    "alter table agent add column role text check (role in ('personal', 'caretaker'))"
  );
  db.run(ONE_AGENT_PER_ROLE);
  for (const [id, role, status] of [
    ["agt_000000000001", "personal", "active"],
    ["agt_000000000002", null, "ended"],
  ] as const) {
    db.run(
      "insert into agent (id, brief, runtime, folder, project, status, role, created_at) values (?, 'Test brief', 'claude', '/tmp', 'test-house', ?, ?, ?)",
      [id, status, role, T]
    );
  }
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepRoleCheck(path, APP_FOLDERS.state)).toBe("skipped");
  expect(stepRoleCheck(path, dir)).toBe("migrated");
  expect(stepRoleCheck(path, dir)).toBe("in shape");
  expect(readdirSync(dir).filter((f) => f.startsWith("desk-before-"))).toEqual([
    expect.stringMatching(ROLE_CHECK_BACKUP_FILE),
  ]);
  const after = openDesk(path);
  expect(
    after.query("select id, role, status, project from agent order by id").all()
  ).toEqual([
    {
      id: "agt_000000000001",
      project: "test-house",
      role: "personal",
      status: "active",
    },
    {
      id: "agt_000000000002",
      project: "test-house",
      role: null,
      status: "ended",
    },
  ]);
  expect(
    after
      .query<{ name: string }, []>(
        "select name from sqlite_master where type = 'index' and tbl_name = 'agent' and sql is not null order by name"
      )
      .all()
      .map((i) => i.name)
  ).toEqual(["agent_by_project", "agent_by_status", "one_agent_per_role"]);
  after.run("update agent set role = 'main' where id = ?", [
    "agt_000000000002",
  ]);
  expect(() =>
    after.run(
      "update agent set status = 'active', role = 'personal' where id = ?",
      ["agt_000000000002"]
    )
  ).toThrow("UNIQUE");
  after.close();
});

test("a store from before chosen matters is refused by openDesk; the step adds `matter_id` behind its own copy, once, every row kept with none chosen", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(
    SCHEMA.replace("  matter_id text,\n", "").replace(
      "create index if not exists assignment_by_matter on assignment (matter_id);\n",
      ""
    )
  );
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until, notes_path) values ('asg_000000000001', 'agt_000000000001', ?, 'owner', ?, '/tmp/NOTES.md')",
    [T, T]
  );
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepMatterIds(path, dir)).toBe("migrated");
  expect(stepMatterIds(path, dir)).toBe("in shape");
  expect(readdirSync(dir).filter((f) => f.startsWith("desk-before-"))).toEqual([
    expect.stringMatching(MATTER_IDS_BACKUP_FILE),
  ]);
  const after = openDesk(path);
  expect(after.query("select id, matter_id from assignment").all()).toEqual([
    { id: "asg_000000000001", matter_id: null },
  ]);
  after.close();
});

test("a store from before turn models is refused by openDesk; the step adds `turn.model` behind its own copy, once, older turns null; skipped on a checkout's app state", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(
    SCHEMA.replace(
      "context_used integer,\n  model text",
      "context_used integer"
    )
  );
  db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, tokens_in) values ('agt_000000000001', 'asg_000000000001', 'start', ?, 10)",
    [T]
  );
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepTurnModel(path, APP_FOLDERS.state)).toBe("skipped");
  expect(stepTurnModel(path, dir)).toBe("migrated");
  expect(stepTurnModel(path, dir)).toBe("in shape");
  expect(readdirSync(dir).filter((f) => f.startsWith("desk-before-"))).toEqual([
    expect.stringMatching(TURN_MODEL_BACKUP_FILE),
  ]);
  const after = openDesk(path);
  expect(after.query("select tokens_in, model from turn").all()).toEqual([
    { model: null, tokens_in: 10 },
  ]);
  after.close();
});

test("a store from before fallbacks kept his model is refused by openDesk; the step adds `from_model` and `from_effort` behind its own copy, once, older rows null; skipped on a checkout's app state", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(
    SCHEMA.replace(
      "from_runtime text not null,\n  from_model text,\n  from_effort text,",
      "from_runtime text not null,"
    )
  );
  db.run(
    "insert into runtime_fallback (agent_id, from_runtime, at) values ('agt_000000000001', 'claude', ?)",
    [T]
  );
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepFallbackModel(path, APP_FOLDERS.state)).toBe("skipped");
  expect(stepFallbackModel(path, dir)).toBe("migrated");
  expect(stepFallbackModel(path, dir)).toBe("in shape");
  expect(
    readdirSync(dir).filter((f) => f.startsWith("desk-before-fallback-model-"))
  ).toHaveLength(1);
  const after = openDesk(path);
  expect(
    after
      .query(
        "select from_runtime, from_model, from_effort from runtime_fallback"
      )
      .all()
  ).toEqual([{ from_effort: null, from_model: null, from_runtime: "claude" }]);
  after.close();
});

test("a store from before turn search costs is refused by openDesk; the step adds `turn.search_usd` behind its own copy, once, older turns null; skipped on a checkout's app state", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(SCHEMA.replace("cost_usd real,\n  search_usd real", "cost_usd real"));
  db.run(
    "insert into turn (agent_id, assignment_id, cause, started_at, tokens_in) values ('agt_000000000001', 'asg_000000000001', 'start', ?, 10)",
    [T]
  );
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepTurnSearchCost(path, APP_FOLDERS.state)).toBe("skipped");
  expect(stepTurnSearchCost(path, dir)).toBe("migrated");
  expect(stepTurnSearchCost(path, dir)).toBe("in shape");
  expect(readdirSync(dir).filter((f) => f.startsWith("desk-before-"))).toEqual([
    expect.stringMatching(TURN_SEARCH_COST_BACKUP_FILE),
  ]);
  const after = openDesk(path);
  expect(after.query("select tokens_in, search_usd from turn").all()).toEqual([
    { search_usd: null, tokens_in: 10 },
  ]);
  after.close();
});

test("retiring GitHub waits preserves independent filters and text, and makes a GitHub-only wait due", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(SCHEMA);
  const other = { chat: "Test Ana" };
  const deadline = "2099-01-01T00:00:00.000Z";
  const textFilters = [
    { text_matches: "repo" },
    { text_matches: "github_activity" },
  ];
  for (const [id, events] of [
    [
      "asg_000000000001",
      [{ channels: ["github_activity"], repo: "acme/app" }, other],
    ],
    ["asg_000000000002", [{ channels: ["github_activity"], repo: "Tools/*" }]],
    ["asg_000000000003", [other]],
    [
      "asg_000000000004",
      [{ channels: ["github_activity", "whatsapp"], repo: "acme/*" }, other],
    ],
    ["asg_000000000005", textFilters],
    [
      "asg_000000000006",
      [{ channels: ["github_activity", "whatsapp"], text_matches: "hello" }],
    ],
  ] as const) {
    db.run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_events, wait_until, notes_path) values (?, ?, ?, 'owner', ?, ?, '/tmp/NOTES.md')",
      [id, `agt_${id.slice(4)}`, T, JSON.stringify(events), deadline]
    );
  }
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepGithubWaits(path, APP_FOLDERS.state)).toBe("skipped");
  expect(stepGithubWaits(path, dir)).toBe("migrated");
  expect(stepGithubWaits(path, dir)).toBe("in shape");
  expect(readdirSync(dir).filter((f) => f.startsWith("desk-before-"))).toEqual([
    expect.stringMatching(GITHUB_WAITS_BACKUP_FILE),
  ]);
  const after = openDesk(path);
  expect(
    after
      .query("select id, wait_events, wait_until from assignment order by id")
      .all()
  ).toEqual([
    {
      id: "asg_000000000001",
      wait_events: JSON.stringify([other]),
      wait_until: deadline,
    },
    { id: "asg_000000000002", wait_events: "[]", wait_until: T },
    {
      id: "asg_000000000003",
      wait_events: JSON.stringify([other]),
      wait_until: deadline,
    },
    {
      id: "asg_000000000004",
      wait_events: JSON.stringify([other]),
      wait_until: deadline,
    },
    {
      id: "asg_000000000005",
      wait_events: JSON.stringify(textFilters),
      wait_until: deadline,
    },
    {
      id: "asg_000000000006",
      wait_events: JSON.stringify([
        { channels: ["whatsapp"], text_matches: "hello" },
      ]),
      wait_until: deadline,
    },
  ]);
  after.close();
});

test("a store from before late replies and in-turn stops is refused by openDesk; the step adds `thread_entry.follows` and `turn.stopped_spending` behind its own copy, once, older entries null; skipped on a checkout's app state", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(
    SCHEMA.replace(
      "deleted_at text,\n  follows integer",
      "deleted_at text"
    ).replace("search_usd real,\n  stopped_spending integer", "search_usd real")
  );
  db.run(
    "insert into thread_entry (asked_at, words) values (?, 'Where is the boiler?')",
    [T]
  );
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepFollowsAndStops(path, APP_FOLDERS.state)).toBe("skipped");
  expect(stepFollowsAndStops(path, dir)).toBe("migrated");
  expect(stepFollowsAndStops(path, dir)).toBe("in shape");
  expect(readdirSync(dir).filter((f) => f.startsWith("desk-before-"))).toEqual([
    expect.stringMatching(FOLLOWS_AND_STOPS_BACKUP_FILE),
  ]);
  const after = openDesk(path);
  expect(after.query("select words, follows from thread_entry").all()).toEqual([
    { follows: null, words: "Where is the boiler?" },
  ]);
  expect(after.query("select stopped_spending from turn").all()).toEqual([]);
  after.close();
});

test("a store from before the thread (no `thread_entry`) is stepped too: `turn.stopped_spending` added, the thread made when it opens", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(
    SCHEMA.replace(
      "search_usd real,\n  stopped_spending integer",
      "search_usd real"
    )
  );
  db.run("drop table thread_entry");
  db.close();
  expect(stepFollowsAndStops(path, dir)).toBe("migrated");
  const after = openDesk(path);
  expect(after.query("select follows from thread_entry").all()).toEqual([]);
  expect(after.query("select stopped_spending from turn").all()).toEqual([]);
  after.close();
});

test("the later steps, run in any order on a store from before all of them, end in one shape", () => {
  const beforeAll = SCHEMA.replace(
    "role text,",
    "is_personal integer not null default 0,"
  )
    .replace(
      "one_agent_per_role on agent (role) where role is not null",
      "one_personal_agent on agent (is_personal) where is_personal = 1"
    )
    .replace(MOVE_TABLES, "")
    .replace(
      "context_used integer,\n  model text,\n  move text,\n  cost_usd real,\n  search_usd real,\n  stopped_spending integer",
      "context_used integer,\n  cost_usd real"
    )
    .replace("  matter_id text,\n", "")
    .replace(
      "create index if not exists assignment_by_matter on assignment (matter_id);\n",
      ""
    )
    .replace("deleted_at text,\n  follows integer", "deleted_at text");
  const steps = [
    stepRoles,
    stepTurnModel,
    stepMatterIds,
    stepMoves,
    stepTurnSearchCost,
    stepFollowsAndStops,
  ];
  const shapeAfter = (order: typeof steps) => {
    const dir = mkdtempSync(join(tmpdir(), "life-step-"));
    const path = join(dir, "desk.sqlite");
    const db = new Database(path);
    db.run(beforeAll);
    db.close();
    for (const step of order) {
      expect(step(path, dir)).toBe("migrated");
    }
    // `stepRoles` adds `role` with no check: the role check step has nothing left to do.
    expect(stepRoleCheck(path, dir)).toBe("in shape");
    // Read as the steps left it: `openDesk` would make what a step forgot.
    const after = new Database(path, { readonly: true });
    const shape = after
      .query<{ sql: string }, []>(
        "select m.name || '.' || c.name || ' ' || c.type as sql from sqlite_master m, pragma_table_info(m.name) c where m.type = 'table' union all select 'index ' || name from sqlite_master where type = 'index' and sql is not null order by 1"
      )
      .all();
    after.close();
    return shape;
  };
  // Each step first and each last: every rotation of the order and of its reverse.
  const want = shapeAfter(steps);
  for (const order of [steps, steps.toReversed()]) {
    for (const i of order.keys()) {
      expect(shapeAfter([...order.slice(i), ...order.slice(0, i)])).toEqual(
        want
      );
    }
  }
});

test("a store from before the turn-input ledger is refused by openDesk; the step moves every hand into `turn_input` behind its own copy, once, losing no count, his unapplied words left unapplied", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-step-"));
  const path = join(dir, "desk.sqlite");
  const db = new Database(path);
  db.run(SCHEMA);
  db.run("drop table turn_input");
  db.run("alter table event add column handed integer not null default 0");
  db.run(
    "create table turn_event (turn_id integer not null, assignment_id text not null, event_rowid integer not null, event_id text not null, received_at text not null, primary key (turn_id, event_rowid))"
  );
  db.run(
    "create table steered_word (turn_id integer not null, event_rowid integer not null, primary key (turn_id, event_rowid))"
  );
  db.run(
    "create table handed_step (assignment_id text not null, step text not null, primary key (assignment_id, step))"
  );
  db.run(
    "insert into turn (id, agent_id, assignment_id, cause, started_at, begun_at, ended_at) values (1, 'agt_000000000001', 'asg_1', 'event', ?1, ?1, ?1), (2, 'agt_000000000001', 'asg_1', 'event', ?1, ?1, ?1), (3, 'agt_000000000001', 'asg_1', 'event', ?1, ?1, null)",
    [T]
  );
  for (const [event, handed, consumed] of [
    ["e_open", 3, null],
    ["e_word", 1, null],
    ["e_old", 2, null],
    ["e_done", 1, T],
  ] as const) {
    db.run(
      "insert into event (assignment_id, event_id, name, payload, received_at, handed, consumed_at) values ('asg_1', ?, 'message.received', '{}', ?, ?, ?)",
      [event, T, handed, consumed]
    );
  }
  db.run(
    "insert into turn_event select 3, assignment_id, rowid, event_id, received_at from event where event_id in ('e_open', 'e_word')"
  );
  db.run(
    "insert into steered_word select 3, rowid from event where event_id = 'e_word'"
  );
  db.run("insert into handed_step values ('asg_1', 'obs_s1')");
  db.close();
  expect(() => openDesk(path)).toThrow(NOT_MIGRATED);
  expect(stepTurnInput(path, APP_FOLDERS.state)).toBe("skipped");
  expect(stepTurnInput(path, dir)).toBe("migrated");
  expect(stepTurnInput(path, dir)).toBe("in shape");
  expect(
    readdirSync(dir).filter((f) => f.startsWith("desk-before-turn-input-"))
  ).toHaveLength(1);
  const after = openDesk(path);
  expect(
    after
      .query(
        "select turn_id, source, ref, applied_at is not null as applied from turn_input order by turn_id desc, source, ref"
      )
      .all()
  ).toEqual([
    // The open turn holds only what it was handed: nothing of the counts, no shown step.
    { applied: 1, ref: `e_open@${T}`, source: "event", turn_id: 3 },
    { applied: 0, ref: `e_word@${T}`, source: "event", turn_id: 3 },
    { applied: 1, ref: `e_done@${T}`, source: "event", turn_id: 2 },
    { applied: 1, ref: `e_old@${T}`, source: "event", turn_id: 2 },
    { applied: 1, ref: `e_open@${T}`, source: "event", turn_id: 2 },
    { applied: 1, ref: "obs_s1", source: "step", turn_id: 2 },
    { applied: 1, ref: `e_old@${T}`, source: "event", turn_id: 1 },
    { applied: 1, ref: `e_open@${T}`, source: "event", turn_id: 1 },
  ]);
  expect([...handedSteps(after, "asg_1")]).toEqual(["obs_s1"]);
  expect(
    after
      .query(
        "select name from sqlite_master where name in ('turn_event', 'steered_word', 'handed_step')"
      )
      .all()
  ).toEqual([]);
  after.close();
});
