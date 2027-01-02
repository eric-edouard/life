// Creates a scrubbed, time-sliced synthetic copy of a Life data directory for cross-platform E2E tests.
// Hard safety gates: refuses any --out inside a git repo with a remote, strips outward settings via
// writeMeasuredSettings(), runs deterministic bijective PII replacement first, optional --helium LLM pass second,
// and finishes with a mandatory scanDirectory() gate against the original truth/.
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, extname, join, relative, resolve } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { git } from "@life/server/src/core/git";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { llmFor } from "@life/server/src/models/llm";
import type { VoiceModelOutput } from "@life/server/src/models/voice-model-call";
import { runVoiceModelCall } from "@life/server/src/models/voice-model-call";
import { z } from "zod";

import { writeMeasuredSettings } from "../evals/measured-copy";
import type { ScanFinding } from "../gates/scrub-check";
import { scanDirectory } from "../gates/scrub-check";
import { parseScriptArgs } from "../shared/script-cli";
import type { ReplacementRule, ReplacementTable } from "./anonymize-scrub";
import {
  applyDeterministicScrub,
  buildReplacementTable,
  isSqliteFile,
  rewriteSqliteDatabase,
  TEXT_EXTENSIONS,
} from "./anonymize-scrub";

export type { ReplacementRule, ReplacementTable };
export { applyDeterministicScrub, buildReplacementTable };

const DROPPED_DIRS = new Set([".git", "histories", "read-replies"]);
const WINDOWED_DIRS = new Set(["units", "episodes", "observations"]);
const ISO_DATE_IN_NAME = /(\d{4}-\d{2}-\d{2})/u;

const HELIUM_SCRUB_PROMPT = [
  "You are a mechanical privacy scrubber for synthetic E2E test fixtures.",
  "The input has already had known directory names, handles, emails, phones, and home paths deterministically replaced.",
  "Replace any remaining real-world identifying details (addresses, account numbers, license plates, unreleased private names) with generic synthetic placeholders.",
  "Preserve structure, JSON/YAML syntax, dates, and meaning.",
  'Return strictly a JSON object: {"text": "<scrubbed text>"}.',
].join(" ");

const HeliumReply = z.object({ text: z.string() });

export type ScrubTextHook = (
  text: string,
  context: { file: string }
) => Promise<string>;

export interface AnonymizeOptions {
  days?: number;
  from?: string;
  home?: string;
  now?: string;
  outDir: string;
  scrubText?: ScrubTextHook;
  settingsPath?: string;
  sourceDir: string;
  to?: string;
}

export interface AnonymizeResult {
  copiedFiles: number;
  outDir: string;
  replacementCount: number;
  scrubbedFiles: number;
}

function existingAncestor(path: string): string {
  let current = resolve(path);
  while (!existsSync(current)) {
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return current;
}

/** Refuses if `outDir` sits inside any git repository that configures a remote. */
export function assertNotInsideRepoWithRemote(outDir: string): void {
  const probe = existingAncestor(outDir);
  const top = git(probe, ["rev-parse", "--show-toplevel"]);
  if (top.exitCode !== 0) {
    return;
  }
  const repoRoot = top.stdout.toString().trim();
  if (repoRoot.length === 0) {
    return;
  }
  const remotes = git(repoRoot, ["remote"]);
  if (remotes.exitCode === 0 && remotes.stdout.toString().trim().length > 0) {
    throw new Error(
      `refusing to write anonymized dataset inside a git repository with a remote: ${repoRoot}`
    );
  }
}

function isoDateDaysAgo(baseDate: string, daysAgo: number): string {
  const [y = 1970, m = 1, d = 1] = baseDate.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - daysAgo));
  return dt.toISOString().slice(0, 10);
}

function resolveWindow(
  options: Pick<AnonymizeOptions, "days" | "from" | "now" | "to">
): {
  from?: string;
  to?: string;
} {
  if (options.days !== undefined) {
    if (!Number.isInteger(options.days) || options.days <= 0) {
      throw new Error(`--days must be a positive integer, got ${options.days}`);
    }
    const to = options.to ?? options.now ?? clock().toISOString().slice(0, 10);
    const from = options.from ?? isoDateDaysAgo(to, options.days - 1);
    return { from, to };
  }
  return { from: options.from, to: options.to };
}

function inDateWindow(
  fileName: string,
  window: { from?: string; to?: string }
): boolean {
  if (window.from === undefined && window.to === undefined) {
    return true;
  }
  const match = ISO_DATE_IN_NAME.exec(fileName);
  if (!match) {
    return true;
  }
  const date = match[1] ?? "";
  if (window.from !== undefined && date < window.from) {
    return false;
  }
  if (window.to !== undefined && date > window.to) {
    return false;
  }
  return true;
}

