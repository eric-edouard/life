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
import { z } from "zod";

import { parseScriptArgs } from "../shared/script-cli";
import {
  baseInventoryOf,
  CODE_TABLES,
  fallowAllowancesOf,
  isZoneSplit,
  JSON_TABLES,
  newZoneOriginsOf,
  renamedControlViewsOf,
  risesOf,
  SWIFT_AST_BASELINE,
  tableOf,
  UNAUDITED,
  withoutNewSwiftRules,
} from "./baselines-tables";
import { readRenames } from "./check-scope";
import type { Exemption } from "./exemptions";
import {
  exemptionKey,
  laterDuesOf,
  overdueOf,
  parseExemptions,
} from "./exemptions";
import type { RetiringEntry } from "./retiring";
import { parseRetiringList, patternOf, runGitGrep } from "./retiring";

export {
  baseInventoryOf,
  CODE_TABLES,
  fallowAllowancesOf,
  isZoneSplit,
  JSON_TABLES,
  newZoneOriginsOf,
  NOT_RATCHETS,
  renamedControlViewsOf,
  risesOf,
  SWIFT_AST_BASELINE,
  tableOf,
  UNAUDITED,
  withoutNewSwiftRules,
} from "./baselines-tables";

const LINE_CAPS = "scripts/gates/line-caps.json";
const RETIRING = "scripts/gates/retiring.json";
const EXEMPTIONS = "scripts/gates/exemptions.json";
const APPROVED_DRIFT_DIR = "scripts/gates/approved-drift";
const LINT_SUPPRESSIONS_DIR = "scripts/gates/lint-suppressions";
const ShardedRecordSchema = z.record(z.string(), z.unknown());
const ShardedDriftSchema = z.array(
  z.object({ key: z.string().optional(), ruling: z.string().optional() })
);

const retiringKey = (entry: RetiringEntry) =>
  JSON.stringify([entry.issue ?? null, entry.args]);

const retiringPatternKey = (entry: RetiringEntry) =>
  `${entry.issue !== undefined ? `#${entry.issue} ` : ""}${patternOf(entry.args)}`;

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

const shardPathsOf = (files: readonly string[], dir: string): string[] => {
  const prefix = `${dir}/`;
  return files
    .filter((file) => file.startsWith(prefix) && file.endsWith(".json"))
    .toSorted((a, b) => a.localeCompare(b));
};

const readShardedObject = (
  read: ReadAt,
  side: Side,
  dir: string,
  files: readonly string[]
): {
  duplicates: string[];
  value: Record<string, unknown> | undefined;
} => {
  const shards = shardPathsOf(files, dir)
    .map((path) => ({ path, raw: read(side, path) }))
    .filter(
      (item): item is { path: string; raw: string } => item.raw !== undefined
    );
  if (shards.length === 0) {
    return { duplicates: [], value: undefined };
  }
  const merged: Record<string, unknown> = {};
  const owner = new Map<string, string>();
  const duplicates: string[] = [];
  for (const { path, raw } of shards) {
    const parsed = ShardedRecordSchema.parse(JSON.parse(raw));
    for (const [key, value] of Object.entries(parsed)) {
      const existing = owner.get(key);
      if (existing !== undefined) {
        duplicates.push(
          `${dir}: duplicate key "${key}" in ${existing} and ${path}`
        );
      } else {
        owner.set(key, path);
        merged[key] = value;
      }
    }
  }
  return { duplicates, value: merged };
};

const readShardedDrift = (
  read: ReadAt,
  side: Side,
  dir: string,
  files: readonly string[]
): {
  duplicates: string[];
  rows: { key?: string; ruling?: string }[] | undefined;
} => {
  const shards = shardPathsOf(files, dir)
    .map((path) => ({ path, raw: read(side, path) }))
    .filter(
      (item): item is { path: string; raw: string } => item.raw !== undefined
    );
  if (shards.length === 0) {
    return { duplicates: [], rows: undefined };
  }
  const rows: { key?: string; ruling?: string }[] = [];
  const owner = new Map<string, string>();
  const duplicates: string[] = [];
  for (const { path, raw } of shards) {
    const parsed = ShardedDriftSchema.parse(JSON.parse(raw));
    for (const row of parsed) {
      if (typeof row.key === "string") {
        const existing = owner.get(row.key);
        if (existing !== undefined) {
          duplicates.push(
            `${dir}: duplicate key "${row.key}" in ${existing} and ${path}`
          );
        } else {
          owner.set(row.key, path);
        }
      }
      rows.push(row);
    }
  }
  return { duplicates, rows };
};

