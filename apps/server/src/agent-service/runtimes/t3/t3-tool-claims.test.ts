import { Database } from "bun:sqlite";
import { afterEach, expect, test } from "bun:test";

import {
  issueChildTurnCredential,
  issueTurnCredential,
  revokeAgentTurnCredentials,
  revokeTurnCredential,
  verifyTurnCredential,
} from "../session-tool-credentials";
import type { T3ThreadRecord } from "./t3-tool-claims";
import {
  armT3Tools,
  claimT3Tools,
  disarmT3Tools,
  readT3With,
  t3BridgeSecret,
} from "./t3-tool-claims";

// A delegated thread's bridge claims through its armed root by T3 lineage: a key of its own, bound to the run of the
// turn live when T3 made it (T3's `subagents[]` record), revoked with that turn; never the root's key, never a later
// turn's.

const secret = t3BridgeSecret();
const db = new Database(":memory:");
const issue = (turnKey: string) => issueChildTurnCredential(db, turnKey);
const threads: Record<string, T3ThreadRecord> = {};
/** The T3 run of the live turn on thread-root, as the runtime's follower knows it. */
let rootRun: string | undefined;
const recordOf = (id: string) => {
  threads[id] ??= {
    parentThreadId: null,
    relationshipToParent: null,
    tasks: [],
  };
  return threads[id];
};
/** T3 made thread `id` as a task of `parent`'s run `runId` (`relationship` its lineage). */
const made = (
  id: string,
  parent: string,
  runId: string,
  relationship = "subagent"
) => {
  Object.assign(recordOf(id), {
    parentThreadId: parent,
    relationshipToParent: relationship,
  });
  recordOf(parent).tasks.push({ childThreadId: id, runId });
};
/** Arms thread-root for turn `turnId`, whose T3 run is `run-<turnId>`, with a live grant, as the runtime does. */
const armTurn = (turnId: number) => {
  const grant = issueTurnCredential(db, {
    agentId: "agt_test",
    assignmentId: "asg_test",
    power: "full",
    turnId,
  });
  armT3Tools("thread-root", "agt_test", grant.key);
  rootRun = `run-${turnId}`;
  return grant;
};
const claim = (thread: string, door = "mcp") =>
  claimT3Tools(thread, door, secret, issue);
const readNow = () =>
  readT3With({
    armedRuns: (id) =>
      id === "thread-root" && rootRun !== undefined ? [rootRun] : [],
    thread: (id) => Promise.resolve(threads[id]),
  });

afterEach(() => {
  disarmT3Tools("thread-root");
  revokeAgentTurnCredentials(db, "agt_test");
  readT3With(undefined);
  rootRun = undefined;
  for (const k of Object.keys(threads)) {
    Reflect.deleteProperty(threads, k);
  }
});

test("(a) a fresh child of the live turn's run, and its own child, get distinct keys of that turn; the root's key is never returned", async () => {
  readNow();
  const root = armTurn(1);
  made("thread-child", "thread-root", "run-1");
  made("thread-grandchild", "thread-child", "run-child");
  const child = await claim("thread-child");
  expect(child?.agentId).toBe("agt_test");
  expect(child?.key).toMatch(/^trn_/);
  expect(child?.key).not.toBe(root.key);
  // Its key authenticates as the root turn's grant: the same turn, assignment, subject and power.
  expect(verifyTurnCredential(db, "agt_test", child?.key ?? "")).toBe(root);
  // Its second door shares its key; a door claimed twice gets nothing.
  expect((await claim("thread-child", "reads"))?.key).toBe(child?.key);
  expect(await claim("thread-child")).toBeUndefined();
  const grandchild = await claim("thread-grandchild");
  expect(grandchild?.key).not.toBe(child?.key);
  expect(grandchild?.key).not.toBe(root.key);
  expect(verifyTurnCredential(db, "agt_test", grandchild?.key ?? "")).toBe(
    root
  );
  // The root's own bridge still claims its own key.
  expect((await claim("thread-root"))?.key).toBe(root.key);
  expect(
    await claimT3Tools("thread-child", "mcp", "wrong", issue)
  ).toBeUndefined();
});

