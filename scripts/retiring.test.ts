import { expect, test } from "bun:test";
import { checkRetiring, parseRgLine, readRetiringList } from "./retiring";

// Regression case: epic-guards-retiring-ratchet
test("retiring.json counts match the working tree exactly", () => {
  expect(checkRetiring(readRetiringList())).toEqual([]);
});

test("parseRgLine splits quoted rg args and rejects non-rg or unterminated quotes", () => {
  expect(
    parseRgLine("rg -n 'kind: \"notified\"' apps/server/src -g '!*.test.ts'")
  ).toEqual({
    args: ["-n", 'kind: "notified"', "apps/server/src", "-g", "!*.test.ts"],
  });
  expect(parseRgLine("grep -n foo src").error).toContain("expected rg command");
  expect(parseRgLine("rg -n 'unterminated src").error).toContain(
    "unterminated"
  );
});

test("checkRetiring fails when count rises above max, drops below max, or rg errors", () => {
  const entry = {
    issue: 2881,
    max: 2,
    rg: "rg -n 'oldHelper' apps/server/src",
  };
  expect(checkRetiring([entry], () => ({ matches: ["a:1", "b:2"] }))).toEqual(
    []
  );

  const rose = checkRetiring([entry], () => ({
    matches: ["a:1", "b:2", "c:3"],
  }));
  expect(rose).toHaveLength(1);
  expect(rose[0]).toContain("lowered? no: rose to 3");

  const slack = checkRetiring([entry], () => ({ matches: ["a:1"] }));
  expect(slack).toHaveLength(1);
  expect(slack[0]).toContain("lower max to 1 in scripts/retiring.json");

  const err = checkRetiring([entry], () => ({
    error: "rg failed (exit 2)",
    matches: [],
  }));
  expect(err).toHaveLength(1);
  expect(err[0]).toContain("rg errored");
});