function copyFilteredTree(
  sourceDir: string,
  outDir: string,
  window: { from?: string; to?: string }
): number {
  let copied = 0;

  const copyFile = (src: string, dest: string) => {
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    copied += 1;
  };

  const copyDirRecursive = (
    srcDir: string,
    destDir: string,
    windowed: boolean
  ) => {
    if (!existsSync(srcDir)) {
      return;
    }
    for (const entry of readdirSync(srcDir, { withFileTypes: true })) {
      if (DROPPED_DIRS.has(entry.name)) {
        continue;
      }
      const src = join(srcDir, entry.name);
      const dest = join(destDir, entry.name);
      if (entry.isDirectory()) {
        copyDirRecursive(src, dest, windowed || WINDOWED_DIRS.has(entry.name));
      } else if (
        entry.isFile() &&
        (!windowed || inDateWindow(entry.name, window))
      ) {
        copyFile(src, dest);
      }
    }
  };

  // Always copy truth/
  copyDirRecursive(join(sourceDir, "truth"), join(outDir, "truth"), false);

  // Copy memory/*.jsonl and memory/{units,episodes,observations} within window; drop histories/ & read-replies/.
  const memorySrc = join(sourceDir, "memory");
  if (existsSync(memorySrc)) {
    for (const entry of readdirSync(memorySrc, { withFileTypes: true })) {
      if (DROPPED_DIRS.has(entry.name)) {
        continue;
      }
      const src = join(memorySrc, entry.name);
      const dest = join(outDir, "memory", entry.name);
      if (
        entry.isFile() &&
        (entry.name.endsWith(".jsonl") || isSqliteFile(src))
      ) {
        copyFile(src, dest);
      } else if (entry.isDirectory() && WINDOWED_DIRS.has(entry.name)) {
        copyDirRecursive(src, dest, true);
      }
    }
  }

  // Also support top-level units/, episodes/, observations/ and root SQLite databases.
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    if (
      DROPPED_DIRS.has(entry.name) ||
      entry.name === "truth" ||
      entry.name === "memory" ||
      entry.name === "settings.json"
    ) {
      continue;
    }
    const src = join(sourceDir, entry.name);
    const dest = join(outDir, entry.name);
    if (entry.isDirectory() && WINDOWED_DIRS.has(entry.name)) {
      copyDirRecursive(src, dest, true);
    } else if (entry.isFile() && isSqliteFile(src)) {
      copyFile(src, dest);
    }
  }

  return copied;
}

function listFiles(dir: string): string[] {
  const out: string[] = [];
  const visit = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) {
        visit(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  };
  visit(dir);
  return out.toSorted();
}

function formatFindingsWithoutSecrets(findings: ScanFinding[]): string {
  return findings.map((f) => `  - ${f.file} (${f.kind})`).join("\n");
}

export function parseHeliumVoiceOutput(out: VoiceModelOutput): string {
  if ("unrun" in out) {
    throw new Error(`helium scrub unavailable: ${out.unrun}`);
  }
  if (out.status !== 0) {
    throw new Error(
      `helium scrub failed (exit ${out.status}): ${out.stderr.slice(0, 200)}`
    );
  }
  if (out.final !== undefined && out.final.trim() !== "") {
    return HeliumReply.parse(JSON.parse(out.final)).text;
  }
  const parsed: unknown = JSON.parse(out.stdout);
  const envelope = z
    .object({
      result: z.string().optional(),
      structured_output: HeliumReply.optional(),
      text: z.string().optional(),
    })
    .parse(parsed);
  if (envelope.structured_output !== undefined) {
    return envelope.structured_output.text;
  }
  const rawText =
    (envelope.text !== undefined && envelope.text.trim() !== ""
      ? envelope.text
      : undefined) ??
    (envelope.result !== undefined && envelope.result.trim() !== ""
      ? envelope.result
      : undefined) ??
    out.stdout;
  return HeliumReply.parse(JSON.parse(rawText)).text;
}

function createHeliumScrubber(): ScrubTextHook {
  const llm = llmFor("fast");
  const engine =
    llm.engine === "claude" || llm.engine === "codex"
      ? llm.engine
      : "openrouter";
  return async (text, { file }) => {
    // Runs tool-free via runVoiceModelCall (on OpenRouter, the memory's model under its retention rule) so --helium works on the owner's Mac
    // without tripping askOnce's eval-only inline-system guard.
    const out = await runVoiceModelCall({
      engine,
      maxTokens: 4096,
      model: llm.model,
      prompt: JSON.stringify({ file, text }),
      schema: {
        additionalProperties: false,
        properties: { text: { type: "string" } },
        required: ["text"],
        type: "object",
      },
      system: HELIUM_SCRUB_PROMPT,
      timeoutMs: 60_000,
    });
    return parseHeliumVoiceOutput(out);
  };
}

/**
 * Produces an anonymized, time-sliced dataset copy at `options.outDir`.
 * Always runs deterministic replacement first, optional `scrubText` second, and a mandatory
 * `scanDirectory()` privacy gate against the original `truth/` last (deleting `outDir` on any finding).
 */
