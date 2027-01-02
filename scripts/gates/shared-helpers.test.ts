import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import {
  codeNameOf,
  nodeOf,
  parseCode,
} from "@life/server/src/test-data/architecture-gate";

// One hash helper and one day constant: a hex SHA-256 is `digest` (`core/hash.ts`), a day `DAY` (`core/clock.ts`). Tests,
// their support and data are exempt. So are the base64url hashes (`host/setup/provider-sign-in.ts`, one in `host/http/oauth.ts`), the
// row digest that feeds one hash several parts (`host/backups/restore.ts`), the standalone release-assets script
// (run in CI `publish` with `bun --no-install` and no workspace deps), and the SQL in `agent-service-reads/agent-service-turn-reads.ts`,
// which cannot name a constant.

const SCOPE = ["apps/server/src", "scripts"];
const SHA256_CALL = /createHash\("sha256"\)/;
/** Follow local constructor aliases, rather than relying on one spelling or quote style. */
const hasBunSha256 = (text: string) => {
  const nodes = parseCode(text);
  const aliases = new Set<string>();
  const isHasher = (value: unknown): boolean => {
    const node = nodeOf(value);
    return (
      !!node &&
      (aliases.has(codeNameOf(node)) ||
        (node.type === "MemberExpression" &&
          codeNameOf(node.object) === "Bun" &&
          codeNameOf(node.property) === "CryptoHasher"))
    );
  };
  for (const node of nodes) {
    if (
      node.type === "ImportSpecifier" &&
      codeNameOf(node.imported) === "CryptoHasher"
    ) {
      aliases.add(codeNameOf(node.local));
    }
    if (node.type !== "VariableDeclarator") {
      continue;
    }
    if (isHasher(node.init)) {
      aliases.add(codeNameOf(node.id));
    }
    const id = nodeOf(node.id);
    if (
      id?.type === "ObjectPattern" &&
      codeNameOf(node.init) === "Bun" &&
      Array.isArray(id.properties)
    ) {
      for (const value of id.properties) {
        const property = nodeOf(value);
        if (codeNameOf(property?.key) === "CryptoHasher") {
          aliases.add(codeNameOf(property?.value));
        }
      }
    }
  }
  return nodes.some(
    (node) =>
      node.type === "NewExpression" &&
      isHasher(node.callee) &&
      Array.isArray(node.arguments) &&
      codeNameOf(node.arguments[0]) === "sha256"
  );
};
const SHA256_HOMES = [
  "apps/server/src/core/hash.ts",
  "apps/server/src/host/connector/oauth.ts",
  "apps/server/src/host/backups/restore.ts",
  "apps/server/src/host/setup/provider-sign-in.ts",
];
const DAY_LITERAL =
  /86_400_000|86400000|24 \* 60 \* 60 \* 1000|24 \* 3600 \* 1000/;
const DAY_HOMES = [
  "apps/server/src/core/clock.ts",
  "apps/server/src/agent-service-reads/agent-service-turn-reads.ts",
];

const hasPrivateDigits = (text: string) =>
  parseCode(text).some((node) => {
    const callee = nodeOf(node.callee);
    const args = Array.isArray(node.arguments) ? node.arguments : undefined;
    const pattern = nodeOf(args?.[0]);
    return (
      node.type === "CallExpression" &&
      ["replace", "replaceAll"].includes(codeNameOf(callee?.property)) &&
      pattern?.type === "RegExpLiteral" &&
      pattern.pattern === "\\D" &&
      codeNameOf(args?.[1]) === ""
    );
  });

const STORED_IO = /readFileSync|Bun\.file/;
const NEWLINE_SPLIT = /\.split\(\s*["']\\n["']\s*\)/;
/** Stored files only: provider stdout/SSE is a separate external protocol, not a stored JSONL reader. */
const FIRST_NAME = /^[$\w]+/;
const hasPrivateLineDecoder = (text: string) => {
  if (!STORED_IO.test(text)) {
    return false;
  }
  const nodes = parseCode(text);
  const stored = new Set<string>();
  const lines = new Set<string>();
  const fromStored = (source: string) =>
    STORED_IO.test(source) || stored.has(FIRST_NAME.exec(source)?.[0] ?? "");
  for (const node of nodes.filter((n) => n.type === "VariableDeclarator")) {
    const init = nodeOf(node.init);
    if (!init) {
      continue;
    }
    const source = text.slice(Number(init.start), Number(init.end));
    if (fromStored(source)) {
      stored.add(codeNameOf(node.id));
      if (NEWLINE_SPLIT.test(source)) {
        lines.add(codeNameOf(node.id));
      }
    }
  }
  return nodes.some((node) => {
    const callee = nodeOf(node.callee);
    const receiver = nodeOf(callee?.object);
    if (
      node.type !== "CallExpression" ||
      !["map", "flatMap"].includes(codeNameOf(callee?.property)) ||
      !receiver
    ) {
      return false;
    }
    const source = text.slice(Number(receiver.start), Number(receiver.end));
    const body = text.slice(Number(callee?.end), Number(node.end));
    return (
      body.includes("JSON.parse") &&
      ((NEWLINE_SPLIT.test(source) && fromStored(source)) ||
        lines.has(FIRST_NAME.exec(source)?.[0] ?? ""))
    );
  });
};

const isProduction = (file: string) =>
  !(
    file.startsWith("scripts/voice/") ||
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
  expect(
    productionFiles()
      .filter(
        ([file, text]) =>
          file !== "apps/server/src/core/hash.ts" &&
          file !== "scripts/release/release-assets.ts" &&
          file !== "scripts/release/release-assets-verify.ts" &&
          hasBunSha256(text)
      )
      .map(([file]) => file)
  ).toEqual([]);
  for (const source of [
    "new Bun.CryptoHasher('sha256')",
    'const H = Bun.CryptoHasher; new H("sha256")',
    "const {CryptoHasher: H} = Bun; new H('sha256')",
    "import {CryptoHasher as H} from 'bun'; new H('sha256')",
  ]) {
    expect(hasBunSha256(source)).toBe(true);
  }
  expect(
    hasBunSha256("const words = \"new Bun.CryptoHasher('sha256')\";")
  ).toBe(false);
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

test("phone normalization and stored JSONL decoding have one canonical helper", () => {
  const files = productionFiles().filter(([file]) =>
    file.startsWith("apps/server/src/")
  );
  expect(
    files
      .filter(
        ([file, text]) =>
          file !== "apps/server/src/core/phone-digits.ts" &&
          text.includes("\\D") &&
          hasPrivateDigits(text)
      )
      .map(([file]) => file)
  ).toEqual([]);
  expect(
    files
      .filter(
        ([file, text]) =>
          file !== "apps/server/src/core/jsonl.ts" &&
          text.includes("JSON.parse") &&
          hasPrivateLineDecoder(text)
      )
      .map(([file]) => file)
  ).toEqual([]);
  expect(hasPrivateDigits("phone.replace(/\\D/g, '')")).toBe(true);
  expect(hasPrivateDigits("const note = 'replace(/\\D/g, words)';")).toBe(
    false
  );
  expect(
    hasPrivateLineDecoder(
      'readFileSync(path, "utf8").split("\\n").filter(Boolean).map(line => schema.parse(JSON.parse(line)))'
    )
  ).toBe(true);
  expect(
    hasPrivateLineDecoder(
      'parseJsonlLines(readFileSync(path, "utf8").split("\\n"), schema)'
    )
  ).toBe(false);
  expect(hasPrivateLineDecoder("JSON.parse(responseText)")).toBe(false);
});
