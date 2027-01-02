// Pure ratchet inventory definitions, literal-table parsing, rise comparison, and Fallow zone-split helpers.
import { types } from "node:util";
import { runInNewContext } from "node:vm";

import { isObject } from "@life/server/src/core/settings";
import { z } from "zod";

/**
 * In-code ratchet tables by file: each holds `const NAME … = <literal>` for each name. Not `APPLE_PRIMITIVES`: it lists
 * the design system's parts, not exceptions; a new part is the builder's call, shown in the diff, and needs its gallery
 * sample (`gallery-exceptions.json` stays here).
 */
const CODE_TABLES_BY_FILE: Record<string, readonly string[]> = {
  "scripts/gates/android-layers.test.ts": [
    "CONNECTOR_FEATURE_EXCEPTIONS",
    "PACKAGE_DAG_CAPS",
    "ROOT_IMPORT_CAPS",
    "UI_FORBIDDEN_EXCEPTIONS",
  ],
  "scripts/gates/design-system.test.ts": [
    "CAPS",
    "SYSTEM_CAPS",
    "EXEMPT_FILES",
  ],
  "scripts/gates/bounded-caches.test.ts": [
    "BOUNDED_BY_CONSTRUCTION",
    "MEMORY_JSONL_CAPS",
  ],
  "scripts/gates/names.test.ts": ["CAPS"],
  "scripts/gates/prompt-source-contracts.test.ts": [
    "INSTRUCTIONS_IN_CODE",
    "TOOL_DESCRIPTIONS_IN_CODE",
  ],
  "scripts/gates/platform-questions.test.ts": ["ASKS_THE_PLATFORM"],
  "scripts/gates/provider-imports.test.ts": ["PROVIDER_IMPORT_EXCEPTIONS"],
  "scripts/gates/query-plans.test.ts": ["SCAN_OK"],
  "scripts/gates/voice-query-plans.test.ts": ["BASELINE"],
  "scripts/gates/real-time-in-tests.test.ts": ["CAPS"],
  "scripts/gates/source-metadata-query-plans.ts": [
    "METADATA_BASELINE",
    "BRIDGED_METADATA_BASELINE",
  ],
  "scripts/gates/source-query-plans.test.ts": [
    "BASELINE",
    "BRIDGED_BASELINE",
    "MESSAGING_BASELINE",
  ],
  "scripts/gates/script-helpers.test.ts": ["ARGV_EXEMPT", "SPAWN_SYNC_EXEMPT"],
  "scripts/gates/surfaces.test.ts": ["CAPS", "PUBLIC_SURFACE_CAPS"],
  "scripts/gates/swift-suppressions.test.ts": ["SWIFT_SUPPRESSIONS"],
  "scripts/gates/swift-toolchain.test.ts": [
    "ESCAPES",
    "APPLE_TARGET_LIMITS",
    "CACHE_TARGET_LIMITS",
    "EXTRACTED_TARGET_LIMITS",
    "NOTIFICATION_TARGET_LIMITS",
    "MAC_EXCEPTIONS",
  ],
  "scripts/gates/test-only-exports.test.ts": ["KNOWN_TEST_ONLY_EXPORTS"],
  "scripts/gates/test-spawns.test.ts": ["CAPS"],
  "scripts/gates/tool-names.test.ts": ["CAPS", "PHONE_CAPS"],
  "scripts/gates/whole-reads.test.ts": [
    "BASELINE",
    "UNRANGED_BASELINE",
    "EPOCH_BASELINE",
  ],
  "scripts/gates/zones-and-cycles.test.ts": ["HTTP_IMPORTERS", "VOICE_CYCLES"],
  "scripts/gates/imports.test.ts": [
    "CAPS",
    "INSTANTS_AT",
    "KNOWN_BUN_CHILDREN",
    "LONG_LINES",
    "TOTAL_LINE_CAPS",
    "UNGUARDED",
  ],
  "scripts/gates/ios-life-store.test.ts": ["CAPS"],
  "scripts/gates/projection-engines.test.ts": ["WHOLE_MATTER_LOG_BASELINE"],
  "scripts/gates/refusal-carriers.test.ts": [
    "PREFIX_PARSE_BASELINE",
    "HAND_THROW_BASELINE",
  ],
};

/** In-code ratchet tables: `file` holds `const NAME … = <literal>`. */
export const CODE_TABLES: [file: string, name: string][] = Object.entries(
  CODE_TABLES_BY_FILE
).flatMap(([file, names]) =>
  names.map((name): [string, string] => [file, name])
);

/** Ratchet-named constants that are not ratchets, each with why. */
export const NOT_RATCHETS: Record<string, string> = {
  "scripts/gates/behaviour-baseline.test.ts BASELINE":
    "a path to behaviour-baseline.json, whose drift is approved line by line (approved-drift.json)",
};

