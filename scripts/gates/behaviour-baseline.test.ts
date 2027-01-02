// The behaviour baseline (A-round rule 2): what Life did at `0d69a96ff`, keyed by name so moves don't matter: every
// production SCREAMING_CASE constant holding a literal, each prompt file's digest, each connector tool's `says`, each
// refusal's words, the phone's shared copy, settings defaults, CLI command names and the voice server's routes. A key
// whose value changed or that is gone fails unless `approved-drift.json` lists it (`{key, before, after, ruling}`);
// added keys pass. An approved line HEAD no longer matches fails too, so each batch deletes its line as its fix lands.
// Written once: `LIFE_WRITE_BEHAVIOUR_BASELINE=0d69a96ff bun test scripts/gates/behaviour-baseline.test.ts`.
import { describe, expect, it, test } from "bun:test";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { git, gitOut } from "@life/server/src/core/git";
import { sha256Hex } from "@life/server/src/core/hash";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { z } from "zod";

import namesByOldKey from "./behaviour-renames.json" with { type: "json" };
import { isProductionFile } from "./check-scope";
import type { SyntaxNode } from "./gate-source.test";
import {
  arrayAt,
  isNode,
  nameOf,
  nodeAt,
  nodesAt,
  nodesOf,
  numAt,
  quasiTextOf,
  strAt,
  TEST_FILE,
} from "./gate-source.test";

const BASELINE = join(LIFE_CODE_DIR, "scripts/gates/behaviour-baseline.json");
const APPROVED_DIR = join(LIFE_CODE_DIR, "scripts/gates/approved-drift");
const TS = /\.tsx?$/;
const SCREAMING = /^[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+$|^[A-Z]{2,}[A-Z0-9]*$/;
const TOOL_NAME = /^[a-z]+(?:_[a-z0-9]+)+$/;
const REFUSAL = /^Not (?:done|asked): /;
const REFUSAL_HELPERS: Record<string, string> = {
  answeredAlready: "Not done: ",
  cardMoved: "Not done: ",
  noLongerOpen: "Not done: ",
  notAsked: "Not asked: ",
  notDone: "Not done: ",
};
const SWIFT_COPY = /(?:^|\/)(?:UICopy|PhoneCopy)\.swift$/;
const SWIFT_STATIC =
  /static (?:let|var) (\w+)(?::[^=]+)? = "((?:[^"\\]|\\.)*)"/g;
const SETTING_FILES =
  /^apps\/server\/src\/core\/(?:settings(?:-schema)?|preferences)\.ts$/;
const CLI_FILE = "apps/server/src/host/cli.ts";
const HOST = "apps/server/src/host/";
const OPENAPI = "apps/voice-server/openapi.json";
const LONG = 160;
const NOT_SCANNED = /^apps\/(?:design|android)\/|\/fixtures\//;

export type Baseline = Record<string, string[]>;
export interface ApprovedDrift {
  after: string[] | null;
  before: string[];
  key: string;
  ruling: string;
}

/** A value as the baseline keeps it: short text whole, long text by digest. */
const keptOf = (value: string) =>
  value.length > LONG ? `sha256:${sha256Hex(value).slice(0, 16)}` : value;

const unwrapped = (node: SyntaxNode): SyntaxNode => {
  if (
    ["TSAsExpression", "TSSatisfiesExpression", "TSNonNullExpression"].includes(
      node.type
    )
  ) {
    const inner = nodeAt(node, "expression");
    if (inner) {
      return unwrapped(inner);
    }
  }
  return node;
};

/** `-<number>`, or undefined. */
function negativeLiteralOf(node: SyntaxNode) {
  const value = literalOf(node.argument);
  return node.operator === "-" && typeof value === "number"
    ? -value
    : undefined;
}

function arrayLiteralOf(node: SyntaxNode) {
  const items = arrayAt(node, "elements").map(literalOf);
  return items.includes(undefined) ? undefined : items;
}

/** `new Set([…])` / `new Map([…])` as their array, or undefined. */
function collectionLiteralOf(node: SyntaxNode) {
  return ["Set", "Map"].includes(nameOf(node.callee) ?? "")
    ? literalOf(
        arrayAt(node, "arguments")[0] ?? {
          elements: [],
          type: "ArrayExpression",
        }
      )
    : undefined;
}

