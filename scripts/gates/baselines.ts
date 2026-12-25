// Baselines never rise (`repo.gating.baselines-shrink`): every exception inventory and cap, in JSON or in a gate
// test's code, is read at the base and at the head; a number may only fall and nothing may be added. A path-keyed entry
// may appear only for a path the base did not have, with its table's total not rising (a move). A table the base lacks
// is new: nothing to compare. A new fallow allowance needs its `exemptions.json` row, unless its zone is new and holds
// only files the importing zone could already reach (a folder split, `isZoneSplit`). Run by the check
// (`bun scripts/gates/baselines.ts --base <ref>`) with the real date and issue states, and by the merge door.

import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { git, gitOut } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

import { parseScriptArgs } from "../shared/script-cli";
import { readRenames } from "./check-scope";
import type { Exemption } from "./exemptions";
import {
  exemptionKey,
  issueStateReader,
  laterDuesOf,
  overdueOf,
  parseExemptions,
} from "./exemptions";
import type { RetiringEntry } from "./retiring";
import { parseRetiringList, patternOf, runGitGrep } from "./retiring";

export { issueStateReader } from "./exemptions";

/**
 * In-code ratchet tables by file: each holds `const NAME … = <literal>` for each name. Not `APPLE_PRIMITIVES`: it lists
 * the design system's parts, not exceptions; a new part is the builder's call, shown in the diff, and needs its gallery
 * sample (`gallery-exceptions.json` stays here).
 */
const CODE_TABLES_BY_FILE: Record<string, readonly string[]> = {
  "scripts/gates/android-layers.test.ts": [
    "CONNECTOR_FEATURE_EXCEPTIONS",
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
  "scripts/gates/lint-suppressions.json",
  "scripts/gates/periphery-baseline.json",
  "scripts/gates/permanent-allowances.json",
  "scripts/gates/swift-ast-baseline.json",
  "scripts/gates/swift-ceilings.json",
  "scripts/gates/swiftlint-baseline.json",
  "scripts/gates/ui-copy-repeats.json",
];

const LINE_CAPS = "scripts/gates/line-caps.json";
const RETIRING = "scripts/gates/retiring.json";
const EXEMPTIONS = "scripts/gates/exemptions.json";
const APPROVED_DRIFT_PATH = "scripts/gates/approved-drift.json";
export const UNAUDITED = "round-1-unaudited";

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
    return;
  }
  const start = at.index + at[0].length;
  const end = literalEndOf(text, start);
  const scope = new Proxy(
    {},
    { get: (_, key) => String(key), has: (_, key) => isIdentifier(key) }
  );
  // Our own gate tests' literal tables, read from this repo's history.
  const value = new Function(
    "scope",
    `with (scope) { return (${text.slice(start, end)}); }`
  )(scope);
  return plain(value);
}

const plain = (value: unknown): unknown => {
  if (value instanceof Set) {
    return [...value].map(plain).sort();
  }
  if (value instanceof Map) {
    return Object.fromEntries(
      [...value].map(([k, v]) => [String(k), plain(v)])
    );
  }
  if (value instanceof RegExp) {
    return value.source;
  }
  if (Array.isArray(value)) {
    return value.map(plain);
  }
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([k, v]) => [k, plain(v)])
    );
  }
  return value;
};

const totalOf = (value: unknown): number => {
  if (typeof value === "number") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.length;
  }
  if (value && typeof value === "object") {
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

/**
 * The base's control exceptions with each renamed view under its new name: a view the head no longer has, whose rows
 * (rule, detail, count) are exactly those of one view the base lacked, was renamed, not given a new allowance. Pure.
 */
export function renamedControlViewsOf(base: string, head: string): string {
  const baseRows = JSON.parse(base) as ControlRow[];
  const headRows = JSON.parse(head) as ControlRow[];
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
  if (base && head && typeof base === "object" && typeof head === "object") {
    const before = base as Record<string, unknown>;
    return Object.entries(head as Record<string, unknown>).flatMap(
      ([key, value]) => {
        if (!(key in before)) {
          // A folder-keyed group (`<folder>:<name>` → its files) moves when every file under it is new.
          const isMovedGroup =
            value !== null &&
            typeof value === "object" &&
            !Array.isArray(value) &&
            Object.keys(value).length > 0 &&
            Object.keys(value).every(isMove);
          return isMove(key) || isMovedGroup
            ? []
            : [`${label} gained "${key}"`];
        }
        return risesOf(
          before[key],
          value,
          `${label}["${key}"]`,
          existedAtBase,
          totals
        );
      }
    );
  }
  return [];
}

interface Zone {
  name: string;
  patterns: string[];
}

/** fallow's allowances: ignore lists, boundary allows (`from->to`, a new zone's own rules aside) and health limits. */
export function fallowAllowancesOf(raw: string) {
  const config = JSON.parse(raw) as {
    boundaries?: {
      rules?: { allow: string[]; from: string }[];
      zones?: Zone[];
    };
    health?: Record<string, number>;
    ignoreBinaries?: string[];
    ignoreDependencies?: string[];
    ignorePatterns?: string[];
    ignoreUnresolvedImports?: string[];
  };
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

export const SWIFT_AST_BASELINE = "scripts/gates/swift-ast-baseline.json";
const SWIFT_RULE_PREFIX = /^swift-(?<rule>[^:]+).*$/u;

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
      return !(rule && !hadAtBase(path) && hasAtHead(path));
    })
  );
};

