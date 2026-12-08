import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CHAT_CHANGES_SCHEMA, readSyncState } from "./chat-changes";

// What the gateway reads of chat-sync's file: the facts that move a row, never typing; each network's reach.

test("typing never moves the chat list's seq; a receipt does, and names its chat; a network with no row yet is ok", () => {
  const dir = mkdtempSync(join(tmpdir(), "chat-changes-"));
  const path = join(dir, "chat-changes.sqlite");
  try {
    expect(readSyncState(0, ["whatsapp"], path)).toEqual({
      moved: [],
      reach: new Map([["whatsapp", { state: "ok" }]]),
      seq: 0,
    });
    const db = new Database(path);
    db.run(CHAT_CHANGES_SCHEMA);
    const add = db.prepare(
      "insert into changes (at, chat, source, changes) values ('2026-12-09T10:00:00.000Z', ?, ?, ?)"
    );
    add.run("chat:whatsapp|a", "whatsapp", '["receipt"]');
    add.run("chat:whatsapp|b", "whatsapp", '["typing"]');
    db.run(
      "insert into network_reach (source, state, why) values ('line', 'signed_out', 'LINE is signed out')"
    );
    db.close();
    expect(readSyncState(0, ["whatsapp", "line"], path)).toEqual({
      moved: [{ chat: "chat:whatsapp|a", source: "whatsapp" }],
      reach: new Map([
        ["whatsapp", { state: "ok" }],
        ["line", { state: "signed_out", why: "LINE is signed out" }],
      ]),
      seq: 1,
    });
    expect(readSyncState(1, [], path).moved).toEqual([]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