/** An object of literals, its keys sorted, or undefined when a key or value is computed. */
function objectLiteralOf(node: SyntaxNode) {
  const entries: [string, unknown][] = [];
  for (const prop of nodesAt(node, "properties")) {
    const key = prop.computed === true ? undefined : nameOf(prop.key);
    const value =
      prop.type === "ObjectProperty" ? literalOf(prop.value) : undefined;
    if (key === undefined || value === undefined) {
      return undefined;
    }
    entries.push([key, value]);
  }
  return Object.fromEntries(entries.toSorted(([a], [b]) => a.localeCompare(b)));
}

/** A literal's value, or undefined when any part of it is computed. */
function literalOf(raw: unknown): unknown {
  if (!isNode(raw)) {
    return undefined;
  }
  const node = unwrapped(raw);
  switch (node.type) {
    case "NumericLiteral":
    case "StringLiteral":
    case "BooleanLiteral":
      return node.value;
    case "NullLiteral":
      return null;
    case "RegExpLiteral":
      return `/${String(node.pattern)}/${String(node.flags)}`;
    case "TemplateLiteral":
      return arrayAt(node, "expressions").length === 0
        ? quasiTextOf(arrayAt(node, "quasis")[0])
        : undefined;
    case "UnaryExpression":
      return negativeLiteralOf(node);
    case "ArrayExpression":
      return arrayLiteralOf(node);
    case "NewExpression":
      return collectionLiteralOf(node);
    case "ObjectExpression":
      return objectLiteralOf(node);
    default:
      return undefined;
  }
}

/** Words as a reader sees them: a template's `${…}` kept as its source. */
function wordsOf(raw: unknown, text: string): string | undefined {
  if (!isNode(raw)) {
    return undefined;
  }
  const node = unwrapped(raw);
  if (node.type === "StringLiteral") {
    return strAt(node, "value");
  }
  if (node.type === "TemplateLiteral") {
    const quasis = arrayAt(node, "quasis");
    const exprs = nodesAt(node, "expressions");
    return quasis
      .map((q, i) => {
        const e = exprs[i];
        return `${quasiTextOf(q)}${e ? `\${${text.slice(numAt(e, "start") ?? 0, numAt(e, "end") ?? 0)}}` : ""}`;
      })
      .join("");
  }
  if (node.type === "ArrayExpression") {
    const parts = arrayAt(node, "elements").map((e) => wordsOf(e, text));
    return parts.includes(undefined) ? undefined : parts.join("\n");
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const [l, r] = [wordsOf(node.left, text), wordsOf(node.right, text)];
    return l === undefined || r === undefined ? undefined : l + r;
  }
  const callee = nodeAt(node, "callee");
  if (node.type === "CallExpression" && nameOf(callee?.property) === "join") {
    return wordsOf(callee?.object, text);
  }
  return text
    .slice(numAt(node, "start") ?? 0, numAt(node, "end") ?? 0)
    .replaceAll(/\s+/g, " ");
}

type Add = (key: string, value: string) => void;

/** `const SCREAMING = <literal>`, and the old CLI's `commands` table keys. */
function scanDeclarator(node: SyntaxNode, file: string, add: Add) {
  const id = nodeAt(node, "id");
  const name = id?.type === "Identifier" ? strAt(id, "name") : undefined;
  if (name === undefined) {
    return;
  }
  const value = SCREAMING.test(name) ? literalOf(node.init) : undefined;
  if (value !== undefined) {
    add(`const:${name}`, JSON.stringify(value));
  }
  if (file === CLI_FILE && name === "commands" && isNode(node.init)) {
    for (const prop of nodesAt(unwrapped(node.init), "properties")) {
      const key = nameOf(prop.key);
      if (key !== undefined && key !== "") {
        add(`cli:${key}`, "1");
      }
    }
  }
}

/** A connector tool's `says`, keyed by its snake_case name. */
function scanTool(node: SyntaxNode, text: string, add: Add) {
  const props = nodesAt(node, "properties");
  const prop = (k: string) => props.find((p) => nameOf(p.key) === k);
  const tool = literalOf(prop("name")?.value);
  const says = prop("says");
  if (typeof tool === "string" && TOOL_NAME.test(tool) && says) {
    add(`tool:${tool}`, wordsOf(says.value, text) ?? "");
  }
}