export async function anonymizeDataset(
  options: AnonymizeOptions
): Promise<AnonymizeResult> {
  const sourceDir = resolve(options.sourceDir);
  const outDir = resolve(options.outDir);

  // 1. Hard safety gates: never write inside a git repo with a remote or overwrite a non-empty directory.
  assertNotInsideRepoWithRemote(outDir);
  if (existsSync(outDir)) {
    if (!statSync(outDir).isDirectory()) {
      throw new Error(
        `refusing to overwrite non-directory output path: ${outDir}`
      );
    }
    if (readdirSync(outDir).length > 0) {
      throw new Error(
        `refusing to write into non-empty output directory: ${outDir}`
      );
    }
  }

  const sourceTruthDir = join(sourceDir, "truth");
  if (!existsSync(sourceTruthDir)) {
    throw new Error(`source truth/ directory not found at ${sourceTruthDir}`);
  }

  const window = resolveWindow(options);
  const table = buildReplacementTable(sourceTruthDir, options.home);

  mkdirSync(outDir, { recursive: true });

  // 2. Copy time-sliced data (dropping histories/ and read-replies/).
  const copiedFiles = copyFilteredTree(sourceDir, outDir, window);

  // 3. Strip outward configs on settings.json via writeMeasuredSettings().
  const settingsSrc =
    options.settingsPath !== undefined
      ? resolve(options.settingsPath)
      : join(sourceDir, "settings.json");
  if (existsSync(settingsSrc)) {
    const outSettings = join(outDir, "settings.json");
    copyFileSync(settingsSrc, outSettings);
    writeMeasuredSettings(outSettings);
  }

  // 4. Deterministic bijective PII replacement pass (ALWAYS runs first).
  let scrubbedFiles = 0;
  const allOutFiles = listFiles(outDir);
  for (const fullPath of allOutFiles) {
    if (isSqliteFile(fullPath)) {
      if (rewriteSqliteDatabase(fullPath, table)) {
        scrubbedFiles += 1;
      }
      continue;
    }
    if (!TEXT_EXTENSIONS.has(extname(fullPath).toLowerCase())) {
      continue;
    }
    const original = readFileSync(fullPath, "utf8");
    const rewritten = applyDeterministicScrub(original, table);
    if (rewritten !== original) {
      writeFileSync(fullPath, rewritten, "utf8");
      scrubbedFiles += 1;
    }
  }

  // 5. Optional --helium mechanical pass (runs ONLY AFTER deterministic replacement).
  if (options.scrubText) {
    for (const fullPath of allOutFiles) {
      if (isSqliteFile(fullPath)) {
        continue;
      }
      if (!TEXT_EXTENSIONS.has(extname(fullPath).toLowerCase())) {
        continue;
      }
      const rel = relative(outDir, fullPath).replaceAll("\\", "/");
      const current = readFileSync(fullPath, "utf8");
      if (current.trim().length === 0) {
        continue;
      }
      const refined = await options.scrubText(current, { file: rel });
      if (refined !== current) {
        writeFileSync(fullPath, refined, "utf8");
      }
    }
  }

  // 6. Final mandatory privacy gate against the ORIGINAL truth/.
  const scan = await scanDirectory(outDir, {
    home: options.home,
    truthDir: sourceTruthDir,
  });
  if (!scan.clean) {
    rmSync(outDir, { force: true, recursive: true });
    throw new Error(
      `anonymize-dataset privacy gate failed; output removed. Findings:\n${formatFindingsWithoutSecrets(scan.findings)}`
    );
  }

  return {
    copiedFiles,
    outDir,
    replacementCount: table.bijection.size,
    scrubbedFiles,
  };
}

const USAGE = `Usage: bun scripts/e2e/anonymize-dataset.ts --out <dir> [options]

Options:
  --source <dir>     Source Life data directory (default: OWNER_DATA_DIR)
  --out <dir>        Output directory (refused inside any git repo with a remote)
  --days <N>         Keep only the last N days of units/, episodes/, observations/
  --from <YYYY-MM-DD>  Window start date (inclusive)
  --to <YYYY-MM-DD>    Window end date (inclusive)
  --settings <file>  Path to settings.json to copy and strip outward configs
  --helium           Run optional mechanical scrub pass on the memory's AI provider after deterministic pass
  -h, --help         Show this help`;

if (import.meta.main) {
  const { values } = parseScriptArgs({
    options: {
      days: { type: "string" },
      from: { type: "string" },
      helium: { type: "boolean" },
      out: { type: "string" },
      settings: { type: "string" },
      source: { type: "string" },
      to: { type: "string" },
    },
    usage: USAGE,
  });

  if (values.out === undefined || values.out.length === 0) {
    process.stderr.write(`Missing required flag: --out <dir>\n${USAGE}\n`);
    process.exit(2);
  }

  const days =
    values.days === undefined ? undefined : Number.parseInt(values.days, 10);

  const result = await anonymizeDataset({
    days,
    from: values.from,
    outDir: values.out,
    scrubText: values.helium === true ? createHeliumScrubber() : undefined,
    settingsPath: values.settings,
    sourceDir: values.source ?? OWNER_DATA_DIR,
    to: values.to,
  });

  process.stdout.write(
    `anonymize-dataset: clean (${result.copiedFiles} files, ${result.replacementCount} mapped terms, ${result.scrubbedFiles} rewritten)\n`
  );
}
