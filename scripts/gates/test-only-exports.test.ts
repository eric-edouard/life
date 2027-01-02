import { expect, test } from "bun:test";

import { exec } from "@life/server/src/core/proc";
import { z } from "zod";

import { isExempt } from "./exemptions";

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

// Compound gate: no new production export used only by tests (test-only CLI wrappers, parse helpers, etc.).
// Fallow's `--production --unused-exports` with `ignoreExportsUsedInFile: true` finds exports that have zero
// production callers and are not used inside their own file.

interface UnusedExport {
  export_name: string;
  path: string;
}

const TEST_SUPPORT = [
  "apps/server/src/test-data/",
  "apps/server/src/agent-service/test-support/",
  "apps/voice-server/test-support/testing.ts",
];

/** Pre-existing production exports imported only by tests; shrinking-only allowlist. */
const KNOWN_TEST_ONLY_EXPORTS = new Set([
  "apps/design/src/catalog.ts:STANDS",
  "apps/server/src/core/lock.ts:take",
  "apps/server/src/host/watcher/todo-list-changes.ts:todoLedgerOf",
]);

function isTestSupport(path: string) {
  return (
    TEST_SUPPORT.some((prefix) => path.startsWith(prefix)) ||
    isExempt("test-only-exports", path)
  );
}

function unexpectedTestOnlyExportsOf(findings: readonly UnusedExport[]) {
  return findings
    .filter((f) => !isTestSupport(f.path))
    .map((f) => `${f.path}:${f.export_name}`)
    .filter((key) => !KNOWN_TEST_ONLY_EXPORTS.has(key))
    .toSorted();
}

listedTest(
  "no new production export is used only by tests",
  async (): Promise<void> => {
    const { stdout, stderr } = await exec([
      "bun",
      "x",
      "--bun",
      "fallow",
      "--no-cache",
      "dead-code",
      // The type-aware sidecar does not run under `--bun`, and production reachability needs none.
      "--no-type-aware",
      "--production",
      "--unused-exports",
      "--format",
      "json",
    ]);
    const parsed = z
      .object({
        unused_exports: z
          .array(z.object({ export_name: z.string(), path: z.string() }))
          .optional(),
      })
      .parse(JSON.parse(stdout));
    expect(Array.isArray(parsed.unused_exports), stderr).toBe(true);
    expect(
      unexpectedTestOnlyExportsOf(parsed.unused_exports ?? [])
    ).toStrictEqual([]);
  }
);

test("test-only-exports gate rejects a new test-only wrapper and ignores test-support modules", (): void => {
  expect(
    unexpectedTestOnlyExportsOf([
      {
        export_name: "archiveCommand",
        path: "apps/server/src/host/processes/archive.ts",
      },
      {
        export_name: "fakeRuntime",
        path: "apps/server/src/agent-service/test-support/fake-runtime.ts",
      },
      {
        export_name: "whatsappFixture",
        path: "apps/server/src/test-data/store-fixtures.ts",
      },
      { export_name: "take", path: "apps/server/src/core/lock.ts" },
    ])
  ).toStrictEqual(["apps/server/src/host/processes/archive.ts:archiveCommand"]);
});
