import { afterEach, describe, expect, it, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  columnsOf,
  hasTable,
  isOldShape,
  NOT_MIGRATED,
  STORE_VERSION,
  storeVersionOf,
} from "../../agent-service-reads/agent-service-shape";
import { openWritable } from "../../core/sqlite";
import { lifeRefsOf } from "../../memory/refs/refs";
import {
  checkpointToRollbackJournal,
  openAgentServiceStore,
  writing,
} from "./agent-service-writes";
import type { StoreStep } from "./store-step";
import {
  applyStoreStep,
  migrateAgentServiceStore,
  runStoreSteps,
  STORE_STEPS,
} from "./store-step";

const COPY_OF_FIRST = /^agent-service-before-first-.*\.sqlite$/;
const COPY_OF_SECOND = /^agent-service-before-second-.*\.sqlite$/;
const WAIT_MS = 5000;
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function fresh() {
  const dir = mkdtempSync(join(tmpdir(), "life-store-step-"));
  dirs.push(dir);
  const path = join(dir, "agent-service.sqlite");
  openAgentServiceStore(path).close();
  return { dir, path };
}

const stamp = (path: string, version: number): void => {
  const db = openWritable(path, WAIT_MS, { strict: true });
  db.run(`pragma user_version = ${version}`);
  db.close();
};

const freshAt = (version: number): { dir: string; path: string } => {
  const f = fresh();
  stamp(f.path, version);
  return f;
};

const isRefused = (path: string): boolean => {
  try {
    openAgentServiceStore(path).close();
    return false;
  } catch (error) {
    return String(error).includes(NOT_MIGRATED);
  }
};

const hasNote = (db: Parameters<StoreStep["isBefore"]>[0], note: string) =>
  db.query("select 1 from cursor where name = ?").get(note) !== null;

const step = (id: string, ran: string[], after?: string): StoreStep => ({
  change: (db) => {
    if (typeof after === "string" && after !== "" && !hasNote(db, after)) {
      throw new Error(`${after} has not run`);
    }
    ran.push(id);
    db.run("insert into cursor (name, value) values (?, 'done')", [id]);
  },
  id,
  isBefore: (db) => !hasNote(db, id),
});

test("store steps run in order, each behind its own copy, and skip once done", () => {
  const { dir, path } = freshAt(STORE_VERSION);
  const ran: string[] = [];
  const steps = [step("first", ran), step("second", ran, "first")];
  runStoreSteps(path, dir, steps, STORE_VERSION);
  runStoreSteps(path, dir, steps, STORE_VERSION);
  expect(ran).toEqual(["first", "second"]);
  const copies = readdirSync(dir)
    .filter((f) => f.startsWith("agent-service-before-"))
    .sort();
  expect(copies).toHaveLength(2);
  expect(copies[0]).toMatch(COPY_OF_FIRST);
  expect(copies[1]).toMatch(COPY_OF_SECOND);
});

test("a store step that throws rolls back and throws its id, before any later step", () => {
  const { dir, path } = freshAt(STORE_VERSION);
  const ran: string[] = [];
  const failing: StoreStep = {
    change: (db) => {
      db.run("insert into cursor (name, value) values ('half', 'written')");
      throw new Error("made-up failure");
    },
    id: "failing",
    isBefore: () => true,
  };
  expect(() =>
    runStoreSteps(path, dir, [failing, step("later", ran)], STORE_VERSION)
  ).toThrow("store step failing: made-up failure");
  expect(ran).toEqual([]);
  const store = openWritable(path, WAIT_MS, { strict: true });
  expect(store.query("select name from cursor").all()).toEqual([]);
  expect(storeVersionOf(store)).toBe(STORE_VERSION);
  store.close();
});

test("runStoreSteps never auto-migrates an unconverted pre-epoch store", () => {
  const { dir, path } = freshAt(STORE_VERSION - 1);
  const ran: string[] = [];
  runStoreSteps(path, dir, [step("post-v8", ran)], STORE_VERSION);
  expect(ran).toEqual([]);
  expect(isRefused(path)).toBe(true);
});

describe("applyStoreStep", () => {
  it("shares transaction and stamp without backups", () => {
    const { dir, path } = freshAt(STORE_VERSION);
    const ran: string[] = [];
    const nextStep = step("shared-next", ran);
    const db = openWritable(path, undefined, { strict: true });
    try {
      applyStoreStep(db, nextStep, STORE_VERSION + 1, { isRequired: true });
      expect(storeVersionOf(db)).toBe(STORE_VERSION + 1);
      expect(() =>
        applyStoreStep(db, nextStep, STORE_VERSION + 1, { isRequired: true })
      ).toThrow("store step shared-next: unexpected store state");
    } finally {
      db.close();
    }
    expect(ran).toStrictEqual(["shared-next"]);
    expect(
      readdirSync(dir).filter((f) => f.startsWith("agent-service-before-"))
    ).toStrictEqual([]);
  });
});

