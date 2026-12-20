import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempDisposableSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { readCursor } from "../../agent-service-reads/agent-service-read";
import { SCHEMA } from "../../agent-service-reads/agent-service-schema";
import { STORE_VERSION } from "../../agent-service-reads/agent-service-shape";
import { openAgentServiceStore, saveCursor } from "./agent-service-writes";

test("a synthetic prior release with the same store epoch reopens after a candidate write", () => {
  using dir = mkdtempDisposableSync(join(tmpdir(), "life-reopen-"));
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
