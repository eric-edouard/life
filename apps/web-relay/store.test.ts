import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { openStore } from "./store";

test("openStore creates names without last_seen and inserts rows", () => {
  const dir = mkdtempSync(join(tmpdir(), "web-relay-store-"));
  const path = join(dir, "relay.db");
  try {
    const store = openStore(path);
    store.add("sam", "mac-1", "acct-1", "2026-12-25T00:00:00.000Z");
    expect(store.byName("sam")).toMatchObject({
      account_uri: "acct-1",
      created_at: "2026-12-25T00:00:00.000Z",
      mac_id: "mac-1",
      name: "sam",
    });
    const db = new Database(path, { readonly: true });
    const cols = db
      .query<{ name: string }, []>("PRAGMA table_info(names)")
      .all()
      .map((c) => c.name);
    db.close();
    expect(cols).not.toContain("last_seen");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("openStore drops legacy names.last_seen column while preserving existing rows", () => {
  const dir = mkdtempSync(join(tmpdir(), "web-relay-store-migrate-"));
  const path = join(dir, "relay.db");
  try {
    const legacy = new Database(path, { create: true });
    legacy.run(`CREATE TABLE names (
      name TEXT PRIMARY KEY,
      mac_id TEXT NOT NULL UNIQUE,
      account_uri TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_seen TEXT NOT NULL,
      own_domain TEXT UNIQUE,
      retired_at TEXT
    )`);
    legacy
      .query(
        "INSERT INTO names (name, mac_id, account_uri, created_at, last_seen) VALUES (?, ?, ?, ?, ?)"
      )
      .run(
        "alex",
        "mac-old",
        "acct-old",
        "2026-12-01T00:00:00.000Z",
        "2026-12-01T00:00:00.000Z"
      );
    legacy.close();

    const store = openStore(path);
    expect(store.byName("alex")).toMatchObject({
      account_uri: "acct-old",
      mac_id: "mac-old",
      name: "alex",
    });
    store.add("sam", "mac-new", "acct-new", "2026-12-25T00:00:00.000Z");
    expect(store.byName("sam")?.mac_id).toBe("mac-new");

    const db = new Database(path, { readonly: true });
    const cols = db
      .query<{ name: string }, []>("PRAGMA table_info(names)")
      .all()
      .map((c) => c.name);
    db.close();
    expect(cols).not.toContain("last_seen");
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
