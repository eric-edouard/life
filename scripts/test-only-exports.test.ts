import { expect, test } from "bun:test";
import { exec } from "@life/server/src/core/proc";

// Compound gate: no new production export used only by tests (test-only CLI wrappers, parse helpers, etc.).
// Fallow's `--production --unused-exports` with `ignoreExportsUsedInFile: true` finds exports that have zero
// production callers and are not used inside their own file.

interface UnusedExport {
  export_name: string;
  path: string;
}

const TEST_SUPPORT = [
  "apps/server/src/test-data/",
  "apps/server/src/desk/test-support/",
  "apps/voice/apps/server/src/testing.ts",
  "apps/server/src/memory/matters/", // #2881 owns this inventory until its close.
];

/** Pre-existing production exports imported only by tests; shrinking-only allowlist. */
const KNOWN_TEST_ONLY_EXPORTS = new Set([
  "apps/design/src/catalog.ts:STANDS",
  "apps/server/src/core/lock.ts:take",
  "apps/server/src/host/inbound.ts:todoLedgerOf",
  "apps/server/src/host/registered-agents.ts:agentLine",
  "apps/server/src/memory/passages.ts:writePassages",
  "apps/server/src/records/design-catalog.ts:A2UI_COMPONENTS",
  "apps/voice/apps/server/src/location.ts:zonedInstant",
  "apps/voice/apps/server/src/thin-phone/page-audio.ts:stopWorker",
]);

function isTestSupport(path: string) {
  return TEST_SUPPORT.some((prefix) => path.startsWith(prefix));
}

function unexpectedTestOnlyExportsOf(findings: readonly UnusedExport[]) {
  return findings
    .filter((f) => !isTestSupport(f.path))
    .map((f) => `${f.path}:${f.export_name}`)
    .filter((key) => !KNOWN_TEST_ONLY_EXPORTS.has(key))
    .toSorted();
}

test("no new production export is used only by tests", async () => {
  const { stdout, stderr } = await exec([
    "bun",
    "x",
    "--bun",
    "fallow",
    "--no-cache",
    "dead-code",
    "--production",
    "--unused-exports",
    "--format",
    "json",
  ]);
  const parsed = JSON.parse(stdout) as { unused_exports?: UnusedExport[] };
  expect(Array.isArray(parsed.unused_exports), stderr).toBe(true);
  expect(unexpectedTestOnlyExportsOf(parsed.unused_exports ?? [])).toEqual([]);
});

test("test-only-exports gate rejects a new test-only wrapper and ignores test-support modules", () => {
  expect(
    unexpectedTestOnlyExportsOf([
      {
        export_name: "archiveCommand",
        path: "apps/server/src/host/archive.ts",
      },
      {
        export_name: "fakeRuntime",
        path: "apps/server/src/desk/test-support/fake-runtime.ts",
      },
      {
        export_name: "whatsappFixture",
        path: "apps/server/src/test-data/store-fixtures.ts",
      },
      { export_name: "take", path: "apps/server/src/core/lock.ts" },
    ])
  ).toEqual(["apps/server/src/host/archive.ts:archiveCommand"]);
});
