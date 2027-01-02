import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// The relays' wires (B-RELAY). `imports.test.ts` keeps each relay from importing outside its folder; these keep the
// rest from reading a relay beyond its written wire, and each written rule tied to a test.
const SELF = relative(LIFE_CODE_DIR, import.meta.path);
const RELAY_FOLDERS = ["apps/push-relay", "apps/web-relay"];
const IMPORT_SPEC = /\b(?:from|import)\s*\(?\s*"([^"]+)"/g;
const TEST_CALL_SPACE = /test\(\s*"/g;
const LAST_SLASH = /\/(?=[^/]*$)/;
// The other way (B-RELAY): outside its folder a relay is read only through its wire's schema (`push.ts`, `wire.ts`) and
// the one shared APNs request builder (`apns-request.ts`, the owner's ruling); those schema files import zod alone.
const RELAY_EXPORTS = {
  "@life/push-relay": ["push", "apns-request"],
  "@life/web-relay": ["wire"],
} as Record<string, string[]>;
const WIRE_FILES = ["apps/push-relay/push.ts", "apps/web-relay/wire.ts"];
const relayImportsBeyondWireOf = (file: string, text: string) =>
  [...text.matchAll(IMPORT_SPEC)].flatMap(([, spec = ""]) => {
    const [pkg = "", sub = ""] = spec.split(LAST_SLASH);
    return pkg in RELAY_EXPORTS && RELAY_EXPORTS[pkg]?.includes(sub) !== true
      ? [`${file} imports ${spec}`]
      : [];
  });
const wireImportsBeyondZodOf = (file: string, text: string) =>
  [...text.matchAll(IMPORT_SPEC)].flatMap(([, spec = ""]) =>
    spec === "zod" ? [] : [`${file} imports ${spec}`]
  );
test("outside its folder a relay is read only through its wire and the APNs builder; its wire imports zod alone", () => {
  const outside = repoFiles(LIFE_CODE_DIR, ["apps", "scripts"], [".ts"]).filter(
    (f) => f !== SELF && !RELAY_FOLDERS.some((r) => f.startsWith(`${r}/`))
  );
  expect(
    outside.flatMap((f) =>
      relayImportsBeyondWireOf(f, readFileSync(join(LIFE_CODE_DIR, f), "utf8"))
    )
  ).toEqual([]);
  expect(
    WIRE_FILES.flatMap((f) =>
      wireImportsBeyondZodOf(f, readFileSync(join(LIFE_CODE_DIR, f), "utf8"))
    )
  ).toEqual([]);
  // The rules themselves: a relay's own code imported from outside, or a wire importing more than zod, is caught.
  expect(
    relayImportsBeyondWireOf(
      "apps/voice-server/made-up.ts",
      'import { pushRelayOf } from "@life/push-relay/relay";\nimport { Push } from "@life/push-relay/push";\nimport { signupDesk } from "@life/web-relay/signup";\nimport { MacRequest } from "@life/web-relay/wire";'
    )
  ).toEqual([
    "apps/voice-server/made-up.ts imports @life/push-relay/relay",
    "apps/voice-server/made-up.ts imports @life/web-relay/signup",
  ]);
  expect(
    wireImportsBeyondZodOf(
      "apps/web-relay/wire.ts",
      'import { z } from "zod";\nimport type { Store } from "./store";'
    )
  ).toEqual(["apps/web-relay/wire.ts imports ./store"]);
});

// Each relay's written rules (`WIRE.md`, "## Rules") name their rejection tests: an id no test in its folder starts
// with is a rule nothing checks.
const RULE_ID = /^\|.*\|\s*`([a-z0-9-]+)`\s*\|$/gm;
const ruleIdsWithoutTestOf = (wire: string, tests: string[]) =>
  [...(wire.split("## Rules")[1] ?? "").matchAll(RULE_ID)]
    .map(([, id = ""]) => id)
    .filter(
      (id) =>
        !tests.some((t) =>
          t.replace(TEST_CALL_SPACE, 'test("').includes(`test("${id}:`)
        )
    );
test("every rule a relay's WIRE.md writes down has a rejection test named for it", () => {
  for (const folder of RELAY_FOLDERS) {
    const wire = readFileSync(join(LIFE_CODE_DIR, folder, "WIRE.md"), "utf8");
    expect([...wire.matchAll(RULE_ID)].length).toBeGreaterThan(5);
    const tests = repoFiles(LIFE_CODE_DIR, [folder], [".test.ts"]).map((f) =>
      readFileSync(join(LIFE_CODE_DIR, f), "utf8")
    );
    expect(ruleIdsWithoutTestOf(wire, tests)).toEqual([]);
  }
  // The rule itself: an id no test names is returned; one a test names is not.
  expect(
    ruleIdsWithoutTestOf(
      "## Rules\n| Rule | Id |\n| --- | --- |\n| A | `made-up-a` |\n| B | `made-up-b` |",
      ['test(\n  "made-up-a: holds", () => {})']
    )
  ).toEqual(["made-up-b"]);
});

test("relay-image-own-folder: each relay's image builds from its own folder, which leaves its tests out", () => {
  const COPY_SOURCES = /^COPY (?!--from)(.+) \S+$/gm;
  for (const relay of RELAY_FOLDERS) {
    const dockerfile = readFileSync(
      join(LIFE_CODE_DIR, relay, "Dockerfile"),
      "utf8"
    );
    const sources = [...dockerfile.matchAll(COPY_SOURCES)].flatMap(
      ([, list = ""]) => list.split(" ")
    );
    expect(sources.length).toBeGreaterThan(0);
    expect(sources.filter((s) => s.includes("..") || s === ".")).toEqual([]);
    const ignore = join(LIFE_CODE_DIR, relay, ".dockerignore");
    expect(existsSync(ignore) && readFileSync(ignore, "utf8")).toContain(
      "*.test.ts"
    );
  }
  expect(existsSync(join(LIFE_CODE_DIR, ".dockerignore"))).toBe(false);
});