/**
 * Commander leaves (`new Command("chat-marks")`, `.command("list")`, `addSub(parent, "status", …)`), and the refusal
 * helpers: `notDone(words)` / `notAsked(words)` (core/refused.ts) say "Not done: <words>" / "Not asked: <words>".
 */
function scanCall(node: SyntaxNode, file: string, text: string, add: Add) {
  const callee = nodeAt(node, "callee");
  if (!callee) {
    return;
  }
  const args = arrayAt(node, "arguments");
  const isLeaf =
    nameOf(callee) === "Command" || nameOf(callee.property) === "command";
  if ((isLeaf || nameOf(callee) === "addSub") && file.startsWith(HOST)) {
    const name = literalOf(args[isLeaf ? 0 : 1]);
    if (typeof name === "string") {
      add(`cli:${name.split(" ")[0]}`, "1");
    }
  }
  const helper =
    node.type === "CallExpression"
      ? REFUSAL_HELPERS[nameOf(callee) ?? ""]
      : undefined;
  const words =
    helper !== undefined && helper !== "" ? wordsOf(args[0], text) : undefined;
  if (helper !== undefined && helper !== "" && words !== undefined) {
    add(`refusal:${helper}${words}`, "1");
  }
}

function scanTs(file: string, text: string, add: Add) {
  const nodes = nodesOf(text, file);
  for (const node of nodes) {
    if (node.type === "VariableDeclarator") {
      scanDeclarator(node, file, add);
    } else if (node.type === "ObjectExpression") {
      scanTool(node, text, add);
    } else if (
      node.type === "NewExpression" ||
      node.type === "CallExpression"
    ) {
      scanCall(node, file, text, add);
    } else if (
      node.type === "StringLiteral" ||
      node.type === "TemplateLiteral"
    ) {
      const words = wordsOf(node, text);
      if (words !== undefined && words !== "" && REFUSAL.test(words)) {
        add(`refusal:${words}`, "1");
      }
    }
  }
  if (SETTING_FILES.test(file)) {
    scanDefaults(nodes, add);
  }
}