describe("the old shape", () => {
  it("a column gone is old; an unknown table SCHEMA lacks is ignored; a table of SCHEMA gone is old to openAgentServiceStore only", () => {
    const { path } = fresh();
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run("create table unrelated_extra (x text)");
    const withExtra = isOldShape(db);
    db.run("drop table move");
    const shapes = [withExtra, isOldShape(db), isOldShape(db, true)];
    db.run("alter table quiet_line drop column eta");
    shapes.push(isOldShape(db));
    db.close();
    expect(shapes).toStrictEqual([false, false, true, true]);
  });

  it("runStoreSteps upgrades a v8 store holding retired T3/life-work tables to exact current schema parity", () => {
    const { dir, path } = freshAt(STORE_VERSION - STORE_STEPS.length);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run(
      "create table t3_thread (assignment_id text primary key, thread_id text not null, link text not null, sent_at text not null, sent_turn integer, taken_at text, seen text not null default '')"
    );
    db.run(
      "create table life_work_handoff (key text primary key, thread text not null, handed_at text not null, error text)"
    );
    db.run(
      "create table life_work_follow (id text primary key, what text not null, entry integer not null, asked_at text not null, told_at text)"
    );
    db.run(
      "create index life_work_follow_untold on life_work_follow (id) where told_at is null"
    );
    db.close();
    expect(isRefused(path)).toBe(true);

    runStoreSteps(path, dir, STORE_STEPS);

    expect(isRefused(path)).toBe(false);
    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(hasTable(upgraded, "t3_thread")).toBe(false);
      expect(hasTable(upgraded, "life_work_handoff")).toBe(false);
      expect(hasTable(upgraded, "life_work_follow")).toBe(false);
      expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
    } finally {
      upgraded.close();
      clean.close();
    }
  });

  it("thread-entry-acts gives a v10 store's thread entries an empty acts list, keeping their rows, at schema parity", () => {
    const { dir, path } = freshAt(10);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run(
      "insert into thread_entry (asked_at, words, answer) values ('2026-12-17T11:11:53Z', 'made-up words', 'made-up answer')"
    );
    db.run("alter table thread_entry drop column acts");
    db.close();
    expect(isRefused(path)).toBe(true);

    runStoreSteps(path, dir, STORE_STEPS);

    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(
        upgraded.query("select words, answer, acts from thread_entry").all()
      ).toEqual([
        { acts: "[]", answer: "made-up answer", words: "made-up words" },
      ]);
      expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
    } finally {
      upgraded.close();
      clean.close();
    }
  });

  it("thread-entry-kind gives a v22 store's thread entries a null kind, keeping their rows and an open turn, at schema parity", () => {
    const { dir, path } = freshAt(22);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at) values (1, 'agt_a', 'asg_a', 'ask', '2026-12-22T00:00:00Z')"
    );
    db.run(
      "insert into thread_entry (id, asked_at, words, answer, refs, turn_id) values (1, '2026-12-22T00:00:00Z', 'made-up words', null, '[]', 1), (2, '2026-12-22T00:01:00Z', null, 'made-up notice', '[\"msg:whatsapp|m1\",\"matter_0000000000a1\"]', null)"
    );
    db.run("drop index thread_entry_by_kind");
    db.run("alter table thread_entry drop column kind");
    db.close();
    expect(isRefused(path)).toBe(true);

    runStoreSteps(path, dir, STORE_STEPS);
    runStoreSteps(path, dir, STORE_STEPS);

    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(
        upgraded
          .query("select id, words, answer, turn_id, kind from thread_entry")
          .all()
      ).toEqual([
        { answer: null, id: 1, kind: null, turn_id: 1, words: "made-up words" },
        {
          answer: "made-up notice",
          id: 2,
          kind: null,
          turn_id: null,
          words: null,
        },
      ]);
      expect(upgraded.query("select ended_at from turn").all()).toEqual([
        { ended_at: null },
      ]);
      expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
      expect(
        upgraded
          .query(
            "select sql from sqlite_master where name = 'thread_entry_by_kind'"
          )
          .get()
      ).not.toBeNull();
      expect(
        readdirSync(dir).filter((f) =>
          f.startsWith("agent-service-before-thread-entry-kind-")
        )
      ).toHaveLength(1);
    } finally {
      upgraded.close();
      clean.close();
    }
  });

  it("turn-delegated-usd gives a v16 store's turns a null delegated_usd, keeping every turn, at schema parity", () => {
    const { dir, path } = freshAt(16);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, tokens_in) values (1, 'agt_a', 'asg_a', 'tick', '2026-12-01T00:00:00Z', 10)"
    );
    db.run("alter table turn drop column delegated_usd");
    db.close();
    expect(isRefused(path)).toBe(true);

    runStoreSteps(path, dir, STORE_STEPS);

    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(
        upgraded.query("select tokens_in, delegated_usd from turn").all()
      ).toEqual([{ delegated_usd: null, tokens_in: 10 }]);
      expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
    } finally {
      upgraded.close();
      clean.close();
    }
  });

  it("drop-native-session drops the runtimes' own session ids, keeping every turn", () => {
    const { dir, path } = freshAt(15);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run(
      "create table native_session (native_id text primary key, session text not null, seen_at text not null)"
    );
    db.run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, session) values (1, 'agt_a', 'asg_a', 'tick', '2026-12-01T00:00:00Z', 't3-thread-1')"
    );
    db.close();
    expect(isRefused(path)).toBe(true);

    runStoreSteps(path, dir, STORE_STEPS);

    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(upgraded.query("select session from turn").all()).toEqual([
        { session: "t3-thread-1" },
      ]);
      expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
    } finally {
      upgraded.close();
      clean.close();
    }
  });

  it("drop-retired-runtimes drops the Claude and pi runtime blocks and turn.search_usd, keeping every turn, the open one untouched", () => {
    const { dir, path } = freshAt(11);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run("alter table turn add column search_usd real");
    db.run(
      "insert into runtime_block (runtime, why, checked_at) values ('claude', 'gone', '2026-12-01T00:00:00Z'), ('pi', null, '2026-12-01T00:00:00Z'), ('codex', 'signed out', '2026-12-01T00:00:00Z')"
    );
    db.run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, cost_usd, search_usd) values (1, 'agt_a', 'asg_a', 'tick', '2026-12-01T00:00:00Z', '2026-12-01T00:01:00Z', 0.5, 0.25), (2, 'agt_a', 'asg_a', 'tick', '2026-12-01T00:02:00Z', null, null, null)"
    );
    db.close();
    expect(isRefused(path)).toBe(true);

    runStoreSteps(path, dir, STORE_STEPS);

    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(
        upgraded.query("select runtime, why from runtime_block").all()
      ).toEqual([{ runtime: "codex", why: "signed out" }]);
      expect(
        upgraded
          .query("select id, ended_at, cost_usd from turn order by id")
          .all()
      ).toEqual([
        { cost_usd: 0.5, ended_at: "2026-12-01T00:01:00Z", id: 1 },
        { cost_usd: null, ended_at: null, id: 2 },
      ]);
      expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
      expect(
        readdirSync(dir).some((f) =>
          f.startsWith("agent-service-before-drop-retired-runtimes-")
        )
      ).toBe(true);
    } finally {
      upgraded.close();
      clean.close();
    }
  });

  // Regression case t3-cached-input-counted-twice: turns T3 ran on Codex before the fix stored their cache reads in
  // `tokens_in` too. Made-up agents, sessions and counts.
  it("t3-cache-counted-once takes the cache reads out of the input of T3 Codex turns before the fix, and of no other turn", () => {
    const { dir, path } = freshAt(13);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run(
      `insert into session (agent_id, runtime, ref, link, started_at) values
        ('agt_a', 'codex', 'thr_before', 't3-thread:thr_before', '2026-12-18T15:00:00Z'),
        ('agt_a', 'codex', 'thr_after', 't3-thread:thr_after', '2026-12-18T16:48:00Z'),
        ('agt_a', 'codex', 'own_codex', 'codex://threads/own_codex', '2026-12-18T10:00:00Z'),
        ('agt_b', 'pi', 'thr_pi', 't3-thread:thr_pi', '2026-12-18T16:00:00Z')`
    );
    const turn = (
      id: number,
      session: string,
      ended: string | null,
      tokens: [number, number] | null
    ) =>
      db.run(
        "insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, session, tokens_in, tokens_cached, tokens_out) values (?, 'agt_a', 'asg_a', 'tick', '2026-12-18T09:00:00Z', ?, ?, ?, ?, 1)",
        [id, ended, session, tokens?.[0] ?? null, tokens?.[1] ?? null]
      );
    // Before the fix on T3's Codex: the one kind rewritten (with heavy and light cache reads, an offset instant too).
    turn(1, "thr_before", "2026-12-18T15:17:43Z", [162_028, 138_844]);
    turn(2, "thr_before", "2026-12-18T17:30:00+01:00", [5000, 1000]);
    // After the fix, Life's own Codex driver before T3, Pi, no cache reads, and an open turn: left as they are. The
    // driver's and Pi's rows hold input no smaller than their cache reads, so only the runtime and link tell them apart.
    turn(3, "thr_after", "2026-12-18T16:50:32Z", [36_537, 443_403]);
    turn(4, "thr_after", "2026-12-18T16:51:00Z", [9000, 3000]);
    turn(5, "own_codex", "2026-12-18T10:01:26Z", [9000, 3000]);
    turn(6, "thr_pi", "2026-12-18T16:10:00Z", [9000, 3000]);
    turn(7, "thr_before", "2026-12-18T15:20:00Z", [700, 0]);
    turn(8, "thr_before", null, null);
    db.close();

    runStoreSteps(path, dir, STORE_STEPS);
    runStoreSteps(path, dir, STORE_STEPS);

    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(
        upgraded
          .query("select id, tokens_in, tokens_cached from turn order by id")
          .all()
      ).toEqual([
        { id: 1, tokens_cached: 138_844, tokens_in: 23_184 },
        { id: 2, tokens_cached: 1000, tokens_in: 4000 },
        { id: 3, tokens_cached: 443_403, tokens_in: 36_537 },
        { id: 4, tokens_cached: 3000, tokens_in: 9000 },
        { id: 5, tokens_cached: 3000, tokens_in: 9000 },
        { id: 6, tokens_cached: 3000, tokens_in: 9000 },
        { id: 7, tokens_cached: 0, tokens_in: 700 },
        { id: 8, tokens_cached: null, tokens_in: null },
      ]);
      expect(
        readdirSync(dir).filter((f) =>
          f.startsWith("agent-service-before-t3-cache-counted-once-")
        )
      ).toHaveLength(1);
    } finally {
      upgraded.close();
    }
  });

  // Regression case shared-instructions-identity: sessions opened while every agent's brief shared one provider file
  // never resume. Made-up agents and sessions.
  it("end-shared-instruction-sessions ends every open session and clears each agent's, once, behind its own copy", () => {
    const { dir, path } = freshAt(14);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run(
      `insert into agent (id, brief, runtime, folder, session, link, status, created_at) values
        ('agt_a', 'b', 'codex', '/tmp/a', 'thr_a', 't3-thread:thr_a', 'active', '2026-12-18T09:00:00Z'),
        ('agt_b', 'b', 'claude', '/tmp/b', null, null, 'active', '2026-12-18T09:00:00Z')`
    );
    db.run(
      `insert into session (agent_id, runtime, ref, link, started_at, ended_at, why_ended) values
        ('agt_a', 'codex', 'thr_a', 't3-thread:thr_a', '2026-12-18T15:00:00Z', null, null),
        ('agt_a', 'codex', 'thr_old', 't3-thread:thr_old', '2026-12-18T10:00:00Z', '2026-12-18T11:00:00Z', 'fresh'),
        ('agt_a', 'claude', 'thr_parked', 't3-thread:thr_parked', '2026-12-18T12:00:00Z', '2026-12-18T13:00:00Z', 'runtime'),
        ('agt_b', 'claude', 'thr_b', 't3-thread:thr_b', '2026-12-18T16:00:00Z', null, null)`
    );
    db.run(
      "insert into move (ask, agent_id, from_runtime, from_session, from_link, asked_at, moved_at) values ('ask_1', 'agt_a', 'claude', 'thr_parked', 't3-thread:thr_parked', '2026-12-18T12:59:00Z', '2026-12-18T13:00:00Z')"
    );
    db.close();

    runStoreSteps(path, dir, STORE_STEPS);
    runStoreSteps(path, dir, STORE_STEPS);

    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(
        upgraded.query("select from_session, from_link from move").all()
      ).toStrictEqual([{ from_link: null, from_session: null }]);
      expect(
        upgraded.query("select id, session, link from agent order by id").all()
      ).toStrictEqual([
        { id: "agt_a", link: null, session: null },
        { id: "agt_b", link: null, session: null },
      ]);
      expect(
        upgraded
          .query(
            "select ref, why_ended, ended_at is not null as isEnded from session order by ref"
          )
          .all()
      ).toStrictEqual([
        { isEnded: 1, ref: "thr_a", why_ended: "shared instructions" },
        { isEnded: 1, ref: "thr_b", why_ended: "shared instructions" },
        { isEnded: 1, ref: "thr_old", why_ended: "fresh" },
        { isEnded: 1, ref: "thr_parked", why_ended: "shared instructions" },
      ]);
      expect(
        readdirSync(dir).filter((f) =>
          f.startsWith("agent-service-before-end-shared-instruction-sessions-")
        )
      ).toHaveLength(1);
    } finally {
      upgraded.close();
    }
  });

  // Regression case selection-not-runtime: a v16 store's runtime names become T3 instance ids, an effort that
  // instance's option, and the fallback's table goes. Made-up agents; the open turn gets only its own row's rename.
  it("selections-from-runtimes maps runtime names to T3 instances and efforts to options, sends the fallback's agents home, and drops the fallback", () => {
    const { dir, path } = freshAt(17);
    const db = openWritable(path, WAIT_MS, { strict: true });
    db.run("alter table agent drop column options");
    db.run("alter table agent add column effort text");
    db.run("alter table move drop column from_options");
    db.run("alter table move add column from_effort text");
    db.run(
      "create table runtime_fallback (agent_id text primary key, from_runtime text not null, from_model text, from_effort text, at text not null)"
    );
    db.run(
      `insert into agent (id, brief, runtime, folder, model, effort, status, created_at) values
        ('agt_c', 'b', 'claude', '/tmp/c', 'made-up-claude', 'high', 'active', '2026-12-18T09:00:00Z'),
        ('agt_x', 'b', 'codex', '/tmp/x', null, 'medium', 'active', '2026-12-18T09:00:00Z'),
        ('agt_p', 'b', 'pi', '/tmp/p', null, null, 'active', '2026-12-18T09:00:00Z'),
        ('agt_h', 'b', 'pi', '/tmp/h', null, null, 'active', '2026-12-18T09:00:00Z'),
        ('agt_o', 'b', 'pi', '/tmp/o', null, null, 'active', '2026-12-18T09:00:00Z')`
    );
    db.run(
      `insert into runtime_fallback (agent_id, from_runtime, from_model, from_effort, at) values
        ('agt_h', 'claude', 'made-up-claude', 'high', '2026-12-18T10:00:00Z'),
        ('agt_o', 'codex', null, null, '2026-12-18T10:00:00Z')`
    );
    db.run("update agent set session = 's_h' where id = 'agt_h'");
    db.run(
      "insert into session (agent_id, runtime, ref, link, started_at) values ('agt_h', 'pi', 's_h', 't3-thread:s_h', '2026-12-18T10:00:00Z')"
    );
    db.run(
      "insert into move (ask, agent_id, to_runtime, from_runtime, from_effort, asked_at, moved_at) values ('ask_1', 'agt_x', 'codex', 'claude', 'low', '2026-12-18T12:59:00Z', '2026-12-18T13:00:00Z')"
    );
    db.run(
      "insert into turn (id, agent_id, assignment_id, cause, started_at, ended_at, runtime) values (1, 'agt_c', 'asg_c', 'tick', '2026-12-18T14:00:00Z', '2026-12-18T14:01:00Z', 'claude'), (2, 'agt_x', 'asg_x', 'tick', '2026-12-18T14:02:00Z', null, 'codex'), (3, 'agt_o', 'asg_o', 'tick', '2026-12-18T14:03:00Z', null, 'pi')"
    );
    db.run(
      "insert into role_runtime_seen (role, runtime, seen_at) values ('main', 'codex', '2026-12-18T09:00:00Z')"
    );
    db.run(
      "insert into runtime_block (runtime, why, checked_at) values ('codex', 'signed out', '2026-12-18T09:00:00Z')"
    );
    db.close();
    expect(isRefused(path)).toBe(true);

    runStoreSteps(path, dir, STORE_STEPS);

    const upgraded = openWritable(path, WAIT_MS, { strict: true });
    const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
    try {
      expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
      expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
      expect(hasTable(upgraded, "runtime_fallback")).toBe(false);
      expect(
        upgraded
          .query("select id, runtime, model, options from agent order by id")
          .all()
      ).toStrictEqual([
        {
          id: "agt_c",
          model: "made-up-claude",
          options: '[{"id":"effort","value":"high"}]',
          runtime: "claudeAgent",
        },
        // Home from the fallback, as it ran there.
        {
          id: "agt_h",
          model: "made-up-claude",
          options: '[{"id":"effort","value":"high"}]',
          runtime: "claudeAgent",
        },
        // Its open turn is never written under: it stays on pi, his to move.
        { id: "agt_o", model: null, options: null, runtime: "pi" },
        { id: "agt_p", model: null, options: null, runtime: "pi" },
        {
          id: "agt_x",
          model: null,
          options: '[{"id":"reasoningEffort","value":"medium"}]',
          runtime: "codex",
        },
      ]);
      expect(
        upgraded
          .query("select to_runtime, from_runtime, from_options from move")
          .all()
      ).toStrictEqual([
        {
          from_options: '[{"id":"effort","value":"low"}]',
          from_runtime: "claudeAgent",
          to_runtime: "codex",
        },
      ]);
      expect(
        upgraded
          .query("select id, ended_at, runtime from turn order by id")
          .all()
      ).toStrictEqual([
        { ended_at: "2026-12-18T14:01:00Z", id: 1, runtime: "claudeAgent" },
        { ended_at: null, id: 2, runtime: "codex" },
        { ended_at: null, id: 3, runtime: "pi" },
      ]);
      expect(
        upgraded
          .query(
            "select a.session, s.why_ended from agent a join session s on s.agent_id = a.id where a.id = 'agt_h'"
          )
          .all()
      ).toStrictEqual([{ session: null, why_ended: "runtime" }]);
      expect(upgraded.query("select * from role_runtime_seen").all()).toEqual(
        []
      );
      expect(upgraded.query("select * from runtime_block").all()).toEqual([]);
    } finally {
      upgraded.close();
      clean.close();
    }
  });

  it("a fresh store has nothing to rewrite", () => {
    const { dir, path } = fresh();
    runStoreSteps(path, dir, STORE_STEPS);
    const db = openWritable(path, WAIT_MS, { strict: true });
    try {
      expect(storeVersionOf(db)).toBe(STORE_VERSION);
      expect(
        readdirSync(dir).filter((f) => f.startsWith("agent-service-before-"))
      ).toEqual([]);
    } finally {
      db.close();
    }
  });

  it("openAgentServiceStore refuses a store below STORE_VERSION, and opens it once stamped", () => {
    const { path } = fresh();
    stamp(path, STORE_VERSION - 2);
    const below = isRefused(path);
    stamp(path, STORE_VERSION);
    expect([below, isRefused(path)]).toStrictEqual([true, false]);
  });

  // Regression case complaint-record-old-kind: retiring caretaker deletes the complaints cursor and never reads legacy complaint rows on tick.
  it("retire-caretaker upgrades a v8 store, ends active caretaker rows and clears its state", () => {
    const { dir, path } = freshAt(8);
    const seed = openWritable(path, WAIT_MS, { strict: true });
    seed.run(
      "insert into agent (id, brief, runtime, folder, status, role, created_at) values ('agt_care', 'b', 'pi', '/tmp', 'active', 'caretaker', '2026-12-01T00:00:00Z'), ('agt_main', 'b', 'pi', '/tmp', 'active', 'main', '2026-12-01T00:00:00Z')"
    );
    seed.run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_care', 'agt_care', '2026-12-01T00:00:00Z', 'owner', '2026-12-02T00:00:00Z')"
    );
    seed.run(
      "insert into role_runtime_seen (role, runtime, seen_at) values ('caretaker', 'pi', '2026-12-01T00:00:00Z'), ('main', 'pi', '2026-12-01T00:00:00Z')"
    );
    seed.run(
      "insert into cursor (name, value) values ('complaints', '42'), ('spoken-asks', '{\"line\":1,\"waiting\":[]}')"
    );
    seed.close();

    runStoreSteps(path, dir);

    const db = openAgentServiceStore(path);
    try {
      expect(storeVersionOf(db)).toBe(STORE_VERSION);
      expect(
        db
          .query<{ id: string; status: string }, []>(
            "select id, status from agent order by id"
          )
          .all()
      ).toEqual([
        { id: "agt_care", status: "ended" },
        { id: "agt_main", status: "active" },
      ]);
      expect(
        db
          .query<{ closed_at: string | null }, []>(
            "select closed_at from assignment where id = 'asg_care'"
          )
          .get()?.closed_at
      ).toBeTruthy();
      expect(
        db
          .query<{ role: string }, []>(
            "select role from role_runtime_seen order by role"
          )
          .all()
      ).toEqual([{ role: "main" }]);
      expect(
        db.query<{ name: string }, []>("select name from cursor").all()
      ).toEqual([{ name: "spoken-asks" }]);
    } finally {
      db.close();
    }
  });

  // The phone's overview of agents' work (21 Dec 2026): a store before it gets its `turn_plan` table, nothing else.
  it("turn-plan adds the running turns' task list table to a v19 store, keeping every turn", () => {
    const { dir, path } = freshAt(19);
    const seed = openWritable(path, WAIT_MS, { strict: true });
    seed.run("drop table turn_plan");
    seed.run(
      "insert into turn (agent_id, assignment_id, cause, started_at) values ('agt_w', 'asg_w', 'event', '2026-12-21T00:00:00Z')"
    );
    seed.close();

    runStoreSteps(path, dir);

    const db = openAgentServiceStore(path);
    try {
      expect(storeVersionOf(db)).toBe(STORE_VERSION);
      expect(hasTable(db, "turn_plan")).toBe(true);
      expect(db.query("select count(*) as n from turn").get()).toEqual({
        n: 1,
      });
    } finally {
      db.close();
    }
  });

  // The owner's ruling of 19 Dec 2026: Siri's asks are the main session's; the `siri` role and its agent retire.
  it("retire-siri ends the Siri session's agent, its assignment and session, and leaves the main session and his thread as they are", () => {
    const { dir, path } = freshAt(18);
    const seed = openWritable(path, WAIT_MS, { strict: true });
    seed.run(
      "insert into agent (id, brief, runtime, folder, session, link, status, role, created_at) values ('agt_siri', 'b', 'codex', '/tmp', 'thr_s', 't3-thread:thr_s', 'active', 'siri', '2026-12-17T00:00:00Z'), ('agt_main', 'b', 'codex', '/tmp', null, null, 'active', 'main', '2026-12-17T00:00:00Z')"
    );
    seed.run(
      "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_siri', 'agt_siri', '2026-12-17T00:00:00Z', 'owner', '2026-12-20T00:00:00Z')"
    );
    seed.run(
      "insert into session (agent_id, runtime, ref, link, started_at) values ('agt_siri', 'codex', 'thr_s', 't3-thread:thr_s', '2026-12-18T00:00:00Z')"
    );
    seed.run(
      "insert into role_runtime_seen (role, runtime, seen_at) values ('siri', 'codex', '2026-12-17T00:00:00Z'), ('main', 'codex', '2026-12-17T00:00:00Z')"
    );
    seed.run(
      "insert into thread_entry (asked_at, words, screen) values ('2026-12-18T00:00:00Z', 'When is the plumber coming?', '{\"tab\":\"siri\"}')"
    );
    seed.close();

    runStoreSteps(path, dir);

    const db = openAgentServiceStore(path);
    try {
      expect(storeVersionOf(db)).toBe(STORE_VERSION);
      expect(
        db.query("select id, status, session from agent order by id").all()
      ).toEqual([
        { id: "agt_main", session: null, status: "active" },
        { id: "agt_siri", session: null, status: "ended" },
      ]);
      expect(
        db
          .query(
            "select (select closed_at is not null from assignment) as isClosed, (select ended_at is not null from session) as isEnded"
          )
          .get()
      ).toEqual({ isClosed: 1, isEnded: 1 });
      expect(db.query("select role from role_runtime_seen").all()).toEqual([
        { role: "main" },
      ]);
      expect(db.query("select words from thread_entry").all()).toEqual([
        { words: "When is the plumber coming?" },
      ]);
    } finally {
      db.close();
    }
  });
});

