import "../../../test-data/only-in-tests";
import { Database } from "bun:sqlite";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  ENDED_WITHOUT_RESULT,
  FAILED_WITHOUT_RESULT,
  SCHEMA,
} from "../../../agent-service-reads/agent-service-schema";
import { embeddedT3Dir } from "../../../core/platform";
import type { T3Client } from "./t3-client";
import { REAL_T3_CLIENT_DEPS, T3CallFailed, t3ClientOf } from "./t3-client";
import {
  embeddedT3FilesOf,
  REAL_T3_SERVER_DEPS,
  startT3Server,
} from "./t3-server";
import { LIFE_THREAD_GROUP, tidyThreadList } from "./t3-thread-list";

const AT = "2026-12-30T10:00:00.000Z";

let life: Database;
let t3: Database;
let base: string;
let sent: Record<string, unknown>[];

beforeEach(() => {
  life = new Database(":memory:");
  life.run(SCHEMA);
  base = mkdtempSync(join(tmpdir(), "life-thread-list-"));
  mkdirSync(join(base, "userdata"));
  t3 = new Database(join(base, "userdata", "statev2.sqlite"));
  t3.run(
    "create table orchestration_v2_projection_threads (thread_id text, updated_at text, archived_at text, deleted_at text, payload_json text)"
  );
  sent = [];
});

afterEach(() => {
  life.close();
  t3.close();
  rmSync(base, { recursive: true });
});

const thread = (id: string, payload: Record<string, unknown> = {}) =>
  t3.run(
    "insert into orchestration_v2_projection_threads values (?, ?, null, null, ?)",
    [id, AT, JSON.stringify({ settledOverride: null, ...payload })]
  );

/** One turn of assignment `job` in thread `session`; `outcome` undefined: the job is still open. */
const turn = (
  session: string,
  job: string,
  outcome?: string | null,
  o: { isRunning?: true; role?: string } = {}
) => {
  life.run(
    "insert or ignore into agent (id, brief, runtime, folder, status, role, created_at) values (?, '', 'claude', '', 'active', ?, ?)",
    [`agt_${job}`, o.role ?? null, AT]
  );
  life.run(
    "insert or replace into assignment (id, agent_id, opened_at, opened_by, wait_until, closed_at, outcome) values (?, ?, ?, 'agent_service', ?, ?, ?)",
    [
      job,
      `agt_${job}`,
      AT,
      AT,
      outcome === undefined ? null : AT,
      outcome ?? null,
    ]
  );
  life.run(
    "insert into turn (agent_id, assignment_id, session, cause, started_at, ended_at) values (?, ?, ?, 'event', ?, ?)",
    [`agt_${job}`, job, session, AT, o.isRunning ? null : AT]
  );
};

const tidy = async () => {
  await tidyThreadList(
    life,
    {
      dispatch: (c) => {
        sent.push(c);
        return Promise.resolve();
      },
    },
    base
  );
};
const threadsSent = (type: string) =>
  sent.filter((c) => c.type === type).map((c) => c.threadId);

test("a thread settles once its work is done, and stays while any is open, running or without a result", async () => {
  for (const id of [
    "finished",
    "waiting",
    "running",
    "failed",
    "gave-up",
    "never-started",
    "plugin",
  ]) {
    thread(id);
  }
  turn("finished", "a", "Reply sent.");
  turn("waiting", "b");
  turn("running", "c", "Reply sent.", { isRunning: true });
  turn("failed", "d", FAILED_WITHOUT_RESULT);
  turn("gave-up", "e", ENDED_WITHOUT_RESULT);
  turn("never-started", "f", null);
  turn("plugin", "g", "Plugin chat", { role: "plugin_chat" });
  await tidy();
  expect(sent.filter((c) => c.type === "thread.auto-settle")).toEqual([
    { snapshotAt: AT, threadId: "finished", type: "thread.auto-settle" },
  ]);
});

test("work that went on in another thread leaves the old one done, and a turn with no thread yet does not", async () => {
  thread("old-ask-life");
  thread("ask-life");
  turn("old-ask-life", "main", undefined, { role: "main" });
  turn("ask-life", "main", undefined, { role: "main" });
  life.run(
    "insert into turn (agent_id, assignment_id, cause, started_at) values ('agt_main', 'main', 'main_ask', ?)",
    [AT]
  );
  await tidy();
  expect(threadsSent("thread.auto-settle")).toEqual(["old-ask-life"]);
});

test("every listed thread of Life's joins its one group, and no other thread does", async () => {
  thread("life");
  thread("his-own");
  thread("settled", { settledOverride: "settled" });
  turn("life", "a");
  turn("settled", "b", "Done.");
  await tidy();
  expect(sent).toEqual([
    {
      expectedGroup: null,
      group: LIFE_THREAD_GROUP,
      threadId: "life",
      type: "thread.group.set",
    },
  ]);
});

