import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { ARCHIVED } from "@life/server/src/memory/units/sources";
import { NETWORKS } from "@life/server/src/sources/shared/networks";

// Every source whose store the archive copies names a test that re-runs its copy (nothing added twice) and one that
// interrupts it (a pass that dies keeps no half, and the next lands each row once). Bridged networks share one copier.

type CopierTest = readonly [file: string, title: string];
interface CopierTests {
  interrupt: CopierTest;
  rerun: CopierTest;
}

const SOURCES_DIR = "apps/server/src/sources";
const BRIDGED: CopierTests = {
  interrupt: [
    `${SOURCES_DIR}/bridges/bridged.test.ts`,
    "capture-atomic-media-recopy: bridged copy rolls back on mid-transaction failure and resumes cleanly without duplicates",
  ],
  rerun: [
    `${SOURCES_DIR}/bridges/bridged.test.ts`,
    "capture-atomic-media-recopy: bridged copy rolls back on mid-transaction failure and resumes cleanly without duplicates",
  ],
};
const COPIERS: Record<string, CopierTests> = {
  // WhatsApp has its own archive and its own copier, below.
  ...Object.fromEntries(
    NETWORKS.filter((n) => n.name !== "whatsapp").map((n) => [n.name, BRIDGED])
  ),
  gmail: {
    interrupt: [
      `${SOURCES_DIR}/mail/gmail-archive.test.ts`,
      "a page-2 live failure after page-1 inserts does not advance the checkpoint past the gap across a restart",
    ],
    rerun: [
      `${SOURCES_DIR}/mail/gmail-archive.test.ts`,
      "a stored message is never got again, and a message gone from Gmail stays in the copy",
    ],
  },
  notes: {
    interrupt: [
      `${SOURCES_DIR}/notes/notes.test.ts`,
      "a failed insert does not mark the note checked, so the next poll archives its version",
    ],
    rerun: [
      `${SOURCES_DIR}/tests/copier-passes.test.ts`,
      "capture-copier-one-slice-per-pass: a backlog of 3 slices takes 3 passes, one slice each, then nothing",
    ],
  },
  phone: {
    interrupt: [
      `${SOURCES_DIR}/tests/copier-passes.test.ts`,
      "capture-copier-resumes-after-crash-without-replay: a pass that dies mid-slice commits nothing, and the next re-reads only that slice",
    ],
    rerun: [
      `${SOURCES_DIR}/tests/copier-passes.test.ts`,
      "capture-copier-one-slice-per-pass: a backlog of 3 slices takes 3 passes, one slice each, then nothing",
    ],
  },
  screen: {
    interrupt: [
      `${SOURCES_DIR}/screen/screen.test.ts`,
      "capture-screen-crash-mid-slice: a pass whose insert dies moves no file's index, and the next copies each record once",
    ],
    rerun: [
      `${SOURCES_DIR}/screen/screen.test.ts`,
      "each device's records are copied once; one synced late with an older time still lands",
    ],
  },
  whatsapp: {
    interrupt: [
      `${SOURCES_DIR}/tests/copier-passes.test.ts`,
      "capture-copier-resumes-after-crash-without-replay: a pass that dies mid-slice commits nothing, and the next re-reads only that slice",
    ],
    rerun: [
      `${SOURCES_DIR}/whatsapp/whatsapp-copy.test.ts`,
      "capture-bounded-ingest-whatsapp: paged copyWhatsapp matches unpaged row-for-row across null-chat, edit, delete, and cross-page shared keys and is idempotent",
    ],
  },
};

/** The copying sources with no entry, or whose named test is not in its file. */
function missingCopierTestsOf(
  names: readonly string[],
  copiers: Record<string, CopierTests>,
  read: (file: string) => string | undefined
) {
  return names.flatMap((name) => {
    const tests = copiers[name];
    if (!tests) {
      return [`${name}: no entry`];
    }
    return [tests.rerun, tests.interrupt].flatMap(([file, title]) =>
      read(file)?.includes(`test(${JSON.stringify(title)}`) === true
        ? []
        : [`${name}: ${file} has no test "${title}"`]
    );
  });
}

const readTest = (file: string) => {
  const path = join(LIFE_CODE_DIR, file);
  return existsSync(path) ? readFileSync(path, "utf8") : undefined;
};

test("capture-copier-tests-inventory: every copying source names its re-run and interrupt tests, and each exists", () => {
  expect(missingCopierTestsOf(["made-up"], COPIERS, readTest)).toEqual([
    "made-up: no entry",
  ]);
  const copying = ARCHIVED.filter((s) => s.store.copy).map((s) => s.name);
  expect(missingCopierTestsOf(copying, COPIERS, readTest)).toEqual([]);
  // No stale entry: a source that stops copying leaves the inventory.
  expect(Object.keys(COPIERS).sort()).toEqual([...copying].sort());
});