// His tap on a "Hey Life" bubble's Send (21 Dec 2026): entries get the wake they sent, older ones none.
it("thread-entry-wake-start gives a v20 store's thread entries an empty wake, keeping their rows, at schema parity", () => {
  const { dir, path } = freshAt(20);
  const seed = openWritable(path, WAIT_MS, { strict: true });
  seed.run("drop index thread_entry_by_wake");
  seed.run("alter table thread_entry drop column wake_start");
  seed.run("alter table thread_entry drop column wake_sent_at");
  seed.run(
    "insert into thread_entry (asked_at, words) values ('2026-12-21T10:00:00Z', 'made-up words')"
  );
  seed.close();
  expect(isRefused(path)).toBe(true);

  runStoreSteps(path, dir);

  const upgraded = openWritable(path, WAIT_MS, { strict: true });
  const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
  try {
    expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
    expect(
      upgraded.query("select words, wake_start from thread_entry").all()
    ).toEqual([{ wake_start: null, words: "made-up words" }]);
    expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
  } finally {
    upgraded.close();
    clean.close();
  }
});

it("frozen v0.14 agent-service-v8.sql fixture upgrades to exact current schema parity and is idempotent", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-service-v8-fixture-"));
  dirs.push(dir);
  const path = join(dir, "agent-service.sqlite");
  const sql = readFileSync(
    join(
      import.meta.dir,
      "../../../../../fixtures/migrations/v0.14/agent-service-v8.sql"
    ),
    "utf8"
  );
  const seed = openWritable(path, WAIT_MS, { strict: true });
  seed.run(sql);
  seed.close();
  expect(isRefused(path)).toBe(true);

  runStoreSteps(path, dir, STORE_STEPS);
  // Second run must be a no-op (idempotent).
  runStoreSteps(path, dir, STORE_STEPS);

  const upgraded = openAgentServiceStore(path);
  const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
  try {
    expect(storeVersionOf(upgraded)).toBe(STORE_VERSION);
    expect(columnsOf(upgraded)).toEqual(columnsOf(clean));
    expect(
      upgraded.query("select words, acts from thread_entry").all()
    ).toEqual([{ acts: "[]", words: "Made-up question" }]);
    expect(
      upgraded.query("select id, runtime, options from agent").all()
    ).toEqual([
      {
        id: "agt_made_up_1",
        options: '[{"id":"reasoningEffort","value":"medium"}]',
        runtime: "codex",
      },
    ]);
  } finally {
    upgraded.close();
    clean.close();
  }
});