const retiringKey = (entry: RetiringEntry) =>
  JSON.stringify([entry.issue, entry.args]);

export type Side = "base" | "head";
/** A file's text on a side, or undefined when that side lacks it. */
export type ReadAt = (side: Side, path: string) => string | undefined;

const both = (read: ReadAt, path: string) => {
  const base = read("base", path);
  const head = read("head", path);
  return base === undefined || head === undefined ? undefined : { base, head };
};

/** An added allowance passes only with its exemptions row (`gate`, `path`, `match` = the allowance). */
const unlistedOf = (
  added: string[],
  gate: string,
  path: string,
  rows: Exemption[]
) =>
  added.filter(
    (match) =>
      !rows.some((r) => r.gate === gate && r.path === path && r.match === match)
  );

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

/** Every rise between the base and the head across the registered inventories. Pure over `read`. */
export function baselineRisesOf(
  read: ReadAt,
  existedAtBase: (path: string) => boolean,
  headFiles: () => string[],
  countAtBase: (args: string[]) => number,
  /** Each moved file's old path, by its new one; read only when the head has a new zone. */
  readMoves: () => ReadonlyMap<string, string>
): string[] {
  const problems: string[] = [];
  const headRows = parseExemptions(
    read("head", EXEMPTIONS) ?? "[]",
    EXEMPTIONS
  );
  for (const [file, name] of CODE_TABLES) {
    const sides = both(read, file);
    const base = sides && tableOf(sides.base, name);
    const head = sides && tableOf(sides.head, name);
    if (base !== undefined && head !== undefined) {
      problems.push(...risesOf(base, head, `${file} ${name}`, existedAtBase));
    }
  }
  for (const file of JSON_TABLES) {
    const sides = both(read, file);
    if (sides) {
      problems.push(
        ...risesOf(
          baseInventoryOf(file, sides.base),
          withoutNewSwiftRules(
            file,
            JSON.parse(sides.head),
            existedAtBase,
            (path) => headFiles().includes(path)
          ),
          file,
          existedAtBase
        )
      );
    }
  }
  // Marks keep their semantic allowance when a Swift view moves to its own file.
  const controlsPath = "docs/design/control-exceptions.json";
  const controls = both(read, controlsPath);
  if (controls) {
    const counts = (text: string) => {
      const out: Record<string, number> = {};
      for (const row of JSON.parse(text) as {
        count: number;
        detail: string;
        rule: string;
        view: string;
      }[]) {
        const key = JSON.stringify([row.rule, row.view, row.detail]);
        out[key] = (out[key] ?? 0) + row.count;
      }
      return out;
    };
    problems.push(
      ...risesOf(
        counts(renamedControlViewsOf(controls.base, controls.head)),
        counts(controls.head),
        controlsPath,
        existedAtBase
      )
    );
  }
  // A line cap's key removed while its files remain uncaps them (the other tables are exact: a key goes at zero).
  const caps = both(read, LINE_CAPS);
  if (caps) {
    const head = JSON.parse(caps.head) as Record<string, number>;
    problems.push(
      ...Object.keys(JSON.parse(caps.base) as Record<string, number>)
        .filter(
          (prefix) =>
            !(prefix in head) && headFiles().some((f) => f.startsWith(prefix))
        )
        .map(
          (prefix) =>
            `${LINE_CAPS} removed the cap on "${prefix}" while its files remain`
        )
    );
  }
  const retiring = both(read, RETIRING);
  if (retiring) {
    // The base is read loosely: an entry from before `due` existed still has its `max`.
    const baseList = JSON.parse(retiring.base) as RetiringEntry[];
    const headList = parseRetiringList(retiring.head);
    // Keyed by issue and pattern, not pathspec: a moved file keeps its entry; entries sharing a pattern sum.
    const keyOf = (e: RetiringEntry) => `#${e.issue} ${patternOf(e.args)}`;
    const maxes = (list: RetiringEntry[]) => {
      const out: Record<string, number> = {};
      for (const e of list) {
        out[keyOf(e)] = (out[keyOf(e)] ?? 0) + e.max;
      }
      return out;
    };
    const before = maxes(baseList);
    // A new entry lists a legacy path the base already had: its max may not exceed the base's uses.
    const listed = headList.filter((e) => !(keyOf(e) in before));
    problems.push(
      ...risesOf(
        before,
        maxes(headList.filter((e) => keyOf(e) in before)),
        RETIRING,
        () => true
      ),
      ...listed
        .filter((e) => e.max > countAtBase(e.args))
        .map(
          (e) =>
            `${RETIRING} lists ${keyOf(e)} with max ${e.max}, above its ${countAtBase(e.args)} uses at the base`
        ),
      ...laterDuesOf(
        baseList.filter((e) => e.due),
        headList,
        retiringKey
      )
    );
  }
  const exemptions = both(read, EXEMPTIONS);
  if (exemptions) {
    problems.push(
      ...laterDuesOf(parseExemptions(exemptions.base), headRows, exemptionKey)
    );
  }
  const fallow = both(read, ".fallowrc.json");
  if (fallow) {
    const [base, head] = [
      fallowAllowancesOf(fallow.base),
      fallowAllowancesOf(fallow.head),
    ];
    problems.push(
      ...risesOf(base.health, head.health, ".fallowrc.json health", () => true)
    );
    let moves: ReadonlyMap<string, string> | undefined;
    const origins = newZoneOriginsOf(
      base.zones,
      head.zones,
      headFiles,
      (file) => {
        if (existedAtBase(file)) {
          return file;
        }
        moves ??= readMoves();
        return moves.get(file);
      }
    );
    const added = [
      ...(
        [
          "ignoreBinaries",
          "ignoreDependencies",
          "ignorePatterns",
          "ignoreUnresolvedImports",
        ] as const
      ).flatMap((list) =>
        head[list].filter((item) => !base[list].includes(item))
      ),
      ...Object.entries(head.boundaries)
        .filter(([from]) => from in base.boundaries)
        .flatMap(([from, allow]) =>
          allow
            .filter((to) => !base.boundaries[from]?.includes(to))
            .filter((to) => !isZoneSplit(base.boundaries, origins, from, to))
            .map((to) => `${from}->${to}`)
        ),
    ];
    problems.push(
      ...unlistedOf(added, "fallow", ".fallowrc.json", headRows).map(
        (item) =>
          `.fallowrc.json gained ${item} without its exemptions.json row (gate fallow)`
      )
    );
  }
  const drift = both(read, APPROVED_DRIFT_PATH);
  if (drift) {
    const count = (raw: string) =>
      (JSON.parse(raw) as { ruling?: string }[]).filter((line) =>
        line.ruling?.startsWith(UNAUDITED)
      ).length;
    problems.push(
      ...risesOf(
        count(drift.base),
        count(drift.head),
        `${APPROVED_DRIFT_PATH} ${UNAUDITED} lines`,
        () => true
      )
    );
  }
  return problems;
}

