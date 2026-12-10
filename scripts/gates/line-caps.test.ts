import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Glob } from "bun";
import { LIFE_CODE_DIR } from "../../apps/server/src/core/paths";

const LINE_BREAK = /\r?\n/;

test("scripts/gates/line-caps.json ceilings hold for non-test production TypeScript files", () => {
  const caps = JSON.parse(
    readFileSync(join(LIFE_CODE_DIR, "scripts/gates/line-caps.json"), "utf8")
  ) as Record<string, number>;
  const files = [...new Glob("{apps,scripts}/**/*.ts").scanSync(LIFE_CODE_DIR)]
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
    const total = matches.reduce((sum, file) => {
      const text = readFileSync(join(LIFE_CODE_DIR, file), "utf8");
      return (
        sum + (text.length === 0 ? 0 : text.trimEnd().split(LINE_BREAK).length)
      );
    }, 0);
    return total === cap
      ? []
      : [
          `${prefix}: ${total} !== ${cap} (update scripts/gates/line-caps.json)`,
        ];
  });
  expect(over).toEqual([]);
});
