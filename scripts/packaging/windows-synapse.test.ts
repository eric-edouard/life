import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { SYNAPSE_WINDOWS_VERSION } from "@life/server/src/core/pinned";

import { rollbackInputs } from "./rollback-shape";
import { SYNAPSE_PATCH, synapseNotice } from "./windows-synapse";

// Applying the patch, building it and running what it built need the network and Windows: `windows-codex.yml`.
const patch = readFileSync(SYNAPSE_PATCH, "utf-8");
const files = patch.split(/^diff --git /mu).slice(1);

test("Synapse's patch labels its version, and every file it changes says that Life did and when", () => {
  expect(patch).toContain(`\n+version = "${SYNAPSE_WINDOWS_VERSION}"\n`);
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    expect(file).toMatch(
      /^\+(?:#|\/\/) Changed by Life on \d{4}-\d{2}-\d{2} for Windows: \S/mu
    );
  }
});

test("the wheel's notice names the change, the licence and the complete source beside it", () => {
  const notice = synapseNotice();
  for (const said of [
    `Synapse ${SYNAPSE_WINDOWS_VERSION}, GNU Affero General Public License v3 (LICENSE-AGPL-3.0)`,
    "Changed by Life from Synapse 1.164.1",
    "synapse-source.tar.gz, beside this file",
  ]) {
    expect(notice).toContain(said);
  }
});

test("a changed patch changes the shape an update must match to be undone", () => {
  expect(rollbackInputs(`${import.meta.dir}/../..`)).toContain(
    "scripts/packaging/synapse-windows.patch"
  );
});