export interface DatedProblems {
  blocking: string[];
  listed: string[];
}

/** The head's dated rows past due on `today`, and the issues they name that are closed. Pure. */
export function datedProblemsOf(
  read: ReadAt,
  today: string,
  issueState: (issue: number) => "open" | "closed" | "unread"
): DatedProblems {
  const exemptions = parseExemptions(
    read("head", EXEMPTIONS) ?? "[]",
    EXEMPTIONS
  );
  const retiring = parseRetiringList(read("head", RETIRING) ?? "[]").filter(
    (e) => e.max > 0
  );
  const baseExRaw = read("base", EXEMPTIONS);
  const parsedBaseEx: Exemption[] | undefined =
    baseExRaw === undefined ? undefined : JSON.parse(baseExRaw);
  const baseExKeys = parsedBaseEx
    ? new Set(parsedBaseEx.map(exemptionKey))
    : undefined;
  const baseRetRaw = read("base", RETIRING);
  const baseRetList: RetiringEntry[] | undefined =
    baseRetRaw === undefined ? undefined : JSON.parse(baseRetRaw);
  const baseRetKeys = baseRetList
    ? new Set(baseRetList.map(retiringKey))
    : undefined;
  const baseRetPats = baseRetList
    ? new Set(baseRetList.map((e) => `#${e.issue} ${patternOf(e.args)}`))
    : undefined;
  const blocking: string[] = [];
  const listed: string[] = [];
  for (const r of overdueOf(exemptions, today)) {
    const msg = `${EXEMPTIONS}: ${exemptionKey(r)} is past due (${r.due})`;
    const isNew = baseExKeys !== undefined && !baseExKeys.has(exemptionKey(r));
    (isNew ? blocking : listed).push(msg);
  }
  for (const e of overdueOf(retiring, today)) {
    const msg = `${RETIRING}: #${e.issue} ${e.args[0]} is past due (${e.due}) with ${e.max} uses left`;
    const isNew =
      baseRetKeys !== undefined &&
      !baseRetKeys.has(retiringKey(e)) &&
      !baseRetPats?.has(`#${e.issue} ${patternOf(e.args)}`);
    (isNew ? blocking : listed).push(msg);
  }
  const issues = [
    ...new Set([...exemptions, ...retiring].map((row) => row.issue)),
  ].toSorted();
  for (const issue of issues) {
    if (issueState(issue) === "closed") {
      listed.push(
        `#${issue} is closed but rows in ${EXEMPTIONS} or ${RETIRING} still name it`
      );
    }
  }
  return { blocking, listed };
}

