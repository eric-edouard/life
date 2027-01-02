import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { isHandCommand, isStorageConverting } from "./helper-environment";

test("the Mac's packaged helper runs by hand only what needs none of the app's own secrets", () => {
  expect(isHandCommand(["events", "wait", "dec_0000000000e1"])).toBe(true);
  expect(isHandCommand(["pair", "chief"])).toBe(true);
  expect(isHandCommand(["visual", "card.html"])).toBe(true);
  for (const args of [[], ["night"], ["serve"], ["agent-service", "run"]]) {
    expect(isHandCommand(args)).toBe(false);
  }
});

test("a command run by hand stays out of Life's folder while it is copied to its encrypted volume", () => {
  const root = mkdtempSync(join(tmpdir(), "life-converting-"));
  const app = join(root, "Life");
  const journal = join(`${app} Storage`, "conversion.json");
  try {
    expect(isStorageConverting(app)).toBe(false);
    mkdirSync(`${app} Storage`);
    for (const [step, isConverting] of [
      [0, false],
      [1, true],
      [2, true],
      [3, true],
    ] as const) {
      writeFileSync(journal, JSON.stringify({ step }));
      expect(isStorageConverting(app)).toBe(isConverting);
    }
    writeFileSync(journal, "{");
    expect(isStorageConverting(app)).toBe(false);
  } finally {
    rmSync(root, { force: true, recursive: true });
  }
});