/** JSON inventories: an object of numbers or reasons, never rising, never gaining a key. */
export const JSON_TABLES = [
  "scripts/gates/fallow-baseline.json",
  "scripts/gates/fallow-dupes-baseline.json",
  "scripts/gates/fallow-policy-baseline.json",
  "scripts/gates/gallery-exceptions.json",
  "scripts/gates/line-caps.json",
  "scripts/gates/lint-allowances.json",
  "scripts/gates/periphery-baseline.json",
  "scripts/gates/permanent-allowances.json",
  "scripts/gates/swift-ast-baseline.json",
  "scripts/gates/swift-ceilings.json",
  "scripts/gates/swiftlint-baseline.json",
  "scripts/gates/ui-copy-repeats.json",
];

export const UNAUDITED = "round-1-unaudited";
export const SWIFT_AST_BASELINE = "scripts/gates/swift-ast-baseline.json";
const SWIFT_RULE_PREFIX = /^swift-(?<rule>[^:]+).*$/u;

const isIdentifier = (name: string | symbol) =>
  typeof name === "string" && !(name in globalThis);

/** If a JS comment starts at `pos`, return the index of its final char (or `text.length` if unterminated); else -1. */
function commentEndOf(text: string, pos: number): number {
  if (text[pos] !== "/" || text[pos - 1] === "\\") {
    return -1;
  }
  const next = text[pos + 1];
  if (next === "/") {
    const nl = text.indexOf("\n", pos);
    return nl === -1 ? text.length : nl;
  }
  if (next === "*") {
    const close = text.indexOf("*/", pos + 2);
    return close === -1 ? text.length : close + 1;
  }
  return -1;
}

/** Where the statement starting at `start` ends: its first `;` outside brackets, strings and comments. */
function literalEndOf(text: string, start: number) {
  let depth = 0;
  let quote = "";
  for (let end = start; end < text.length; end += 1) {
    const c = text[end] ?? "";
    if (quote) {
      if (c === "\\") {
        end += 1;
      } else if (c === quote) {
        quote = "";
      }
      continue;
    }
    const commentEnd = commentEndOf(text, end);
    if (commentEnd !== -1) {
      if (commentEnd >= text.length) {
        return text.length;
      }
      end = commentEnd;
    } else if (c === '"' || c === "'" || c === "`") {
      quote = c;
    } else if ("([{".includes(c)) {
      depth += 1;
    } else if (")]}".includes(c)) {
      depth -= 1;
    } else if (c === ";" && depth === 0) {
      return end;
    }
  }
  return text.length;
}

const plain = (value: unknown): unknown => {
  if (types.isSet(value)) {
    return [...value]
      .map(plain)
      .sort((a, b) => String(a).localeCompare(String(b)));
  }
  if (types.isMap(value)) {
    return Object.fromEntries(
      [...value].map(([k, v]) => [String(k), plain(v)])
    );
  }
  if (types.isRegExp(value)) {
    return value.source;
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (value !== null && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, plain(v)])
    );
  }
  return value;
};

/**
 * The literal `const NAME … = <literal>` holds in `text`, evaluated with each free name read as its own name (a
 * template's `${APP}` stays `${APP}`'s text, consistently on both sides). Sets become sorted arrays, Maps objects,
 * RegExps their source. `undefined` when the text has no such constant.
 */
export function tableOf(text: string, name: string): unknown {
  const at = new RegExp(
    String.raw`^(?:export )?const ${name}\b[^=]*=\s*`,
    "m"
  ).exec(text);
  if (!at) {
    return undefined;
  }
  const start = at.index + at[0].length;
  const end = literalEndOf(text, start);
  const scope = new Proxy(
    {},
    {
      get: (_, key): unknown =>
        typeof key === "string" && key in globalThis
          ? Reflect.get(globalThis, key)
          : String(key),
      has: (_, key) => isIdentifier(key),
    }
  );
  // Our own gate tests' literal tables, read from this repo's history.
  const value: unknown = runInNewContext(`(${text.slice(start, end)})`, scope);
  return plain(value);
}

const totalOf = (value: unknown): number => {
  if (typeof value === "number") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.length;
  }
  if (value !== null && typeof value === "object") {
    const values = Object.values(value);
    return values.every((v) => typeof v === "string")
      ? values.length
      : values.reduce((sum: number, v) => sum + totalOf(v), 0);
  }
  return 0;
};

interface ControlRow {
  count: number;
  detail: string;
  file?: string;
  rule: string;
  view: string;
}

const ControlRowSchema = z.object({
  count: z.number(),
  detail: z.string(),
  file: z.string().optional(),
  rule: z.string(),
  view: z.string(),
});