it("migrateAgentServiceStore upgrades v8 with staged rollback-journal cleanup and explicitly refuses pre-v8 or future stores", () => {
  const dir = mkdtempSync(join(tmpdir(), "agent-service-migrate-cmd-"));
  dirs.push(dir);
  const path = join(dir, "agent-service.sqlite");
  const sql = readFileSync(
    join(
      import.meta.dir,
      "../../../../../fixtures/migrations/v0.14/agent-service-v8.sql"
    ),
    "utf8"
  );
  const seed = openWritable(path, WAIT_MS, { strict: true });
  seed.run(sql);
  seed.close();

  const res = migrateAgentServiceStore(path, dir, { staged: true });
  expect(res).toEqual({
    fromVersion: 8,
    migrated: true,
    version: STORE_VERSION,
  });
  expect(existsSync(`${path}-wal`)).toBe(false);
  expect(existsSync(`${path}-shm`)).toBe(false);

  // Pre-v8 store MUST fail explicitly instead of silently returning.
  const preV8Path = join(dir, "pre-v8.sqlite");
  const pre = openWritable(preV8Path, WAIT_MS, { strict: true });
  pre.run("pragma user_version = 5");
  pre.close();
  expect(() => migrateAgentServiceStore(preV8Path, dir)).toThrow(
    "Unsupported agent-service store version 5"
  );

  // Future store MUST fail explicitly.
  const futurePath = join(dir, "future.sqlite");
  const fut = openWritable(futurePath, WAIT_MS, { strict: true });
  fut.run(`pragma user_version = ${STORE_VERSION + 5}`);
  fut.close();
  expect(() => migrateAgentServiceStore(futurePath, dir)).toThrow(
    `Newer agent-service store version ${STORE_VERSION + 5}`
  );
});

