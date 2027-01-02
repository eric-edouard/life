import { expect, test } from "bun:test";
import { join } from "node:path";
import { types } from "node:util";

import { execSyncResult } from "../shared/script-cli";
import { drawnAs, SHOWN_KINDS } from "./shown-kinds";

const ROOT = join(import.meta.dir, "../..");
const SCRIPT = join(import.meta.dir, "shown-kinds.ts");

test("the Swift-only kind is read from the Swift source", () => {
  expect(SHOWN_KINDS["capture condition"]).toContain("outOfReach");
});

test("a kind is drawn only by its view's current name", () => {
  const items = drawnAs["answer block: items"];
  if (!types.isRegExp(items)) {
    throw new TypeError("expected RegExp for answer block: items");
  }
  expect(items.test("CardList(items: items)")).toBe(true);
  expect(items.test("AskList(items: items)")).toBe(false);
});

test("the CLI exposes pages and schema checks for apps/design without cross-boundary imports", () => {
  const pages = execSyncResult(["bun", SCRIPT, "pages"], { cwd: ROOT });
  expect(pages.code).toBe(0);
  const parsedPages: unknown = JSON.parse(pages.stdout);
  expect(Array.isArray(parsedPages) && parsedPages.length > 0).toBe(true);

  const check = execSyncResult(["bun", SCRIPT, "check"], {
    cwd: ROOT,
    stdin: JSON.stringify({
      kind: "need kind: amount",
      value: { kind: "amount", value: "not-a-number" },
    }),
  });
  expect(check.code).toBe(0);
  expect(JSON.parse(check.stdout)).toMatchObject({ ok: false });
});