/**
 * The base's control exceptions with each renamed view under its new name: a view the head no longer has, whose rows
 * (rule, detail, count) are exactly those of one view the base lacked, was renamed, not given a new allowance. Pure.
 */
export function renamedControlViewsOf(base: string, head: string): string {
  const baseRows = ControlRowSchema.array().parse(JSON.parse(base));
  const headRows = ControlRowSchema.array().parse(JSON.parse(head));
  const rowsOf = (rows: ControlRow[], view: string) =>
    JSON.stringify(
      rows
        .filter((r) => r.view === view)
        .map((r) => JSON.stringify([r.rule, r.detail, r.count]))
        .sort((a, b) => a.localeCompare(b))
    );
  const baseViews = new Set(baseRows.map((r) => r.view));
  const headViews = new Set(headRows.map((r) => r.view));
  const gone = [...baseViews].filter((v) => !headViews.has(v));
  const added = [...headViews].filter((v) => !baseViews.has(v));
  const renamed = new Map<string, string>();
  for (const was of gone) {
    const matches = added.filter(
      (now) => rowsOf(baseRows, was) === rowsOf(headRows, now)
    );
    if (matches.length === 1 && matches[0] !== undefined) {
      renamed.set(was, matches[0]);
    }
  }
  return JSON.stringify(
    baseRows.map((r) => ({
      count: r.count,
      detail: r.detail,
      file: r.file,
      rule: r.rule,
      view: renamed.get(r.view) ?? r.view,
    }))
  );
}

/**
 * The file an entry names (`apps/x.ts:take` or `rule:apps/x.ts:line` → `apps/x.ts`), or undefined when it names none.
 * A path has an extension or two slashes (`apps/server/src`), so a rule id (`typescript/no-floating-promises`) never
 * passes as a moved path.
 */
