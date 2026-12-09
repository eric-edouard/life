import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "@babel/parser";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

const WIRE = join(LIFE_CODE_DIR, "apps/voice/fixtures/wire/life");
const CALL = /\bexpectWire\s*\(/;
const PRODUCER = /\bexpectWire\s*\(\s*["']([^"']+)["']/g;
const SKIPPED = /\.\s*(?:skip|todo)\b|\bskipIf\b/;

/** Strip actual comments, preserving strings such as URLs and template literals. */
function wireNamesOf(source: string, file = "made-up.test.ts") {
  if (!source.includes("expectWire")) {
    return [];
  }
  const { comments } = parse(source, {
    plugins: ["typescript"],
    sourceType: "module",
  });
  let code = source;
  for (const comment of (comments ?? []).toReversed()) {
    code = `${code.slice(0, comment.start ?? 0)} ${code.slice(comment.end ?? 0)}`;
  }
  const names = [...code.matchAll(PRODUCER)].map((match) => `${match[1]}.json`);
  if (CALL.test(code)) {
    expect(
      SKIPPED.test(code),
      `${file}: wire producers cannot skip tests`
    ).toBe(false);
  }
  return names;
}

// The gate runs each producer once to check contents; this check only finds fixtures with no producer (#2859, #2858).
test("wire-fixtures-have-producers: every wire/life fixture is named by a server test", () => {
  const named = new Set(
    repoFiles(LIFE_CODE_DIR, ["apps/server/src"], [".test.ts"]).flatMap(
      (file) =>
        wireNamesOf(readFileSync(join(LIFE_CODE_DIR, file), "utf8"), file)
    )
  );
  expect(readdirSync(WIRE).filter((file) => !named.has(file))).toEqual([]);
});

test("wire-producer-comments-and-skips: commented calls never cover a fixture, and skipped producers fail", () => {
  expect(
    wireNamesOf(`
    // expectWire("line", {}); test.skip
    /* expectWire("block", {}); skipIf */
    const url = "https://example.invalid/*path*/";
    expectWire("real", { url });
  `)
  ).toEqual(["real.json"]);
  expect(wireNamesOf('// expectWire("only-comment", {});')).toEqual([]);
  for (const skip of ["test.skip", "test.todo", "test.skipIf(true)"]) {
    expect(() =>
      wireNamesOf(`${skip}("a case", () => expectWire("hidden", {}));`)
    ).toThrow("wire producers cannot skip tests");
  }
  expect(() =>
    wireNamesOf('test.skip("dynamic", () => expectWire(name, {}));')
  ).toThrow("wire producers cannot skip tests");
  expect(wireNamesOf('test.skip("unrelated", () => {});')).toEqual([]);
});
