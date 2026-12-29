import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isT3ThreadPurged } from "./t3-purge";

test("purge requires the last marker and no messages, and fails closed on a lock or changed schema", () => {
  const base = mkdtempSync(join(tmpdir(), "life-purge-"));
  const check = (accepted = true) => isT3ThreadPurged("t", accepted, base);
  expect(check()).toBe(false);
  mkdirSync(join(base, "userdata"));
  const db = new Database(join(base, "userdata", "statev2.sqlite"));
  try {
    expect(check()).toBe(false);
    db.run(
      "create table orchestration_v2_projection_threads(thread_id,title,deleted_at)"
    );
    db.run("create table orchestration_v2_projection_messages(thread_id)");
    expect(check()).toBe(false);
    db.run(
      "create table orchestration_v2_projection_provider_sessions(thread_id,payload_json)"
    );
    expect(check(false)).toBe(false);
    expect(check()).toBe(true);
    db.run(
      "insert into orchestration_v2_projection_provider_sessions values ('t',json_object('lastError','quoted'))"
    );
    expect(check()).toBe(false);
    db.run(
      "update orchestration_v2_projection_provider_sessions set thread_id='other'"
    );
    expect(check()).toBe(true);
    db.run("insert into orchestration_v2_projection_messages values ('t')");
    expect(check()).toBe(false);
    db.run(
      "insert into orchestration_v2_projection_threads values ('t','Deleted thread','now')"
    );
    expect(check()).toBe(false);
    db.run("delete from orchestration_v2_projection_messages");
    expect(check(false)).toBe(true);
    db.run(
      "insert into orchestration_v2_projection_provider_sessions values ('t',json_object('lastError','quoted'))"
    );
    expect(check(false)).toBe(false);
    db.run(
      "update orchestration_v2_projection_provider_sessions set payload_json=json_remove(payload_json,'$.lastError') where thread_id='t'"
    );
    expect(check(false)).toBe(true);
    db.run("begin exclusive");
    expect(check()).toBe(false);
    db.run("rollback");
    db.run("update orchestration_v2_projection_threads set title='Side chat'");
    expect(check()).toBe(false);
    db.run(
      "update orchestration_v2_projection_threads set title='Deleted thread',deleted_at=null"
    );
    expect(check()).toBe(false);
    db.run(
      "alter table orchestration_v2_projection_threads rename column title to subject"
    );
    expect(check()).toBe(false);
  } finally {
    db.close();
    rmSync(base, { recursive: true, force: true });
  }
});