it("checkpointToRollbackJournal switches a WAL store to delete mode, restores query_only, and refuses inside writing", () => {
  const { path } = fresh();
  const db = openAgentServiceStore(path);
  try {
    expect(() =>
      writing(db, () => {
        checkpointToRollbackJournal(db);
      })
    ).toThrow("cannot switch journal mode inside a store write");
    expect(db.query("pragma query_only").values()[0]?.[0]).toBe(1);

    checkpointToRollbackJournal(db);

    expect(db.query("pragma journal_mode").values()[0]?.[0]).toBe("delete");
    expect(db.query("pragma query_only").values()[0]?.[0]).toBe(1);
  } finally {
    db.close();
  }
});

it("handed-work-per-ask keeps every row, rowid and record, by its told ask, exactly as a fresh store is shaped", () => {
  const { dir, path } = freshAt(21);
  const db = openWritable(path, WAIT_MS, { strict: true });
  db.run("drop table handed_work");
  db.run(
    "create table handed_work (entry_id integer not null, assignment_id text not null, kind text not null, handed_at text not null, ended_at text, primary key (entry_id, assignment_id))"
  );
  const at = "2026-12-20T10:00:00.000Z";
  const row = (id: number, entry: number, asg: string, record?: object) => {
    db.run(
      "insert into handed_work (rowid, entry_id, assignment_id, kind, handed_at) values (?, ?, ?, 'other', ?)",
      [id, entry, asg, at]
    );
    if (record) {
      db.run("insert into cursor (name, value) values (?, ?)", [
        `work:${entry}:${asg}`,
        JSON.stringify(record),
      ]);
    }
  };
  const result = { at, isFailure: false, readAt: null, text: "Made up." };
  row(3, 1, "asg_a", { ask: "ask_owed", reportsTo: "asg_b" });
  row(5, 1, "asg_b", { ask: "ask_done", deliveredAt: at });
  row(8, 2, "asg_a", { ask: "ask_unread", deliveredAt: at, result });
  row(9, 3, "asg_a");
  row(11, 4, "asg_a", { ask: "ask_twice" });
  row(13, 4, "asg_b", { ask: "ask_twice" });
  db.run("insert into cursor (name, value) values ('workday', 'kept')");
  // SQLite's own default, whatever this build's: the rebuild may not lean on a rename.
  db.run("pragma legacy_alter_table = 0");
  db.close();

  runStoreSteps(path, dir);
  runStoreSteps(path, dir);

  const shapeOf = (store: ReturnType<typeof openWritable>) => ({
    columns: store.query("pragma table_info(handed_work)").all(),
    indexes: store
      .query<{ name: string }, []>(
        "select name from pragma_index_list('handed_work') order by name"
      )
      .all()
      .map((i) => [
        i.name,
        store.query(`pragma index_info(${i.name})`).values(),
      ]),
    triggers: store
      .query(
        "select name, sql from sqlite_master where type = 'trigger' order by name"
      )
      .values(),
  });
  const now = openAgentServiceStore(path);
  const clean = openAgentServiceStore(join(dir, "clean.sqlite"));
  try {
    expect(shapeOf(now)).toEqual(shapeOf(clean));
    expect(
      now
        .query(
          "select rowid, ask, entry_id, assignment_id from handed_work order by rowid"
        )
        .values()
    ).toEqual([
      [3, "ask_owed", 1, "asg_a"],
      [5, "ask_done", 1, "asg_b"],
      [8, "ask_unread", 2, "asg_a"],
      [9, "before:3:asg_a", 3, "asg_a"],
      [11, "before:4:asg_a", 4, "asg_a"],
      [13, "ask_twice", 4, "asg_b"],
    ]);
    expect(
      now
        .query<{ name: string; value: string }, []>(
          "select name, value from cursor where name glob 'work*' order by name"
        )
        .all()
        .map((c) => [c.name, c.value])
    ).toEqual([
      ["work:1:ask_done", JSON.stringify({ ask: "ask_done", deliveredAt: at })],
      [
        "work:1:ask_owed",
        JSON.stringify({ ask: "ask_owed", reportsTo: "asg_b" }),
      ],
      [
        "work:2:ask_unread",
        JSON.stringify({ ask: "ask_unread", deliveredAt: at, result }),
      ],
      ["work:4:ask_twice", JSON.stringify({ ask: "ask_twice" })],
      ["workday", "kept"],
    ]);
    // The triggers still write the rebuilt table.
    writing(now, () => {
      now.run(
        "insert into turn (agent_id, assignment_id, cause, started_at) values ('agt_a', 'asg_a', 'start', ?)",
        [at]
      );
      now.run("update turn set ended_at = ?", [at]);
    });
    expect(
      now
        .query("select count(*) from handed_work where ended_at is not null")
        .values()
    ).toEqual([[4]]);
  } finally {
    now.close();
    clean.close();
  }
});