const pathOf = (entry: string) =>
  entry.split(":").find((part) => /\/[^/]*\.[^/.]+$|\/.*\//u.test(part));

/**
 * Each way `head` rose over `base`: a number up, a key or item added. An added path-keyed entry passes when its path
 * did not exist at the base and the table's total did not rise (a moved file keeps its allowance). Pure.
 */
export function risesOf(
  base: unknown,
  head: unknown,
  label: string,
  existedAtBase: (path: string) => boolean,
  totals: { base: number; head: number } = {
    base: totalOf(base),
    head: totalOf(head),
  }
): string[] {
  const isMove = (entry: string) => {
    const path = pathOf(entry);
    return (
      path !== undefined && !existedAtBase(path) && totals.head <= totals.base
    );
  };
  if (typeof base === "number" && typeof head === "number") {
    return head > base ? [`${label} rose (${base} -> ${head})`] : [];
  }
  if (Array.isArray(base) && Array.isArray(head)) {
    const was = new Set(base.map((item) => JSON.stringify(item)));
    return head
      .filter((item) => !was.has(JSON.stringify(item)))
      .filter((item) => !(typeof item === "string" && isMove(item)))
      .map((item) => `${label} gained ${JSON.stringify(item)}`);
  }
  if (isObject(base) && isObject(head)) {
    const before = base;
    return Object.entries(head).flatMap(([key, value]) => {
      if (!(key in before)) {
        // A folder-keyed group (`<folder>:<name>` → its files) moves when every file under it is new.
        const isMovedGroup =
          value !== null &&
          typeof value === "object" &&
          !Array.isArray(value) &&
          Object.keys(value).length > 0 &&
          Object.keys(value).every(isMove);
        return isMove(key) || isMovedGroup ? [] : [`${label} gained "${key}"`];
      }
      return risesOf(
        before[key],
        value,
        `${label}["${key}"]`,
        existedAtBase,
        totals
      );
    });
  }
  return [];
}

export interface Zone {
  name: string;
  patterns: string[];
}

const FallowConfigSchema = z.object({
  boundaries: z
    .object({
      rules: z
        .array(z.object({ allow: z.array(z.string()), from: z.string() }))
        .optional(),
      zones: z
        .array(
          z.object({ name: z.string(), patterns: z.array(z.string()) }).loose()
        )
        .optional(),
    })
    .optional(),
  health: z.record(z.string(), z.number()).optional(),
  ignoreBinaries: z.array(z.string()).optional(),
  ignoreDependencies: z.array(z.string()).optional(),
  ignorePatterns: z.array(z.string()).optional(),
  ignoreUnresolvedImports: z.array(z.string()).optional(),
});

/** fallow's allowances: ignore lists, boundary allows (`from->to`, a new zone's own rules aside) and health limits. */
export function fallowAllowancesOf(raw: string) {
  const config = FallowConfigSchema.parse(JSON.parse(raw));
  return {
    boundaries: Object.fromEntries(
      (config.boundaries?.rules ?? []).map((rule) => [
        rule.from,
        rule.allow.toSorted(),
      ])
    ),
    health: config.health ?? {},
    ignoreBinaries: config.ignoreBinaries ?? [],
    ignoreDependencies: config.ignoreDependencies ?? [],
    ignorePatterns: config.ignorePatterns ?? [],
    ignoreUnresolvedImports: config.ignoreUnresolvedImports ?? [],
    zones: config.boundaries?.zones ?? [],
  };
}

const isIn = (zone: Zone, file: string) =>
  zone.patterns.some((pattern) => new Bun.Glob(pattern).match(file));
/** A file's zone: the first that matches, as fallow assigns it. */
const zoneOf = (zones: Zone[], file: string) =>
  zones.find((zone) => isIn(zone, file))?.name;

const NOT_CODE = /\.md$/u;

/**
 * For each zone the head has and the base lacks, the base zones its files came from; `undefined` among them for a file
 * the base neither had nor renamed, a file no zone held, or a pattern that matches nothing. A zone that says more than
 * its patterns (fallow's `root`, `autoDiscover`), or one with a `!` pattern, is not judged here: then no zone has origins, and none is a split. Pure.
 */
export const newZoneOriginsOf = (
  base: Zone[],
  head: Zone[],
  headFiles: () => string[],
  originOf: (file: string) => string | undefined
): Map<string, Set<string | undefined>> => {
  const origins = new Map<string, Set<string | undefined>>();
  const known = new Set(base.map(({ name }) => name));
  const added = head.filter(({ name }) => !known.has(name));
  const isPlain = (zone: Zone) =>
    Array.isArray(zone.patterns) &&
    // Bun reads a leading `!` as "every file but", fallow as a letter.
    zone.patterns.every((pattern) => !pattern.startsWith("!")) &&
    Object.keys(zone).length === 2;
  if (added.length === 0 || ![...base, ...head].every(isPlain)) {
    return origins;
  }
  const files = headFiles().filter((file) => !NOT_CODE.test(file));
  for (const zone of added) {
    const from = origins.get(zone.name) ?? new Set();
    origins.set(zone.name, from);
    for (const file of files) {
      if (isIn(zone, file) && zoneOf(head, file) === zone.name) {
        const origin = originOf(file);
        from.add(origin === undefined ? undefined : zoneOf(base, origin));
      }
    }
    const isDead = (pattern: string) =>
      !files.some((file) => new Bun.Glob(pattern).match(file));
    if (zone.patterns.some(isDead)) {
      from.add(undefined);
    }
  }
  return origins;
};

/**
 * Whether `from` gaining the new zone `to` opens nothing: `to` holds at least one file, and each came from `from` or
 * from a zone `from` already reached at the base. What `to` itself may import is held by the order tests. Pure.
 */
export const isZoneSplit = (
  baseAllows: Record<string, string[]>,
  origins: ReadonlyMap<string, ReadonlySet<string | undefined>>,
  from: string,
  to: string
) => {
  const reached = new Set<string | undefined>([
    from,
    ...(baseAllows[from] ?? []),
  ]);
  const cameFrom = [...(origins.get(to) ?? [])];
  return cameFrom.length > 0 && cameFrom.every((zone) => reached.has(zone));
};

/** The ast-grep inventory without the new rules (a rule file the head has and the base did not): a new rule's first
 * count is nothing risen. Any other key stays and is compared. Pure. */
export const withoutNewSwiftRules = (
  file: string,
  inventory: Record<string, number>,
  hadAtBase: (path: string) => boolean,
  hasAtHead: (path: string) => boolean
): Record<string, number> => {
  if (file !== SWIFT_AST_BASELINE) {
    return inventory;
  }
  return Object.fromEntries(
    Object.entries(inventory).filter(([key]) => {
      const rule = SWIFT_RULE_PREFIX.exec(key)?.groups?.rule;
      const path = `rules/swift/${rule}.yml`;
      return !(
        rule !== undefined &&
        rule !== "" &&
        !hadAtBase(path) &&
        hasAtHead(path)
      );
    })
  );
};

/** Compare the historical policy under its current rule ID, preserving every path, method and count. */
export const baseInventoryOf = (file: string, text: string): unknown => {
  const from = ":policy_violations:desk-sql:";
  const to = ":policy_violations:agent-service-sql:";
  if (
    file !== "scripts/gates/fallow-policy-baseline.json" ||
    !text.includes(from)
  ) {
    return JSON.parse(text);
  }
  if (text.includes(to)) {
    throw new Error("Mixed agent service SQL rule IDs in the base inventory");
  }
  return JSON.parse(text.replaceAll(from, to));
};