test("(b) a root re-armed during the child's lookup gives it nothing", async () => {
  const read = Promise.withResolvers<T3ThreadRecord | undefined>();
  armTurn(1);
  made("thread-child", "thread-root", "run-1");
  readT3With({
    armedRuns: () => (rootRun === undefined ? [] : [rootRun]),
    thread: (id) =>
      id === "thread-child" ? read.promise : Promise.resolve(threads[id]),
  });
  const pending = claim("thread-child");
  armTurn(2);
  // Even were T3 to name the new run, the arming the lookup began under is gone.
  recordOf("thread-root").tasks.push({
    childThreadId: "thread-child",
    runId: "run-2",
  });
  read.resolve(threads["thread-child"]);
  expect(await pending).toBeUndefined();
});

test("(c) a child of turn 1 reconnecting once turn 2 is armed is refused", async () => {
  readNow();
  armTurn(1);
  made("thread-child", "thread-root", "run-1");
  expect(await claim("thread-child")).toBeDefined();
  armTurn(2);
  expect(await claim("thread-child")).toBeUndefined();
  expect(await claim("thread-child", "reads")).toBeUndefined();
});

test("(d) revoking the root turn revokes its children's keys, and a revoked turn issues none", async () => {
  readNow();
  const root = armTurn(1);
  made("thread-child", "thread-root", "run-1");
  made("thread-other-child", "thread-root", "run-1");
  const child = await claim("thread-child");
  expect(verifyTurnCredential(db, "agt_test", child?.key ?? "")).toBe(root);
  revokeTurnCredential(db, root.turnId);
  expect(
    verifyTurnCredential(db, "agt_test", child?.key ?? "")
  ).toBeUndefined();
  // Still armed (the runtime disarms at the run's end), but its turn is gone: no key for a new child.
  expect(await claim("thread-other-child")).toBeUndefined();
});

test("(e) a child made by turn 1's run that first claims under turn 2 is refused", async () => {
  readNow();
  armTurn(1);
  made("thread-child", "thread-root", "run-1");
  armTurn(2);
  expect(await claim("thread-child")).toBeUndefined();
});

test("a child of a run Life didn't start on the root's thread (T3's own wake) is refused", async () => {
  readNow();
  armTurn(1);
  made("thread-child", "thread-root", "run-wake");
  expect(await claim("thread-child")).toBeUndefined();
});

test("a child is refused once the root's turn ended", async () => {
  readNow();
  armTurn(1);
  made("thread-child", "thread-root", "run-1");
  disarmT3Tools("thread-root");
  expect(await claim("thread-child")).toBeUndefined();
});

test("an unrelated thread, a fork of the root and a subagent T3 holds no task for are refused", async () => {
  readNow();
  armTurn(1);
  recordOf("thread-other");
  made("thread-fork", "thread-root", "run-1", "fork");
  Object.assign(recordOf("thread-orphan"), {
    parentThreadId: "thread-root",
    relationshipToParent: "subagent",
  });
  expect(await claim("thread-other")).toBeUndefined();
  expect(await claim("thread-fork")).toBeUndefined();
  expect(await claim("thread-orphan")).toBeUndefined();
  expect(await claim("thread-unknown")).toBeUndefined();
});

test("what can't be read refuses: no reads, a failed read, no record, no known run, no issuer", async () => {
  armTurn(1);
  made("thread-child", "thread-root", "run-1");
  expect(await claim("thread-child")).toBeUndefined();
  readT3With({
    armedRuns: () => (rootRun === undefined ? [] : [rootRun]),
    thread: () => Promise.reject(new Error("T3 is down")),
  });
  expect(await claim("thread-child")).toBeUndefined();
  readT3With({
    armedRuns: () => (rootRun === undefined ? [] : [rootRun]),
    thread: () => Promise.resolve(undefined),
  });
  expect(await claim("thread-child")).toBeUndefined();
  readT3With({
    armedRuns: () => [],
    thread: (id) => Promise.resolve(threads[id]),
  });
  expect(await claim("thread-child")).toBeUndefined();
  readT3With({
    armedRuns: () => {
      throw new Error("no follower");
    },
    thread: (id) => Promise.resolve(threads[id]),
  });
  expect(await claim("thread-child")).toBeUndefined();
  readNow();
  expect(await claimT3Tools("thread-child", "mcp", secret)).toBeUndefined();
  expect((await claim("thread-child"))?.key).toMatch(/^trn_/);
});