describe("retired-answer-blocks", () => {
  const fenced = (kind: string, body: unknown) =>
    `\`\`\`life:${kind}\n${JSON.stringify(body)}\n\`\`\``;
  const ref = "life:msg:whatsapp|m(1";
  const table = fenced("table", {
    columns: ["Bead", "Colour", "Bags"],
    from: "life:payments-days:2026-11-01/2026-11-30",
    rows: [
      ["Tila | half", "red_ish", 19],
      ["Round", "[blue]", 14.5],
    ],
    total: 33.5,
  });
  const timeline = fenced("timeline", {
    items: [
      { ref, state: "failure", title: "Bounced", when: "2026-11-05T14:30" },
      {
        detail: "2 * 90 THB",
        state: "waiting",
        stretch: "expected",
        title: "Refund",
        when: "2026-11-12",
      },
      { stretch: "unclear", title: "1. Asked", when: "2026-11-05" },
      { state: "success", title: "Paid", when: "2026-11-02" },
      { state: "cancelled", title: "- Visit", when: "2026-11-20" },
      { state: "done", title: "Packed", when: "2026-11-21" },
    ],
  });
  const paper = fenced("document", {
    from: "life:msg:whatsapp|1",
    kind: "receipt",
    lines: ["2 coffees", 90],
    title: "Cafe",
    total: 90,
  });
  const items = fenced("items", ["life:matter_aaaaaaaaaaaa"]);
  const kept = [
    "  Plain words, | a | b |\n",
    `Two:\n${items}`,
    "How to write ```life:table in words",
    null,
  ];

  it("turns each into Markdown that says the same, once, behind one copy, leaving every other row and column as it was", () => {
    const { dir, path } = freshAt(24);
    const seed = openWritable(path, WAIT_MS, { strict: true });
    for (const answer of [
      `So far:\n${table}\nThat is all.`,
      `${timeline}\n${items}`,
      paper,
      fenced("table", { columns: ["Only"], from: ref, rows: [[1]], total: 1 }),
      "Odd:\n```life:timeline\n{not json\n```",
      ...kept,
    ]) {
      seed.run(
        "insert into thread_entry (asked_at, words, answer, refs) values ('2026-12-01T00:00:00Z', 'Made up?', ?, '[\"msg:whatsapp|1\"]')",
        [answer]
      );
    }
    const others = "select * from thread_entry order by id";
    const before = seed.query<{ answer: string | null }, []>(others).all();
    seed.close();

    runStoreSteps(path, dir);
    runStoreSteps(path, dir);

    const db = openAgentServiceStore(path);
    try {
      const after = db.query<{ answer: string | null }, []>(others).all();
      const answers = after.map((row) => row.answer);
      expect(answers).toEqual([
        `So far:

| Bead | Colour | Bags |
| --- | --- | ---: |
| Tila \\| half | red\\_ish | 19 |
| Round | \\[blue\\] | 14.5 |
| **Total** |  | **33.5** |

[Source](life:payments-days%3A2026-11-01%2F2026-11-30)

That is all.`,
        `- **2026-11-02** Paid (succeeded)
- **2026-11-05** 1\\. Asked (what happened before it is unclear)
- **2026-11-05 14:30** [Bounced](life:msg%3Awhatsapp%7Cm%281) (failed)
- **2026-11-12** Refund (waiting; not happened yet): 2 \\* 90 THB
- **2026-11-20** \\- Visit (cancelled)
- **2026-11-21** Packed (done)

${items}`,
        `**Cafe** (receipt)

- 2 coffees
- 90

**Total: 90**

[Source](life:msg%3Awhatsapp%7C1)`,
        `| Only |
| ---: |
| 1 |
| **Total 1** |

[Source](life:msg%3Awhatsapp%7Cm%281)`,
        "Odd:\n```\n{not json\n```",
        ...kept,
      ]);
      expect(lifeRefsOf(answers[1] ?? "")).toEqual(["msg:whatsapp|m(1"]);
      expect(after.map((row) => ({ ...row, answer: null }))).toEqual(
        before.map((row) => ({ ...row, answer: null }))
      );
      expect(storeVersionOf(db)).toBe(STORE_VERSION);
    } finally {
      db.close();
    }
    expect(
      readdirSync(dir).filter((f) => f.startsWith("agent-service-before-"))
    ).toHaveLength(1);
  });
});