test("his own choices in T3 stand: taken out of the group, grouped elsewhere, pinned, snoozed, reopened, auto-settle off", async () => {
  thread("ungrouped", { group: null });
  thread("elsewhere", { group: { id: "his", name: "His" } });
  thread("pinned", { pinnedAt: AT });
  thread("reopened", { settledOverride: "active" });
  thread("snoozed", { snoozedUntil: "2999-01-01T00:00:00.000Z" });
  thread("awake-again", { snoozedUntil: AT });
  thread("kept", { autoSettleDisabledAt: AT });
  for (const id of [
    "ungrouped",
    "elsewhere",
    "pinned",
    "reopened",
    "snoozed",
    "awake-again",
    "kept",
  ]) {
    turn(id, id, "Done.");
  }
  await tidy();
  expect(threadsSent("thread.group.set")).toEqual([
    "pinned",
    "reopened",
    "snoozed",
    "awake-again",
    "kept",
  ]);
  expect(threadsSent("thread.auto-settle")).toEqual([
    "ungrouped",
    "elsewhere",
    "awake-again",
  ]);
});

test("a refusal by T3 holds no other thread; a refused group is not asked again, a refused settle is", async () => {
  for (const id of ["refused-1", "refused-2"]) {
    thread(id);
    turn(id, id, "Done.");
  }
  const refusing = {
    dispatch: (c: Record<string, unknown>) => {
      sent.push(c);
      return Promise.reject(new T3CallFailed("no", "refused"));
    },
  };
  await tidyThreadList(life, refusing, base);
  expect(threadsSent("thread.group.set")).toEqual(["refused-1", "refused-2"]);
  await tidyThreadList(life, refusing, base);
  expect(threadsSent("thread.group.set")).toEqual(["refused-1", "refused-2"]);
  expect(threadsSent("thread.auto-settle")).toEqual([
    "refused-1",
    "refused-2",
    "refused-1",
    "refused-2",
  ]);
});

const BUILT = embeddedT3Dir();

test.skipIf(BUILT === undefined)(
  "the real embedded T3 takes both commands, once each, and a reopened thread stays open",
  async () => {
    const real = mkdtempSync(join(tmpdir(), "life-thread-list-t3-"));
    const probe = Bun.serve({ fetch: () => new Response(), port: 0 });
    const { port } = probe;
    await probe.stop(true);
    const server = await startT3Server(REAL_T3_SERVER_DEPS, {
      base: join(real, "t3"),
      env: { HOME: real, PATH: "/usr/bin:/bin", SHELL: "/bin/sh" },
      files: embeddedT3FilesOf(BUILT ?? ""),
      port,
      settings: { mcpServers: {}, toolHooks: [] },
    });
    const client = t3ClientOf(server, REAL_T3_CLIENT_DEPS);
    try {
      await client.createProject("p", "Life", real);
      await client.dispatch({
        branch: null,
        createdBy: "user",
        creationSource: "server",
        interactionMode: "default",
        modelSelection: { instanceId: "codex", model: "made-up" },
        projectId: "p",
        runtimeMode: "full-access",
        threadId: "done",
        title: "Life · Done",
        type: "thread.create",
        worktreePath: null,
      });
      turn("done", "a", "Done.");
      const counted: Pick<T3Client, "dispatch"> = {
        dispatch: (c) => {
          sent.push(c);
          return client.dispatch(c);
        },
      };
      const threadNow = (): unknown => {
        const store = new Database(
          join(real, "t3", "userdata", "statev2.sqlite"),
          { readonly: true }
        );
        const row = store
          .query<{ payload: string }, []>(
            "select payload_json as payload from orchestration_v2_projection_threads where thread_id = 'done'"
          )
          .get();
        store.close();
        return JSON.parse(row?.payload ?? "null");
      };
      await tidyThreadList(life, counted, join(real, "t3"));
      expect(threadNow()).toMatchObject({
        group: LIFE_THREAD_GROUP,
        settledOverride: "settled",
      });
      await client.dispatch({
        reason: "user",
        threadId: "done",
        type: "thread.unsettle",
      });
      await client.dispatch({
        group: null,
        threadId: "done",
        type: "thread.group.set",
      });
      await tidyThreadList(life, counted, join(real, "t3"));
      expect(threadNow()).toMatchObject({
        group: null,
        settledOverride: "active",
      });
      expect(sent).toHaveLength(2);
    } finally {
      client.close();
      await server.stop();
      rmSync(real, { force: true, recursive: true });
    }
  },
  60_000
);
