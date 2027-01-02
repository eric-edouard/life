import { expect, test } from "bun:test";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { testWorkspace } from "../shared/test-workspace";
import {
  rollbackInputs,
  rollbackShape,
  writeRollbackShape,
} from "./rollback-shape";

test("the two hosts agree across checkout line endings and reject individual store or pin changes", () => {
  using dir = testWorkspace();
  const root = join(import.meta.dir, "../..");
  for (const path of rollbackInputs(root).toReversed()) {
    const file = join(dir.path, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(
      file,
      readFileSync(join(root, path), "utf-8").replaceAll("\n", "\r\n")
    );
  }
  writeRollbackShape(dir.path);
  const original = readFileSync(join(dir.path, "rollback-shape.txt"), "utf-8");
  expect(original).toMatch(/^[a-f0-9]{64}$/u);
  expect(rollbackShape(dir.path)).toBe(original);
  for (const [path, before, after] of [
    ["apps/server/src/sources/shared/networks.ts", 'ref: "', 'ref: "new-'],
    [
      "apps/server/src/host/bridges/bridges-config.ts",
      "matrix-synapse",
      "matrix-synapse==2",
    ],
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
    [
      "apps/server/src/host/backups/code-save-schema.ts",
      "deleted:",
      "removed:",
    ],
    [
      "apps/server/src/host/connector/activity-binding.ts",
      "receipts:",
      "claims:",
    ],
    ["apps/server/src/host/connector/activity-direct.ts", "counter:", "order:"],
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
    const text = readFileSync(file, "utf-8");
    writeFileSync(file, text.replace(before, after));
    expect(rollbackShape(dir.path), path).not.toBe(original);
    writeFileSync(file, text);
  }
});
