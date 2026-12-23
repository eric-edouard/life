import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SYNAPSE_WINDOWS_VERSION } from "@life/server/src/core/pinned";

import { rollbackInputs } from "./rollback-shape";
import {
  rustLicensesOf,
  SYNAPSE_PATCH,
  synapseNotice,
} from "./windows-synapse";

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
    "with their licences, are in RUST-LICENSES",
  ]) {
    expect(notice).toContain(said);
  }
});

test("the wheel's Rust libraries are each named once, with every licence text they carry", async () => {
  const sources = mkdtempSync(join(tmpdir(), "life-crates-"));
  for (const [file, text] of [
    ["one-1.0.0/LICENSE-MIT", "Copyright One"],
    ["one-1.0.0/src/license.rs", "code"],
    ["one-1.0.0/vendored/COPYING", "Copyright Vendored"],
    ["two-2.0.0+x/Cargo.toml", "no text of its own"],
  ] as const) {
    mkdirSync(join(sources, file, ".."), { recursive: true });
    writeFileSync(join(sources, file), text);
  }
  const said = await rustLicensesOf(
    [
      "synapse v0.1.0 (C:\\made-up)|AGPL|",
      "one v1.0.0|MIT OR Apache-2.0|https://example.com/one",
      "two v2.0.0+x (proc-macro)|MIT|",
      "one v1.0.0|MIT OR Apache-2.0|https://example.com/one (*)",
    ].join("\n"),
    sources
  );
  expect(said.match(/^=== .*$/gmu)).toEqual([
    "=== one 1.0.0: MIT OR Apache-2.0 https://example.com/one",
    "=== two 2.0.0+x: MIT ",
  ]);
  expect(said).toContain("Copyright One");
  expect(said).toContain("Copyright Vendored");
  expect(said).not.toContain("code");
  await expect(rustLicensesOf("", sources)).rejects.toThrow("no library");
});

test("a changed patch changes the shape an update must match to be undone", () => {
  expect(rollbackInputs(`${import.meta.dir}/../..`)).toContain(
    "scripts/packaging/synapse-windows.patch"
  );
});
