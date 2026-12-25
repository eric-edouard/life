import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import declared from "./android-folder-references.json" with { type: "json" };
import { swiftCodeOf } from "./gate-source.test";

// The Android app is one Gradle module, so Kotlin lets any package under `com.ericedouard.life` import any other.
// Two locks:
// 1. `connector/` imports no feature packages (only `connector`, `maclink`, root symbols, or std/third-party libs).
// 2. Cross-package edges are snapshotted in `android-folder-references.json` so no coupling is added silently and
//    deleting an edge shrinks the ratchet.
const APP = "apps/android/app/src/main/kotlin/com/ericedouard/life/";
const CONNECTOR = "connector";
const CONNECTOR_ALLOWED = new Set([CONNECTOR, "maclink"]);

// Shrinking baseline (registered in `scripts/gates/baselines.ts`): these two files were added to `connector/`
// before this gate existed. Move `AdminAPI.kt` to `answers/` and `ArtifactAPI.kt` to `sealedpage/` (or pass plain
// values instead of feature types) and delete the entry here.
const CONNECTOR_FEATURE_EXCEPTIONS: Record<string, string[]> = {
  "connector/AdminAPI.kt": ["answers"],
  "connector/ArtifactAPI.kt": ["sealedpage"],
};

const PACKAGE_LINE = /^\s*package\s+[^\n]*$/gmu;
const RAW_STRING = /"""[\s\S]*?"""/gu;
const PLAIN_STRING = /"[^"\\\n]*"/gu;
const LIFE_SUBPACKAGE = /\bcom\.ericedouard\.life\.([a-z][a-z0-9_]*)\./gu;

const folderOf = (file: string) =>
  file.includes("/") ? (file.split("/", 1)[0] ?? "") : "root";

interface Reference {
  file: string;
  from: string;
  to: string;
}

/** Each cross-package reference a Kotlin file makes under `com.ericedouard.life.<pkg>.`, via import or FQN. Pure. */
function referencesOf(sources: Record<string, string>): Reference[] {
  const knownFolders = new Set(
    Object.keys(sources)
      .filter((file) => file.includes("/"))
      .map(folderOf)
  );
  const refs: Reference[] = [];
  for (const [file, text] of Object.entries(sources)) {
    const from = folderOf(file);
    const cleaned = swiftCodeOf(text)
      .replace(RAW_STRING, '""')
      .replace(PLAIN_STRING, '""')
      .replace(PACKAGE_LINE, "");
    const targets = new Set<string>();
    for (const [, to = ""] of cleaned.matchAll(LIFE_SUBPACKAGE)) {
      if (to !== from && knownFolders.has(to)) {
        targets.add(to);
      }
    }
    for (const to of [...targets].toSorted()) {
      refs.push({ file, from, to });
    }
  }
  return refs;
}

/** Feature packages referenced by `connector/` files (anything outside `connector` and `maclink`). Pure. */
function connectorFeatureImportsOf(
  references: Reference[]
): Record<string, string[]> {
  const byFile: Record<string, string[]> = {};
  for (const { file, from, to } of references) {
    if (from === CONNECTOR && !CONNECTOR_ALLOWED.has(to)) {
      byFile[file] = [...new Set([...(byFile[file] ?? []), to])].toSorted();
    }
  }
  return Object.fromEntries(
    Object.entries(byFile).toSorted(([a], [b]) => a.localeCompare(b))
  );
}

/** Which packages each package references. Pure. */
function foldersNamedOf(references: Reference[]): Record<string, string[]> {
  const named: Record<string, Set<string>> = {};
  for (const { from, to } of references) {
    (named[from] ??= new Set()).add(to);
  }
  return Object.fromEntries(
    Object.entries(named)
      .toSorted(([a], [b]) => a.localeCompare(b))
      .map(([from, targets]) => [from, [...targets].toSorted()])
  );
}

const references = referencesOf(
  Object.fromEntries(
    repoFiles(LIFE_CODE_DIR, [APP], [".kt"]).map((file) => [
      file.slice(APP.length),
      readFileSync(`${LIFE_CODE_DIR}/${file}`, "utf8"),
    ])
  )
);

test("android-connector-imports-no-feature: connector/ only imports connector, maclink, or std/third-party libs", () => {
  const actual = connectorFeatureImportsOf(references);
  expect(
    actual,
    "connector/ must not import feature packages (only connector, maclink, root symbols, or std/third-party libs). Move the helper to its feature package or pass plain values. If you removed one of the listed exceptions, delete it from CONNECTOR_FEATURE_EXCEPTIONS in scripts/gates/android-layers.test.ts."
  ).toEqual(CONNECTOR_FEATURE_EXCEPTIONS);
});

test("android-folder-references: cross-package references match scripts/gates/android-folder-references.json", () => {
  const actual = foldersNamedOf(references);
  expect(
    actual,
    "Android cross-package references changed. Remove accidental new coupling, or if intentional declare it in scripts/gates/android-folder-references.json (and delete removed edges so the ratchet shrinks)."
  ).toEqual(declared);
});

test("a made-up wrong Android package reference is caught, and comments/strings/root symbols are ignored", () => {
  const found = referencesOf({
    "answers/Wire.kt":
      "package com.ericedouard.life.answers\ninterface WireWord",
    "maclink/HeldAnswer.kt":
      "package com.ericedouard.life.maclink\nclass HeldAnswer",
    "connector/Good.kt": [
      "package com.ericedouard.life.connector",
      "import com.ericedouard.life.BuildConfig",
      "import com.ericedouard.life.MacLinkAddress",
      "import com.ericedouard.life.maclink.HeldAnswer",
      "// import com.ericedouard.life.answers.WireWord",
      'val label = "com.ericedouard.life.answers.WireWord"',
    ].join("\n"),
    "connector/Bad.kt": [
      "package com.ericedouard.life.connector",
      "import com.ericedouard.life.answers.WireWord",
    ].join("\n"),
    "connector/BadFqn.kt": [
      "package com.ericedouard.life.connector",
      "val x = com.ericedouard.life.thread.ToldStore()",
    ].join("\n"),
    "thread/ToldStore.kt": [
      "package com.ericedouard.life.thread",
      "import com.ericedouard.life.connector.LifeAPI",
    ].join("\n"),
  });
  expect(connectorFeatureImportsOf(found)).toEqual({
    "connector/Bad.kt": ["answers"],
    "connector/BadFqn.kt": ["thread"],
  });
  expect(foldersNamedOf(found)).toEqual({
    connector: ["answers", "maclink", "thread"],
    thread: ["connector"],
  });
});
