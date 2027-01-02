import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Glob } from "bun";
import { z } from "zod";

import { LIFE_CODE_DIR } from "../../apps/server/src/core/paths";

const listedTest = test.skipIf((process.env.LIFE_LISTED ?? "") === "");

const LINE_BREAK = /\r?\n/;
// Import declarations are not counted: a split or move elsewhere adds import lines to a folder without adding code.
const IMPORT_DECLARATION = /^import\b[^;]*;[^\S\n]*\n?/gm;

/** A file's lines of code: its length less its import declarations. Pure. */
export const codeLinesOf = (text: string) => {
  const code = text.replace(IMPORT_DECLARATION, "").trimEnd();
  return code.length === 0 ? 0 : code.split(LINE_BREAK).length;
};

test("line-caps: import declarations are not counted, a statement after them is", () => {
  expect(
    codeLinesOf(
      'import {\n  a,\n  b,\n} from "./x";\nimport type { C } from "./y";\n\nexport const d = a + b;\n'
    )
  ).toBe(2);
  expect(codeLinesOf("")).toBe(0);
});

listedTest(
  "scripts/gates/line-caps.json ceilings hold for non-test production TypeScript files",
  () => {
    const caps = z
      .record(z.string(), z.number())
      .parse(
        JSON.parse(
          readFileSync(
            join(LIFE_CODE_DIR, "scripts/gates/line-caps.json"),
            "utf8"
          )
        )
      );
    const files = [
      ...new Glob("{apps,scripts}/**/*.ts").scanSync(LIFE_CODE_DIR),
    ]
      .filter(
        (f) =>
          !(
            f.endsWith(".test.ts") ||
            f.includes("node_modules/") ||
            f.includes("/dist/")
          )
      )
      .toSorted();
    const over = Object.entries(caps).flatMap(([prefix, cap]) => {
      const matches = files.filter(
        (file) =>
          file === prefix ||
          file.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`) ||
          (!prefix.endsWith(".ts") && file.startsWith(prefix))
      );
      const total = matches.reduce(
        (sum, file) =>
          sum + codeLinesOf(readFileSync(join(LIFE_CODE_DIR, file), "utf8")),
        0
      );
      return total > 0 && total <= cap
        ? []
        : [`${prefix}: ${total} lines, expected 1 to ${cap}`];
    });
    expect(over).toEqual([]);
  }
);