it("a store already at 25 gets the reminder table", () => {
  const { dir, path } = freshAt(25);
  const seed = openWritable(path, WAIT_MS, { strict: true });
  seed.run("drop table reminder");
  seed.close();
  runStoreSteps(path, dir);
  const db = openAgentServiceStore(path);
  try {
    expect(storeVersionOf(db)).toBe(STORE_VERSION);
    expect(db.query("select count(*) as n from reminder").get()).toEqual({
      n: 0,
    });
  } finally {
    db.close();
  }
});

it("a store already at 26 keeps its reminders and gets what Undo needs", () => {
  const { dir, path } = freshAt(26);
  const seed = openWritable(path, WAIT_MS, { strict: true });
  seed.run("alter table reminder drop column before");
  seed.run("alter table reminder drop column answered_at");
  seed.run(
    "insert into reminder (id, said, title, schedule, state, revision, last, created_at) values ('rem_a1', 'x', 'Take your vitamins', '{}', 'open', 1, 'x', 'x')"
  );
  seed.close();
  runStoreSteps(path, dir);
  const db = openAgentServiceStore(path);
  try {
    expect(storeVersionOf(db)).toBe(STORE_VERSION);
    expect(
      db.query("select title, answered_at, before from reminder").all()
    ).toEqual([
      { answered_at: null, before: null, title: "Take your vitamins" },
    ]);
  } finally {
    db.close();
  }
});