/** Every rise between the base and the head across the registered inventories. Pure over `read`. */
export function baselineRisesOf(
  read: ReadAt,
  existedAtBase: (path: string) => boolean,
  headFiles: () => string[],
  countAtBase: (args: string[]) => number,
  /** Each moved file's old path, by its new one; read only when the head has a new zone. */
  readMoves: () => ReadonlyMap<string, string>,
  baseFiles: () => string[] = headFiles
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
      const head: unknown = JSON.parse(sides.head);
      problems.push(
        ...risesOf(
          baseInventoryOf(file, sides.base),
          file === SWIFT_AST_BASELINE
            ? withoutNewSwiftRules(
                file,
                z.record(z.string(), z.number()).parse(head),
                existedAtBase,
                (path) => headFiles().includes(path)
              )
            : head,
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
    const ControlCountSchema = z.array(
      z.object({
        count: z.number(),
        detail: z.string(),
        rule: z.string(),
        view: z.string(),
      })
    );
    const counts = (text: string) => {
      const out: Record<string, number> = {};
      for (const row of ControlCountSchema.parse(JSON.parse(text))) {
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
    const NumberRecord = z.record(z.string(), z.number());
    const head = NumberRecord.parse(JSON.parse(caps.head));
    problems.push(
      ...Object.keys(NumberRecord.parse(JSON.parse(caps.base)))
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
    const LooseRetiringEntry = z.object({
      args: z.array(z.string()),
      due: z.string().default(""),
      issue: z.number().optional(),
      max: z.number(),
      until: z.string().default(""),
    });
    const baseList: RetiringEntry[] = LooseRetiringEntry.array().parse(
      JSON.parse(retiring.base)
    );
    const headList = parseRetiringList(retiring.head);
    // Keyed by optional issue and pattern, not pathspec: a moved file keeps its entry; entries sharing a pattern sum.
    const keyOf = retiringPatternKey;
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
            .filter((to) => base.boundaries[from]?.includes(to) !== true)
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
  const baseLint = readShardedObject(
    read,
    "base",
    LINT_SUPPRESSIONS_DIR,
    baseFiles()
  );
  const headLint = readShardedObject(
    read,
    "head",
    LINT_SUPPRESSIONS_DIR,
    headFiles()
  );
  problems.push(...headLint.duplicates);
  if (baseLint.value !== undefined && headLint.value !== undefined) {
    problems.push(
      ...risesOf(
        baseLint.value,
        headLint.value,
        LINT_SUPPRESSIONS_DIR,
        existedAtBase
      )
    );
  }
  const baseDrift = readShardedDrift(
    read,
    "base",
    APPROVED_DRIFT_DIR,
    baseFiles()
  );
  const headDrift = readShardedDrift(
    read,
    "head",
    APPROVED_DRIFT_DIR,
    headFiles()
  );
  problems.push(...headDrift.duplicates);
  if (baseDrift.rows !== undefined && headDrift.rows !== undefined) {
    const count = (rows: { ruling?: string }[]) =>
      rows.filter((line) => line.ruling?.startsWith(UNAUDITED) === true).length;
    problems.push(
      ...risesOf(
        count(baseDrift.rows),
        count(headDrift.rows),
        `${APPROVED_DRIFT_DIR} ${UNAUDITED} lines`,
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

/** The head's dated rows past due on `today`. Pure. */
export function datedProblemsOf(read: ReadAt, today: string): DatedProblems {
  const exemptions = parseExemptions(
    read("head", EXEMPTIONS) ?? "[]",
    EXEMPTIONS
  );
  const retiring = parseRetiringList(read("head", RETIRING) ?? "[]").filter(
    (e) => e.max > 0
  );
  const LooseExemptionSchema = z.object({
    approved: z.string().optional(),
    due: z.string().default(""),
    gate: z.string(),
    issue: z.number().optional(),
    match: z.string().optional(),
    path: z.string(),
    reason: z.string().default(""),
  });
  const LooseRetiringSchema = z.object({
    args: z.array(z.string()),
    due: z.string().default(""),
    issue: z.number().optional(),
    max: z.number(),
    until: z.string().default(""),
  });
  const baseExRaw = read("base", EXEMPTIONS);
  const parsedBaseEx: Exemption[] | undefined =
    baseExRaw === undefined
      ? undefined
      : LooseExemptionSchema.array().parse(JSON.parse(baseExRaw));
  const baseExKeys = parsedBaseEx
    ? new Set(parsedBaseEx.map(exemptionKey))
    : undefined;
  const baseRetRaw = read("base", RETIRING);
  const baseRetList: RetiringEntry[] | undefined =
    baseRetRaw === undefined
      ? undefined
      : LooseRetiringSchema.array().parse(JSON.parse(baseRetRaw));
  const baseRetKeys = baseRetList
    ? new Set(baseRetList.map(retiringKey))
    : undefined;
  const baseRetPats = baseRetList
    ? new Set(baseRetList.map(retiringPatternKey))
    : undefined;
  const blocking: string[] = [];
  const listed: string[] = [];
  for (const r of overdueOf(exemptions, today)) {
    const msg = `${EXEMPTIONS}: ${exemptionKey(r)} is past due (${r.due})`;
    const isNew = baseExKeys !== undefined && !baseExKeys.has(exemptionKey(r));
    (isNew ? blocking : listed).push(msg);
  }
  for (const e of overdueOf(retiring, today)) {
    const msg = `${RETIRING}: ${retiringPatternKey(e)} is past due (${e.due}) with ${e.max} uses left`;
    const isNew =
      baseRetKeys !== undefined &&
      !baseRetKeys.has(retiringKey(e)) &&
      baseRetPats?.has(retiringPatternKey(e)) !== true;
    (isNew ? blocking : listed).push(msg);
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
    if (side === "head" && (headRef === undefined || headRef === "")) {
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
      ref !== undefined && ref !== ""
        ? ["ls-tree", "-r", "-z", "--name-only", ref]
        : ["ls-files", "-z"]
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
    () => readRenames(cwd, base, tree),
    filesOf(base, cwd)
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
  const dated = datedProblemsOf(read, clock().toISOString().slice(0, 10));
  for (const item of dated.listed) {
    process.stdout.write(`listed: ${item}\n`);
  }
  const problems = [
    ...baselineRisesOf(
      read,
      existedAtOf(base),
      filesOf(),
      countAtOf(base),
      () => readRenames(LIFE_CODE_DIR, base),
      filesOf(base)
    ),
    ...dated.blocking,
  ];
  if (problems.length > 0) {
    process.stderr.write(`${problems.join("\n")}\n`);
    process.exit(1);
  }
}
