import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

// One hash helper and one day constant: a hex SHA-256 is `digest` (`core/hash.ts`), a day `DAY` (`core/clock.ts`). Tests,
// their support and data are exempt. So are the base64url hashes (`host/messaging/sign-in.ts`, one in `host/http/oauth.ts`), the
// row digest that feeds one hash several parts (`host/backups/restore.ts`), and the SQL in `desk-store/desk-turn-reads.ts`,
// which cannot name a constant.

const SCOPE = ["apps/server/src", "scripts"];
const SHA256_CALL = /createHash\("sha256"\)/;
const SHA256_HOMES = [
  "apps/server/src/core/hash.ts",
  "apps/server/src/host/http/oauth.ts",
  "apps/server/src/host/backups/restore.ts",
  "apps/server/src/host/messaging/sign-in.ts",
];
const DAY_LITERAL =
  /86_400_000|86400000|24 \* 60 \* 60 \* 1000|24 \* 3600 \* 1000/;
const DAY_HOMES = [
  "apps/server/src/core/clock.ts",
  "apps/server/src/desk-store/desk-turn-reads.ts",
];

const isProduction = (file: string) =>
  !(
    file.endsWith(".test.ts") ||
    file.includes("/test-support/") ||
    file.includes("/test-data/")
  );
const productionFiles = () =>
  repoFiles(LIFE_CODE_DIR, SCOPE, [".ts"])
    .filter(isProduction)
    .map((f): [string, string] => [
      f,
      readFileSync(join(LIFE_CODE_DIR, f), "utf8"),
    ]);
/** The files outside `homes` whose text matches `pattern`. */
const outsideHomesOf = (
  files: [string, string][],
  pattern: RegExp,
  homes: string[]
) =>
  files
    .filter(([f, text]) => !homes.includes(f) && pattern.test(text))
    .map(([f]) => f);

test("createHash('sha256') is only in core/hash.ts, so a hex hash is made one way", () => {
  expect(outsideHomesOf(productionFiles(), SHA256_CALL, SHA256_HOMES)).toEqual(
    []
  );
  // The rule itself: another file calling it is caught; its home is not.
  expect(
    outsideHomesOf(
      [
        ["apps/server/src/host/made-up.ts", 'createHash("sha256").update(s)'],
        ["apps/server/src/core/hash.ts", 'createHash("sha256").update(s)'],
      ],
      SHA256_CALL,
      SHA256_HOMES
    )
  ).toEqual(["apps/server/src/host/made-up.ts"]);
});

test("a day in milliseconds is only written in core/clock.ts, so the constant is used", () => {
  expect(outsideHomesOf(productionFiles(), DAY_LITERAL, DAY_HOMES)).toEqual([]);
  expect(
    outsideHomesOf(
      [
        ["scripts/made-up.ts", "const a = 86_400_000;"],
        ["scripts/made-up-two.ts", "const b = 24 * 60 * 60 * 1000;"],
        ["scripts/made-up-three.ts", "const c = 24 * 3600 * 1000;"],
        ["scripts/made-up-four.ts", "const d = 86400000;"],
        ["scripts/fine.ts", "const e = 7 * DAY;"],
        ["apps/server/src/core/clock.ts", "export const DAY = 86_400_000;"],
      ],
      DAY_LITERAL,
      DAY_HOMES
    )
  ).toEqual([
    "scripts/made-up.ts",
    "scripts/made-up-two.ts",
    "scripts/made-up-three.ts",
    "scripts/made-up-four.ts",
  ]);
});
