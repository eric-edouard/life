// Deterministic sharding for `scripts/gates/lint-suppressions/*.json`.
// `bun lint` reads/writes one suppressions file, so callers materialize a temp copy and write changed shards back.

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { z } from "zod";

export const LINT_SUPPRESSIONS_DIR = "scripts/gates/lint-suppressions";

const RuleEntrySchema = z.object({ count: z.number().int().nonnegative() });
const SuppressionsSchema = z.record(
  z.string(),
  z.record(z.string(), RuleEntrySchema)
);

export type LintSuppressions = z.infer<typeof SuppressionsSchema>;

/** Deterministic shard filename for a repo-relative source file path. Pure. */
export const lintSuppressionShardOf = (filePath: string): string => {
  if (
    filePath.startsWith("apps/server/src/agent-service/") ||
    filePath.startsWith("apps/server/src/agent-service-reads/")
  ) {
    return "apps-server-agent.json";
  }
  if (filePath.startsWith("apps/server/src/host/")) {
    return "apps-server-host.json";
  }
  if (filePath.startsWith("apps/server/src/memory/")) {
    return "apps-server-memory.json";
  }
  if (filePath.startsWith("apps/server/src/sources/")) {
    return "apps-server-sources.json";
  }
  if (filePath.startsWith("apps/server/src/")) {
    return "apps-server-other.json";
  }
  if (filePath.startsWith("scripts/")) {
    return "scripts.json";
  }
  return "other.json";
};

const sortedRecordOf = <T>(record: Record<string, T>): Record<string, T> =>
  Object.fromEntries(
    Object.entries(record).toSorted(([a], [b]) => a.localeCompare(b))
  );

/** Merges parsed shard objects, rejecting any file path present in more than one shard. Pure. */
export const mergeLintSuppressionShards = (
  shards: readonly { data: LintSuppressions; name: string }[]
): LintSuppressions => {
  const merged: LintSuppressions = {};
  const owner = new Map<string, string>();
  for (const { data, name } of shards) {
    for (const [filePath, rules] of Object.entries(data)) {
      const existing = owner.get(filePath);
      if (existing !== undefined) {
        throw new Error(
          `Duplicate lint suppression key "${filePath}" in ${existing} and ${name}`
        );
      }
      owner.set(filePath, name);
      merged[filePath] = sortedRecordOf(rules);
    }
  }
  return sortedRecordOf(merged);
};

/** Parses and merges all `*.json` shards in `dir` (sorted by name), rejecting duplicate keys across shards. */
export const readLintSuppressions = (
  dir: string = LINT_SUPPRESSIONS_DIR
): LintSuppressions => {
  const names = readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .toSorted((a, b) => a.localeCompare(b));
  const shards = names.map((name) => ({
    data: SuppressionsSchema.parse(
      JSON.parse(readFileSync(join(dir, name), "utf8"))
    ),
    name,
  }));
  return mergeLintSuppressionShards(shards);
};

/** Splits `merged` into deterministic shards and writes only shards whose content changed. */
export const writeLintSuppressions = (
  merged: LintSuppressions,
  dir: string = LINT_SUPPRESSIONS_DIR
): void => {
  mkdirSync(dir, { recursive: true });
  const buckets = new Map<string, LintSuppressions>();
  for (const [filePath, rules] of Object.entries(merged)) {
    const shard = lintSuppressionShardOf(filePath);
    const bucket = buckets.get(shard) ?? {};
    bucket[filePath] = sortedRecordOf(rules);
    buckets.set(shard, bucket);
  }
  const existing = new Set(
    readdirSync(dir).filter((name) => name.endsWith(".json"))
  );
  for (const name of existing) {
    if (!buckets.has(name)) {
      rmSync(join(dir, name), { force: true });
    }
  }
  for (const [name, bucket] of [...buckets.entries()].toSorted(([a], [b]) =>
    a.localeCompare(b)
  )) {
    const target = join(dir, name);
    const next = `${JSON.stringify(sortedRecordOf(bucket), undefined, 2)}\n`;
    const prev = existsSync(target) ? readFileSync(target, "utf8") : undefined;
    if (prev !== next) {
      writeFileSync(target, next);
    }
  }
};

/**
 * Materializes all shards into one temporary file for `bun lint --suppressions-location=<path>`, runs `fn`, optionally
 * writes updated suppressions back to their shards, and always deletes the temporary directory.
 */
export const withLintSuppressionsFile = <T>(
  fn: (suppressionsPath: string) => T,
  options?: { dir?: string; writeBack?: boolean }
): T => {
  const dir = options?.dir ?? LINT_SUPPRESSIONS_DIR;
  const tempDir = mkdtempSync(join(tmpdir(), "life-lint-suppressions-"));
  const tempFile = join(tempDir, "lint-suppressions.json");
  try {
    const merged = readLintSuppressions(dir);
    writeFileSync(tempFile, `${JSON.stringify(merged, undefined, 2)}\n`);
    const result = fn(tempFile);
    if (options?.writeBack === true && existsSync(tempFile)) {
      const updated = SuppressionsSchema.parse(
        JSON.parse(readFileSync(tempFile, "utf8"))
      );
      writeLintSuppressions(updated, dir);
    }
    return result;
  } finally {
    rmSync(tempDir, { force: true, recursive: true });
  }
};
