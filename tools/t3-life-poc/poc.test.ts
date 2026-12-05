// Proof of concept: not part of Life (README.md). The watcher's decisions without the connector or T3.
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pollsOf } from "./event-routes";
import {
  collectMatters,
  isBatchDue,
  isDue,
  isMattersBatchOnOf,
  MAIN_EVERY_MS,
  QUIET_MS,
  type State,
} from "./poc";
import { holdChangesOf, readHisMessages } from "./step-ins";
import { summaryOf, unwokenOf, type Wake, wakesOfDay } from "./wakes";

const fresh = (): State => ({
  cursors: {},
  fired: {},
  held: {},
  matters: {},
  pending: {},
  refused: {},
});
const matter = (id: string, status = "moving") => ({
  id,
  name: `Errand ${id}`,
  status,
});

test("a deadline wakes once", () => {
  const wait = { until: "2030-01-01T00:00:00Z" };
  const after = Date.parse("2030-01-01T00:00:01Z");
  expect(isDue(wait, undefined, after - 2000)).toBe(false);
  expect(isDue(wait, undefined, after)).toBe(true);
  expect(isDue(wait, wait.until, after)).toBe(false);
  expect(isDue({}, undefined, after)).toBe(false);
});

test("matters: the first read is a baseline; a new or changed one no wait covers is batched, sent after quiet", () => {
  const s = fresh();
  collectMatters(s, [matter("m1")], new Set(), 0);
  expect(s.pending).toEqual({});
  collectMatters(s, [matter("m1"), matter("m2")], new Set(), 1000);
  collectMatters(s, [matter("m1", "stuck"), matter("m2")], new Set(), 2000);
  collectMatters(
    s,
    [matter("m1", "stuck"), matter("m3"), { ...matter("m4"), agent: {} }],
    new Set(["m3"]),
    3000
  );
  expect(Object.keys(s.pending).sort()).toEqual(["m1", "m2"]);
  expect(isBatchDue(s, 2000 + QUIET_MS - 1)).toBe(false);
  s.lastMainAt = 2000 + QUIET_MS - MAIN_EVERY_MS + 1;
  expect(isBatchDue(s, 2000 + QUIET_MS)).toBe(false);
  expect(isBatchDue(s, 2000 + MAIN_EVERY_MS)).toBe(true);
});

test("the summary counts wakes per day, thread and cause", () => {
  expect(
    summaryOf([
      {
        at: "2030-01-01T08:00:00Z",
        cause: "message",
        events: ["e1"],
        lagMs: 4000,
        thread: "t1",
      },
      {
        at: "2030-01-01T09:00:00Z",
        cause: "message",
        events: ["e2"],
        lagMs: 8000,
        thread: "t1",
      },
      {
        at: "2030-01-01T10:00:00Z",
        cause: "deadline",
        events: [],
        thread: "t1",
      },
    ])
  ).toEqual([
    "2030-01-01  t1  message  2 wakes  lag median 8s, max 8s",
    "2030-01-01  t1  deadline  1 wakes",
  ]);
});

test("his holds on owned matters: logged when they begin and end, once each", () => {
  const s = fresh();
  const threads = () => ["t1"];
  expect(holdChangesOf(s.held, { m1: undefined }, threads, "x")).toEqual([]);
  expect(
    holdChangesOf(s.held, { m1: "2030-01-01T08:00:00Z" }, threads, "x")
  ).toEqual([
    { at: "2030-01-01T08:00:00Z", kind: "took", matter: "m1", threads: ["t1"] },
  ]);
  expect(
    holdChangesOf(s.held, { m1: "2030-01-01T08:00:00Z" }, threads, "x")
  ).toEqual([]);
  expect(
    holdChangesOf(s.held, { m1: undefined }, threads, "2030-01-02T00:00:00Z")
  ).toEqual([
    {
      at: "2030-01-02T00:00:00Z",
      kind: "handed_back",
      matter: "m1",
      threads: ["t1"],
    },
  ]);
});