/** zod `.default(<literal>)` on a settings property, keyed by its property path. */
function scanDefaults(nodes: SyntaxNode[], add: Add) {
  const visit = (node: unknown, path: string[]) => {
    if (Array.isArray(node)) {
      for (const n of node) {
        visit(n, path);
      }
      return;
    }
    if (!isNode(node)) {
      return;
    }
    if (node.type === "ObjectProperty") {
      const key = nameOf(node.key);
      visit(
        node.value,
        key !== undefined && key !== "" ? [...path, key] : path
      );
      return;
    }
    if (
      node.type === "CallExpression" &&
      nameOf(nodeAt(node, "callee")?.property) === "default"
    ) {
      const value = literalOf(arrayAt(node, "arguments")[0]);
      if (value !== undefined && path.length > 0) {
        add(`setting:${path.join(".")}`, JSON.stringify(value));
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (
        ![
          "loc",
          "leadingComments",
          "trailingComments",
          "innerComments",
          "extra",
        ].includes(k)
      ) {
        visit(v, path);
      }
    }
  };
  visit(nodes[0], []);
}

/** The baseline of a tree: `files` its paths, `read` a file's text; each key's distinct values, sorted. Pure. */
export function baselineOf(files: string[], read: (file: string) => string) {
  const values = new Map<string, Set<string>>();
  const add: Add = (key, value) => {
    values.set(key, (values.get(key) ?? new Set()).add(keptOf(value)));
  };
  for (const file of files) {
    if (file.startsWith("prompts/")) {
      add(`prompt:${file}`, `sha256:${sha256Hex(read(file)).slice(0, 16)}`);
    } else if (SWIFT_COPY.test(file)) {
      const stem = file.slice(file.lastIndexOf("/") + 1, -".swift".length);
      for (const [, name, words] of read(file).matchAll(SWIFT_STATIC)) {
        add(`copy:${stem}.${name}`, words ?? "");
      }
    } else if (file === OPENAPI) {
      const { paths } = z
        .object({
          paths: z.record(z.string(), z.record(z.string(), z.unknown())),
        })
        .parse(JSON.parse(read(file)));
      for (const [path, ops] of Object.entries(paths)) {
        for (const method of Object.keys(ops)) {
          add(`route:${method.toUpperCase()} ${path}`, "1");
        }
      }
    } else if (
      TS.test(file) &&
      !TEST_FILE.test(file) &&
      !NOT_SCANNED.test(file) &&
      (isProductionFile(file) ||
        file.startsWith("scripts/voice/") ||
        file === "scripts/evals/matter-eval.ts")
    ) {
      scanTs(file, read(file), add);
    }
  }
  const out: Baseline = {};
  for (const key of [...values.keys()].toSorted()) {
    out[key] = [...(values.get(key) ?? [])].toSorted();
  }
  return out;
}

/**
 * Each key whose 0d69a96ff values are not all still there (changed or removed; a value added beside them passes) and
 * not approved, and each approved line HEAD no longer matches. Pure.
 */
export function driftErrorsOf(
  before: Baseline,
  head: Baseline,
  approved: ApprovedDrift[]
) {
  const errors: string[] = [];
  const byKey = new Map(approved.map((a) => [a.key, a]));
  const driftOf = (key: string) => {
    const now = head[key];
    const lost = (before[key] ?? []).filter((v) => now?.includes(v) !== true);
    return lost.length === 0 ? undefined : { after: now ?? null, before: lost };
  };
  for (const key of Object.keys(before)) {
    const drift = driftOf(key);
    const line = byKey.get(key);
    if (drift && !(line && isSame(line, drift))) {
      errors.push(
        `${key}: ${JSON.stringify(drift.before)} -> ${drift.after === null ? "removed" : JSON.stringify(drift.after)} (not in scripts/gates/approved-drift/*.json: an owner ruling or a §4.5 row, else restore it)`
      );
    }
  }
  for (const line of approved) {
    const drift = driftOf(line.key);
    if (!(drift && isSame(line, drift))) {
      errors.push(
        `${line.key}: approved-drift line no longer matches HEAD; delete it (fixed) or ask again (changed)`
      );
    }
  }
  return errors;
}

const isSame = (
  line: ApprovedDrift,
  drift: { after: string[] | null; before: string[] }
) =>
  JSON.stringify(line.before) === JSON.stringify(drift.before) &&
  JSON.stringify(line.after) === JSON.stringify(drift.after);

const trackedFiles = () =>
  gitOut(LIFE_CODE_DIR, ["ls-files"]).split("\n").filter(Boolean);

const writeRef = process.env.LIFE_WRITE_BEHAVIOUR_BASELINE;
if (writeRef !== undefined && writeRef !== "") {
  const files = gitOut(LIFE_CODE_DIR, [
    "ls-tree",
    "-r",
    "--name-only",
    writeRef,
  ])
    .split("\n")
    .filter(Boolean);
  const read = (f: string) =>
    git(LIFE_CODE_DIR, ["show", `${writeRef}:${f}`]).stdout.toString();
  writeFileSync(
    BASELINE,
    `${JSON.stringify(baselineOf(files, read), null, 1)}\n`
  );
}

const renamedBaseline = (before: Baseline, head: Baseline): Baseline => {
  // Follow each frozen value to its named successor. A rename never approves a value change.
  const names: Record<string, string> = namesByOldKey;
  for (const [old, current] of Object.entries(names)) {
    if (
      !(Object.hasOwn(before, old) && Object.hasOwn(head, current)) ||
      Object.hasOwn(head, old)
    ) {
      throw new Error(`Invalid behaviour rename: ${old} to ${current}`);
    }
  }
  const currentNames = Object.fromEntries(
    Object.entries(before).map(([key, values]) => [names[key] ?? key, values])
  );
  if (Object.keys(currentNames).length !== Object.keys(before).length) {
    throw new Error("Behaviour rename collision");
  }
  return currentNames;
};

/** Merges approved-drift shards, rejecting duplicate keys across shards. Pure. */
export const mergeApprovedDriftShards = (
  shards: readonly { entries: readonly ApprovedDrift[]; name: string }[]
): ApprovedDrift[] => {
  const merged: ApprovedDrift[] = [];
  const seen = new Map<string, string>();
  for (const { entries, name } of shards) {
    for (const entry of entries) {
      const existing = seen.get(entry.key);
      if (existing !== undefined) {
        throw new Error(
          `Duplicate approved-drift key "${entry.key}" in ${existing} and ${name}`
        );
      }
      seen.set(entry.key, name);
      merged.push(entry);
    }
  }
  return merged;
};

const ApprovedDriftSchema = z.object({
  after: z.array(z.string()).nullable(),
  before: z.array(z.string()),
  key: z.string(),
  ruling: z.string(),
});
const BaselineSchema = z.record(z.string(), z.array(z.string()));

const readApprovedDrift = (dir: string = APPROVED_DIR): ApprovedDrift[] => {
  const names = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .toSorted((a, b) => a.localeCompare(b));
  return mergeApprovedDriftShards(
    names.map((name) => ({
      entries: ApprovedDriftSchema.array().parse(
        JSON.parse(readFileSync(join(dir, name), "utf8"))
      ),
      name,
    }))
  );
};

test("behaviour-baseline-unapproved-drift-fails: HEAD keeps 0d69a96ff's behaviour, or approved-drift shards list the change", () => {
  const before: Baseline = BaselineSchema.parse(
    JSON.parse(readFileSync(BASELINE, "utf8"))
  );
  const approved = readApprovedDrift();
  const head = baselineOf(trackedFiles(), (f) =>
    readFileSync(join(LIFE_CODE_DIR, f), "utf8")
  );
  const currentNames = renamedBaseline(before, head);
  expect(driftErrorsOf(currentNames, head, approved)).toEqual([]);
});

test("behaviour-baseline-approved-drift-shards: duplicate keys across shards are rejected", () => {
  const row: ApprovedDrift = {
    after: ["8"],
    before: ["4"],
    key: "const:MAX_CHUNKS",
    ruling: "fixture",
  };
  expect(() =>
    mergeApprovedDriftShards([
      { entries: [row], name: "const.json" },
      { entries: [row], name: "other.json" },
    ])
  ).toThrow('Duplicate approved-drift key "const:MAX_CHUNKS"');
});

test("behaviour-baseline-unapproved-drift-fails: a changed or removed key fails, an added key passes, a stale approval fails", () => {
  const read = (texts: Record<string, string>) => (f: string) => texts[f] ?? "";
  const file = "apps/server/src/memory/a.ts";
  const was = baselineOf(
    [file],
    read({
      [file]:
        'export const MAX_CHUNKS = 4;\nconst X = { name: "read_pending_owner_requests", says: "Pass `cardVersion`." };\nconst r = "Not done: no card";',
    })
  );
  expect(was).toEqual({
    "const:MAX_CHUNKS": ["4"],
    "refusal:Not done: no card": ["1"],
    "tool:read_pending_owner_requests": ["Pass `cardVersion`."],
  });
  const now = baselineOf(
    [file],
    read({
      [file]:
        'export const MAX_CHUNKS = 8;\nexport const NEW_ONE = 1;\nconst r = "Not done: no card";',
    })
  );
  expect(driftErrorsOf(was, now, [])).toHaveLength(2);
  const approved: ApprovedDrift[] = [
    {
      after: ["8"],
      before: ["4"],
      key: "const:MAX_CHUNKS",
      ruling: "§4.5 row 1 (B-MATTERS)",
    },
    {
      after: null,
      before: ["Pass `cardVersion`."],
      key: "tool:read_pending_owner_requests",
      ruling: "fixture",
    },
  ];
  expect(driftErrorsOf(was, now, approved)).toEqual([]);
  expect(driftErrorsOf(was, was, approved)).toHaveLength(2);
});

describe("matter eval baseline", () => {
  it("tooling-matter-eval-baseline-sync: changing an eval threshold is detected", () => {
    const files = ["scripts/evals/matter-eval.ts"];
    const before = baselineOf(
      files,
      () => "export const MATTER_EVAL_BAR = { recall: 0.85 } as const;"
    );
    const after = baselineOf(
      files,
      () => "export const MATTER_EVAL_BAR = { recall: 0.75 } as const;"
    );
    expect(before).toStrictEqual({
      "const:MATTER_EVAL_BAR": ['{"recall":0.85}'],
    });
    expect(driftErrorsOf(before, after, [])).toHaveLength(1);
  });
});
