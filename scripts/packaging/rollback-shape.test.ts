import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { readCursor } from "@life/server/src/agent-service-reads/agent-service-read";
import { SCHEMA } from "@life/server/src/agent-service-reads/agent-service-schema";
import { STORE_VERSION } from "@life/server/src/agent-service-reads/agent-service-shape";
import {
  openAgentServiceStore,
  saveCursor,
} from "@life/server/src/agent-service/store/agent-service-writes";

import { testWorkspace } from "../shared/test-workspace";
import {
  rollbackInputs,
  rollbackShape,
  writeRollbackShape,
} from "./rollback-shape";

test("the two hosts agree across checkout line endings and reject individual store or pin changes", () => {
  using dir = testWorkspace();
  const root = join(import.meta.dir, "../..");
  for (const path of rollbackInputs(root).reverse()) {
    const file = join(dir.path, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      readFileSync(join(root, path), "utf8").replaceAll("\n", "\r\n")
    );
  }
  writeRollbackShape(dir.path);
  const original = readFileSync(join(dir.path, "rollback-shape.txt"), "utf8");
  expect(original).toMatch(/^[a-f0-9]{64}$/u);
  expect(rollbackShape(dir.path)).toBe(original);
  for (const [path, before, after] of [
    ["apps/server/src/sources/shared/networks.ts", 'ref: "', 'ref: "new-'],
    [
      "apps/server/src/host/messaging/bridges.ts",
      "matrix-synapse",
      "matrix-synapse==2",
    ],
    ["apps/whatsapp-link/go.mod", "whatsmeow v", "whatsmeow v1"],
    ["scripts/packaging/embedded-t3-pin.json", '"commit": "', '"commit": "f'],
    [
      "apps/server/src/agent-service/store/store-step.ts",
      "alter table",
      "ALTER TABLE",
    ],
    [
      "apps/server/src/agent-service-reads/agent-service-shape.ts",
      "STORE_VERSION = ",
      "STORE_VERSION = 1",
    ],
    ["apps/server/src/core/settings.ts", "Currency", "CurrencyCode"],
    ["apps/server/src/records/people-file.ts", "PeopleFile", "PeopleFile2"],
    [
      "apps/server/src/sources/archive/archive-store.ts",
      "create table",
      "CREATE TABLE",
    ],
    [
      "packages/voice-db/src/migrations/20261021235212_baseline.sql",
      "TABLE",
      "table",
    ],
  ] as const) {
    const file = join(dir.path, path);
    const text = readFileSync(file, "utf8");
    writeFileSync(file, text.replace(before, after));
    expect(rollbackShape(dir.path), path).not.toBe(original);
    writeFileSync(file, text);
  }
});

test("a synthetic prior release with the same store epoch reopens after a candidate write", () => {
  using dir = testWorkspace();
  const path = join(dir.path, "service.sqlite");
  const prior = new Database(path);
  prior.run(SCHEMA);
  prior.run(`pragma user_version = ${STORE_VERSION}`);
  prior.run("insert into cursor values ('fixture', 'old')");
  prior.close();
  const next = openAgentServiceStore(path);
  expect(readCursor(next, "fixture")).toBe("old");
  saveCursor(next, "fixture", "new");
  next.close();
  const restored = new Database(path, { readonly: true });
  expect(
    restored.query("select value from cursor where name = 'fixture'").get()
  ).toEqual({ value: "new" });
  expect(restored.query("pragma user_version").values()).toEqual([
    [STORE_VERSION],
  ]);
  restored.close();
});