it("a store already at 28 keeps its assignments, which wait for no reminder", () => {
  const { dir, path } = freshAt(28);
  const seed = openWritable(path, WAIT_MS, { strict: true });
  seed.run("drop index if exists assignment_reminder");
  seed.run("alter table assignment drop column reminder_id");
  seed.run(
    "insert into agent (id, name, runtime, brief, folder, status, created_at) values ('agt_a1', 'Test', 'fake', '', 'x', 'active', 'x')"
  );
  seed.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, wait_until) values ('asg_a1', 'agt_a1', 'x', 'owner', 'x')"
  );
  seed.close();
  runStoreSteps(path, dir);
  runStoreSteps(path, dir);
  const db = openAgentServiceStore(path);
  try {
    expect(storeVersionOf(db)).toBe(STORE_VERSION);
    expect(db.query("select id, reminder_id from assignment").all()).toEqual([
      { id: "asg_a1", reminder_id: null },
    ]);
  } finally {
    db.close();
  }
});

it("a store already at 29 gets session.is_reads backfilled from why_ended='reads' and life-reads- refs", () => {
  const { dir, path } = freshAt(29);
  const seed = openWritable(path, WAIT_MS, { strict: true });
  seed.run("alter table session drop column is_reads");
  seed.run(
    `insert into session (agent_id, runtime, ref, link, started_at, ended_at, why_ended) values
      ('agt_a1', 'fake', 'ses_full', 'l1', 'x', null, null),
      ('agt_a1', 'fake', 'ses_reads_old', 'l2', 'x', 'x', 'reads'),
      ('agt_a1', 'fake', 'life-reads-1', 'l3', 'x', 'x', 'fresh')`
  );
  seed.close();
  runStoreSteps(path, dir);
  runStoreSteps(path, dir);
  const db = openAgentServiceStore(path);
  try {
    expect(storeVersionOf(db)).toBe(STORE_VERSION);
    expect(
      db.query("select ref, is_reads from session order by rowid").all()
    ).toEqual([
      { is_reads: 0, ref: "ses_full" },
      { is_reads: 1, ref: "ses_reads_old" },
      { is_reads: 1, ref: "life-reads-1" },
    ]);
  } finally {
    db.close();
  }
});

test("only the old Pi flash alias changes across a restart", () => {
  const { path, dir } = fresh();
  stamp(
    path,
    STORE_VERSION -
      STORE_STEPS.length +
      STORE_STEPS.findIndex((step) => step.id === "retired-openrouter-models")
  );
  const db = openWritable(path, WAIT_MS, { strict: true });
  db.run(`insert into agent (id, brief, runtime, folder, model, status, created_at) values
 ('agt_old','b','pi','/tmp','flash','active','2026-12-01T00:00:00Z'),
 ('agt_new','b','pi','/tmp','openrouter/anthropic/claude-opus-5.6','active','2026-12-01T00:00:00Z')`);
  db.close();
  for (let i = 0; i < 2; i += 1) {
    migrateAgentServiceStore(path, dir);
    const reopened = openAgentServiceStore(path);
    try {
      expect(
        reopened.query("select model from agent order by id").all()
      ).toEqual([
        { model: "openrouter/anthropic/claude-opus-5.6" },
        { model: "openrouter/deepseek/deepseek-v4.1-flash-1214" },
      ]);
    } finally {
      reopened.close();
    }
  }
});