/** Reads `ref`'s files as the base and the working tree (or `head`, a tree or commit) as the head. */
export function readerOf(
  baseRef: string,
  headRef?: string,
  cwd = LIFE_CODE_DIR
): ReadAt {
  return (side, path) => {
    if (side === "head" && !headRef) {
      const at = join(cwd, path);
      return existsSync(at) ? readFileSync(at, "utf-8") : undefined;
    }
    const res = git(cwd, [
      "show",
      `${side === "base" ? baseRef : headRef}:${path}`,
    ]);
    return res.exitCode === 0 ? res.stdout.toString() : undefined;
  };
}

/** The files of `ref` (a commit or tree), or the working tree's when none. */
export const filesOf = (ref?: string, cwd = LIFE_CODE_DIR) => {
  let files: string[] | undefined;
  return () => {
    files ??= gitOut(
      cwd,
      // NUL-separated: git would quote a name with non-ASCII letters, and no pattern would match it.
      ref ? ["ls-tree", "-r", "-z", "--name-only", ref] : ["ls-files", "-z"]
    )
      .split("\0")
      .filter(Boolean);
    return files;
  };
};

/** The merge door's check: rises from `base` to the merged `tree`. */
export const checkBaselinesMerge = (
  base: string,
  tree: string,
  cwd = LIFE_CODE_DIR
) => {
  const rises = baselineRisesOf(
    readerOf(base, tree, cwd),
    existedAtOf(base, cwd),
    filesOf(tree, cwd),
    countAtOf(base, cwd),
    () => readRenames(cwd, base, tree)
  );
  return rises.length === 0 ? rises : [...rises, RISE_NEEDS_OWNER];
};

/** The one way past a rise: no PR line, doc or agent can approve it (AGENTS.md, "His word overrides any gate"). */
export const RISE_NEEDS_OWNER =
  "A baseline or ceiling rise lands only on the owner's own word in chat (never a PR, issue or agent quoting him): with it, merge with gh pr merge --squash --admin and name this skipped check in the PR body. Without it, fix the cause instead (move the code, or add the dated exemptions row where the message asks for one).";

/** How many lines a retiring entry's search finds at `ref`. */
export const countAtOf =
  (ref: string, cwd = LIFE_CODE_DIR) =>
  (args: string[]) =>
    runGitGrep(args, { cwd, ref }).matches.length;

export const existedAtOf =
  (baseRef: string, cwd = LIFE_CODE_DIR) =>
  (path: string) =>
    git(cwd, ["cat-file", "-e", `${baseRef}:${path}`]).exitCode === 0;

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: { base: { type: "string" } },
    usage: "Usage: bun scripts/gates/baselines.ts [--base <ref>]",
  });
  // The merge base by default: main's later drops are not this branch's rises.
  const base =
    values.base ??
    gitOut(LIFE_CODE_DIR, ["merge-base", "origin/main", "HEAD"]).trim();
  const read = readerOf(base);
  const dated = datedProblemsOf(
    read,
    clock().toISOString().slice(0, 10),
    issueStateReader()
  );
  for (const item of dated.listed) {
    process.stdout.write(`listed: ${item}\n`);
  }
  const problems = [
    ...baselineRisesOf(
      read,
      existedAtOf(base),
      filesOf(),
      countAtOf(base),
      () => readRenames(LIFE_CODE_DIR, base)
    ),
    ...dated.blocking,
  ];
  if (problems.length > 0) {
    console.error(problems.join("\n"));
    process.exit(1);
  }
}
