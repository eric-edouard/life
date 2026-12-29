import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";

import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { handedEntriesOfAsks } from "../../agent-service-reads/handed-work-reads";
import { ASK_TOLD } from "../../events/events";
import {
  forwardedAskReceiptOf,
  screenOf,
  threadEntryScreenOf,
} from "../store/forwarded-ask-reads";
import { forwardedWordsOf } from "./forwarded-ask";

test("screenOf parses valid screen JSON and omits absent values", () => {
  expect(screenOf(null)).toEqual({});
  expect(screenOf(undefined)).toEqual({});
  expect(screenOf("")).toEqual({});
  expect(
    screenOf(JSON.stringify({ open: "matter:mat_x", tab: "messaging" }))
  ).toEqual({
    screen: { open: "matter:mat_x", tab: "messaging" },
  });
});

test("store reads return ask receipt, handed entry id, and entry screen", () => {
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  db.run(
    "insert into agent (id, brief, folder, runtime, status, created_at) values ('agt_1', 'brief', '/tmp/a', 'codex', 'active', '2026-12-20T00:00:00Z')"
  );
  db.run(
    "insert into assignment (id, agent_id, opened_at, opened_by, matter_id) values ('asg_1', 'agt_1', '2026-12-20T00:00:00Z', 'owner', 'mat_1')"
  );
  db.run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values ('asg_1', 'ask_1', ?, '{\"ask\":\"ask_1\"}', '2026-12-20T00:00:00Z')",
    [ASK_TOLD]
  );
  db.run(
    "insert into thread_entry (id, asked_at, words, screen) values (7, '2026-12-20T00:00:00Z', 'check this', '{\"tab\":\"messaging\"}')"
  );
  db.run(
    "insert into handed_work (ask, entry_id, assignment_id, kind, handed_at) values ('ask_0', 7, 'asg_1', 'other', '2026-12-20T00:01:00Z')"
  );

  expect(forwardedAskReceiptOf(db, "ask_1")).toEqual({
    assignment_id: "asg_1",
    rowid: 1,
  });
  expect(forwardedAskReceiptOf(db, "ask_missing")).toBeNull();
  expect(
    handedEntriesOfAsks(db, [
      { id: "first", assignment: "asg_1", at: "2026-12-20T00:01:00Z" },
      { id: "missing", assignment: "asg_1", at: "2026-12-20T00:02:00Z" },
    ])
  ).toEqual(new Map([["first", 7]]));
  expect(threadEntryScreenOf(db, 7)).toBe('{"tab":"messaging"}');
  expect(threadEntryScreenOf(db, 99)).toBeUndefined();
});

test("forwardedWordsOf ignores non-ask events and payloads without string ask", () => {
  const db = new Database(":memory:", { strict: true });
  db.run(SCHEMA);
  const service = { db, runtimes: {} };
  expect(
    forwardedWordsOf(service, { id: "asg_1" }, [
      { name: "message.received", payload: JSON.stringify({ ask: "ask_1" }) },
      { name: ASK_TOLD, payload: JSON.stringify({}) },
      { name: ASK_TOLD, payload: JSON.stringify({ ask: "ask_missing" }) },
    ])
  ).toEqual([]);
});