test("his own messages: only his typing in this POC's sessions, after the cursor", () => {
  const path = join(mkdtempSync(join(tmpdir(), "poc-")), "store.sqlite");
  const db = new Database(path);
  db.run(
    "create table orchestration_v2_projection_threads (thread_id text, project_id text, title text)"
  );
  db.run(
    "create table orchestration_v2_projection_messages (message_id text, thread_id text, role text, created_at text, payload_json text)"
  );
  db.run(
    "insert into orchestration_v2_projection_threads values ('t1', 'p', 'Life: errand'), ('t2', 'p', 'Other'), ('t3', 'q', 'Life: x')"
  );
  const msg = (id: string, thread: string, at: string, by: string) =>
    db.run(
      "insert into orchestration_v2_projection_messages values (?, ?, 'user', ?, ?)",
      [id, thread, at, JSON.stringify({ createdBy: by, text: `hi ${id}` })]
    );
  msg("a", "t1", "2030-01-01T01:00:00Z", "user");
  msg("b", "t1", "2030-01-01T02:00:00Z", "agent");
  msg("c", "t2", "2030-01-01T03:00:00Z", "user");
  msg("d", "t3", "2030-01-01T04:00:00Z", "user");
  msg("e", "t1", "2030-01-01T05:00:00Z", "user");
  db.close();
  expect(readHisMessages(path, "p", "").map((m) => m.text)).toEqual([
    "hi a",
    "hi e",
  ]);
  expect(readHisMessages(path, "p", "2030-01-01T01:00:00Z")).toEqual([
    {
      at: "2030-01-01T05:00:00Z",
      kind: "typed",
      text: "hi e",
      thread: "t1",
      title: "Life: errand",
    },
  ]);
});

test("a wait's cost: the message wakes of its thread in the last 24 hours", () => {
  const now = Date.parse("2026-12-04T12:00:00Z");
  const w = (at: string, cause: Wake["cause"], thread = "t1"): Wake => ({
    at,
    cause,
    events: [],
    thread,
  });
  const wakes = [
    w("2026-12-03T11:00:00Z", "message"),
    w("2026-12-04T09:00:00Z", "message"),
    w("2026-12-04T10:00:00Z", "deadline"),
    w("2026-12-04T11:00:00Z", "message", "t2"),
    w("2026-12-04T11:30:00Z", "message"),
  ];
  expect(wakesOfDay(wakes, "t1", now)).toBe(2);
});

test("a filter polls its events: payments alone their own, a chat its messages and calls, words its messages only", () => {
  const names = (f: Record<string, unknown>) =>
    pollsOf(f).map((p) => [p.name, p.args]);
  expect(
    names({ above: 100, channels: ["payments"], quantity: "eur_out" })
  ).toEqual([["payment.booked", { above: 100, quantity: "eur_out" }]]);
  expect(names({ chat: "1@s.whatsapp.net" })).toEqual([
    ["message.received", { chat: "1@s.whatsapp.net" }],
    ["call.ended", { chat: "1@s.whatsapp.net" }],
  ]);
  expect(names({ channels: ["mail", "whatsapp"], person: "Test Ana" })).toEqual(
    [
      [
        "message.received",
        { channels: ["mail", "whatsapp"], person: "Test Ana" },
      ],
      ["call.ended", { channels: ["whatsapp"], person: "Test Ana" }],
    ]
  );
  expect(names({ channels: ["mail"], person: "Test Ana" })).toHaveLength(1);
  expect(names({ chat: "x", text_matches: "zort" })).toHaveLength(1);
  expect(names({ channels: ["phone"], person: "Test Ana" })).toEqual([
    ["call.ended", { channels: ["phone"], person: "Test Ana" }],
  ]);
});

test("a mixed filter polls each event channel that can match it, without a message's keys, and its apps as before", () => {
  const names = (f: Record<string, unknown>) =>
    pollsOf(f).map((p) => [p.name, p.args]);
  expect(
    names({
      channels: ["whatsapp", "voice", "payments"],
      from_me: false,
      person: "Test Ana",
    })
  ).toEqual([
    ["conversation.recorded", { person: "Test Ana" }],
    [
      "message.received",
      { channels: ["whatsapp"], from_me: false, person: "Test Ana" },
    ],
    ["call.ended", { channels: ["whatsapp"], person: "Test Ana" }],
  ]);
  expect(names({ channels: ["voice"], chat: "x" })).toEqual([]);
});

test("an event already woken for a thread is never sent to it again (a crash before the state's save)", () => {
  const at = "2030-01-01T00:00:00Z";
  const wakes: Wake[] = [
    { at, cause: "message", events: ["e1"], thread: "t1" },
    { at, cause: "matters", events: ["m1"], thread: "t1" },
  ];
  expect(unwokenOf(wakes, "t1", ["e1", "e2", "m1"])).toEqual(["e2", "m1"]);
  expect(unwokenOf(wakes, "t2", ["e1"])).toEqual(["e1"]);
});

test("watch --no-matters turns off the matters batch only", () => {
  expect(isMattersBatchOnOf([])).toBe(true);
  expect(isMattersBatchOnOf(["--no-matters"])).toBe(false);
});
