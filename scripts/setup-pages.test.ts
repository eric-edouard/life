import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { SETUP_PAGES } from "../apps/server/src/core/mac-step-catalog";
import { WINDOWS_PAGES } from "../apps/server/src/host/mac-steps";
import { setupPageUrlOf } from "../apps/server/src/host/windows/children";
import { STEPS } from "../apps/server/src/host/windows/setup/setup-state.js";

test("setup-page-parity: every Mac target exists in Swift; Windows targets are exactly its supported pages", () => {
  const swift = readFileSync(
    new URL(
      "../apps/mac/Sources/LifeAppCore/SetupRules.swift",
      import.meta.url
    ),
    "utf8"
  );
  const cases = [
    ...(
      swift.split("public enum SetupStep")[1]?.split("public static")[0] ?? ""
    ).matchAll(/^ {2}case (\w+)(?:\s*=\s*"([^"]+)")?/gm),
  ].map((m) => m[2] ?? m[1]);
  expect(SETUP_PAGES.filter((p) => !cases.includes(p))).toEqual([]);
  expect([...WINDOWS_PAGES].toSorted()).toEqual(
    SETUP_PAGES.filter((p) => STEPS.includes(p)).toSorted()
  );
  expect(setupPageUrlOf("http://127.0.0.1:1/#key", "backup")).toBe(
    "http://127.0.0.1:1/#key&step=backup"
  );
  expect(setupPageUrlOf("http://127.0.0.1:1/#key")).toBe(
    "http://127.0.0.1:1/#key"
  );
});
