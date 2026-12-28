import { Database } from "bun:sqlite";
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
import { homedir } from "node:os";
import { dirname, extname, join, relative, resolve } from "node:path";

import { clock } from "@life/server/src/core/clock";
import { git } from "@life/server/src/core/git";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { llmFor } from "@life/server/src/models/llm";
import type { VoiceModelOutput } from "@life/server/src/models/voice-model-call";
import { runVoiceModelCall } from "@life/server/src/models/voice-model-call";
import { AreasFile } from "@life/server/src/records/areas";
import type { Chat } from "@life/server/src/records/chats";
import { ChatsFile } from "@life/server/src/records/chats";
import type { Organization } from "@life/server/src/records/organizations";
import { OrganizationsFile } from "@life/server/src/records/organizations";
import type { Person } from "@life/server/src/records/people-file";
import { ME, PeopleFile } from "@life/server/src/records/people-file";
import { parse as parseYaml } from "yaml";
import { z } from "zod";

import { writeMeasuredSettings } from "../evals/measured-copy";
import type { ScanFinding } from "../gates/scrub-check";
import {
  homePathPatternOf,
  maskCredentials,
  scanDirectory,
} from "../gates/scrub-check";
import { parseScriptArgs } from "../shared/script-cli";

const DROPPED_DIRS = new Set([".git", "histories", "read-replies"]);
const WINDOWED_DIRS = new Set(["units", "episodes", "observations"]);
const TEXT_EXTENSIONS = new Set([
  ".json",
  ".jsonl",
  ".md",
  ".txt",
  ".yaml",
  ".yml",
]);
const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "utf8");
const ISO_DATE_IN_NAME = /(\d{4}-\d{2}-\d{2})/u;
const PHONE = /^\+?\d+$/u;
const NOT_A_NAME = /[(\d]/u;

const SYNTHETIC_PEOPLE: readonly [string, string][] = [
  ["Kestrel", "Bramwell"],
  ["Vesper", "Halvorsen"],
  ["Solis", "Darrow"],
  ["Alder", "Fenwick"],
  ["Corvus", "Elswick"],
  ["Linden", "Harrow"],
  ["Sorrel", "Whitlock"],
  ["Tamsin", "Pell"],
  ["Orin", "Quill"],
  ["Bryn", "Caldwell"],
  ["Maren", "Sutton"],
  ["Torin", "Lockwood"],
];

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

export interface ReplacementRule {
  pattern: RegExp;
  replacement: string;
  source: string;
}

export interface ReplacementTable {
  bijection: Map<string, string>;
  rules: ReplacementRule[];
}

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

function isSqliteFile(path: string): boolean {
  try {
    const bytes = readFileSync(path);
    return (
      bytes.byteLength >= SQLITE_HEADER.byteLength &&
      bytes.subarray(0, SQLITE_HEADER.byteLength).equals(SQLITE_HEADER)
    );
  } catch {
    return false;
  }
}

function readTruthInputs(truthDir: string): {
  chats: Chat[];
  organizations: Organization[];
  people: Person[];
} {
  const peoplePath = join(truthDir, "people.yaml");
  const people = existsSync(peoplePath)
    ? PeopleFile.parse(parseYaml(readFileSync(peoplePath, "utf8"))).people
    : [];
  const orgsPath = join(truthDir, "organizations.yaml");
  const organizations = existsSync(orgsPath)
    ? OrganizationsFile.parse(parseYaml(readFileSync(orgsPath, "utf8")))
        .organizations
    : [];
  const chatsPath = join(truthDir, "chats.yaml");
  const chats = existsSync(chatsPath)
    ? ChatsFile.parse(parseYaml(readFileSync(chatsPath, "utf8"))).chats
    : [];
  // Validate areas.yaml when present so malformed truth fails early.
  const areasPath = join(truthDir, "areas.yaml");
  if (existsSync(areasPath)) {
    AreasFile.parse(parseYaml(readFileSync(areasPath, "utf8")));
  }
  return { chats, organizations, people };
}

function syntheticNameFor(index: number): [string, string] {
  const pair = SYNTHETIC_PEOPLE[index];
  if (pair) {
    return pair;
  }
  return [`Person${index + 1}`, `Synthetic${index + 1}`];
}

function syntheticUuid(n: number): string {
  const hex = n.toString(16).padStart(12, "0");
  return `00000000-0000-4000-8000-${hex}`;
}

function syntheticChatId(original: string, index: number): string {
  if (original.startsWith("!")) {
    return `!synthetic_chat_${index}:example.test`;
  }
  const at = original.indexOf("@");
  const suffix = at !== -1 ? original.slice(at) : "@g.us";
  return `1555999${String(index).padStart(4, "0")}${suffix}`;
}

/**
 * Builds a deterministic bijective replacement table from `truth/` (`people.yaml`, `organizations.yaml`,
 * `chats.yaml`, `areas.yaml`, `me.md`) plus the owner's home path.
 */
export function buildReplacementTable(
  truthDir: string,
  home = homedir()
): ReplacementTable {
  const { people, organizations, chats } = readTruthInputs(truthDir);
  const bijection = new Map<string, string>();
  const usedTargets = new Set<string>();
  const rules: ReplacementRule[] = [];

  const register = (
    source: string,
    target: string,
    opts: { caseInsensitive?: boolean; isPhone?: boolean } = {}
  ) => {
    const trimmed = source.trim();
    if (trimmed.length <= 2) {
      return;
    }
    const existing = bijection.get(trimmed);
    if (existing !== undefined) {
      return;
    }
    let uniqueTarget = target;
    let suffix = 2;
    while (usedTargets.has(uniqueTarget)) {
      uniqueTarget = `${target}_${suffix}`;
      suffix += 1;
    }
    bijection.set(trimmed, uniqueTarget);
    usedTargets.add(uniqueTarget);

    const flags = opts.caseInsensitive === true ? "giu" : "gu";
    const body =
      opts.isPhone === true || PHONE.test(trimmed)
        ? `\\+?${trimmed.replace("+", "").split("").join("[ .-]?")}`
        : RegExp.escape(trimmed);
    rules.push({
      pattern: new RegExp(`(?<![\\p{L}\\d])${body}(?![\\p{L}\\d])`, flags),
      replacement: uniqueTarget,
      source: trimmed,
    });
  };

  let phoneSeq = 1;
  let uuidSeq = 1;
  const nextPhone = () => {
    const p = `+1555000${String(phoneSeq).padStart(4, "0")}`;
    phoneSeq += 1;
    return p;
  };
  const nextUuid = () => {
    const u = syntheticUuid(uuidSeq);
    uuidSeq += 1;
    return u;
  };

  const sortedPeople = [...people].toSorted((a, b) => {
    if (a.id === ME) return -1;
    if (b.id === ME) return 1;
    return a.id.localeCompare(b.id);
  });

  for (const [idx, person] of sortedPeople.entries()) {
    const [first, last] =
      person.id === ME ? ["Synth", "Owner"] : syntheticNameFor(idx - 1);
    const fullName = `${first} ${last}`;
    register(person.name, fullName);
    if (person.called !== undefined) {
      register(person.called, first);
    }
    if (person.name.includes(" ") && !NOT_A_NAME.test(person.name)) {
      const surname = person.name.split(" ").at(-1) ?? "";
      if (surname.length > 2) {
        register(surname, last);
      }
    }
    for (const [aIdx, alias] of person.aliases.entries()) {
      register(alias, `${first}Alias${aIdx + 1}`);
    }
    for (const [eIdx, email] of person.handles.email.entries()) {
      register(email, `person${idx + 1}_${eIdx + 1}@example.test`, {
        caseInsensitive: true,
      });
    }
    for (const phone of person.handles.phone) {
      register(phone, nextPhone(), { isPhone: true });
    }
    for (const wa of person.handles.whatsapp) {
      register(wa, nextPhone(), { isPhone: true });
    }
    if (person.handles.github !== undefined) {
      register(person.handles.github, `synth-user-${idx + 1}`, {
        caseInsensitive: true,
      });
    }
    if (person.handles.telegram !== undefined) {
      register(person.handles.telegram, `synth_tg_${idx + 1}`);
    }
    if (person.handles.voice !== undefined) {
      register(person.handles.voice, nextUuid());
    }
  }

  const sortedOrgs = [...organizations].toSorted((a, b) =>
    a.id.localeCompare(b.id)
  );
  for (const [idx, org] of sortedOrgs.entries()) {
    const orgName = `Northstar Org ${idx + 1}`;
    register(org.name, orgName);
    for (const [aIdx, alias] of org.aliases.entries()) {
      register(alias, `NorthstarAlias${idx + 1}_${aIdx + 1}`);
    }
    for (const [dIdx, domain] of org.domains.entries()) {
      register(domain, `org${idx + 1}-${dIdx + 1}.example.test`, {
        caseInsensitive: true,
      });
    }
    for (const [eIdx, email] of org.handles.email.entries()) {
      register(email, `org${idx + 1}_${eIdx + 1}@example.test`, {
        caseInsensitive: true,
      });
    }
    for (const phone of org.handles.phone) {
      register(phone, nextPhone(), { isPhone: true });
    }
    for (const wa of org.handles.whatsapp) {
      register(wa, nextPhone(), { isPhone: true });
    }
    if (org.handles.github !== undefined) {
      register(org.handles.github, `synth-org-${idx + 1}`, {
        caseInsensitive: true,
      });
    }
    if (org.handles.telegram !== undefined) {
      register(org.handles.telegram, `synth_org_tg_${idx + 1}`);
    }
  }

  const sortedChats = [...chats].toSorted((a, b) => a.id.localeCompare(b.id));
  for (const [idx, chat] of sortedChats.entries()) {
    register(chat.id, syntheticChatId(chat.id, idx + 1));
    if (chat.whatsapp !== undefined) {
      register(chat.whatsapp, syntheticChatId(chat.whatsapp, idx + 1001));
    }
    if (chat.name.trim().length > 2) {
      register(chat.name, `Synthetic Chat ${idx + 1}`);
    }
  }

  // Longer terms replace first so full names/emails replace before surnames/fragments.
  rules.sort((a, b) => b.source.length - a.source.length);

  const homePattern = homePathPatternOf(home);
  if (homePattern !== undefined) {
    rules.push({
      pattern: new RegExp(homePattern, "gu"),
      replacement: "/Users/synthetic",
      source: home,
    });
  }

  return { bijection, rules };
}

/** Applies deterministic PII replacement and credential masking to `text`. */
export function applyDeterministicScrub(
  text: string,
  table: ReplacementTable
): string {
  let out = maskCredentials(text);
  for (const rule of table.rules) {
    out = out.replace(rule.pattern, rule.replacement);
  }
  return out;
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

const FTS5_SHADOW_SUFFIXES = [
  "_data",
  "_idx",
  "_docsize",
  "_config",
  "_content",
] as const;

function rewriteSqliteDatabase(path: string, table: ReplacementTable): boolean {
  const db = new Database(path);
  let modified = false;
  try {
    const tables = db
      .query<{ name: string; sql: string | null }, []>(
        "SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'"
      )
      .all();
    const externalFtsTables = new Set<string>();
    const ftsShadowTables = new Set<string>();
    for (const { name, sql } of tables) {
      if (sql !== null && /\bUSING\s+fts5\b/iu.test(sql)) {
        if (/\bcontent\s*=/iu.test(sql)) {
          externalFtsTables.add(name);
        }
        for (const suffix of FTS5_SHADOW_SUFFIXES) {
          ftsShadowTables.add(`${name}${suffix}`);
        }
      }
    }
    for (const { name, sql } of tables) {
      if (
        externalFtsTables.has(name) ||
        ftsShadowTables.has(name) ||
        (sql !== null && /\bWITHOUT\s+ROWID\b/iu.test(sql))
      ) {
        continue;
      }
      const quotedTable = `"${name.replaceAll('"', '""')}"`;
      const columns = db
        .query<{ name: string }, []>(`PRAGMA table_info(${quotedTable})`)
        .all()
        .map((c) => c.name);
      if (columns.length === 0) {
        continue;
      }
      const rows = db
        .query<Record<string, unknown>, []>(
          `SELECT rowid AS __life_rowid, * FROM ${quotedTable}`
        )
        .all();
      for (const row of rows) {
        const rowid = row.__life_rowid;
        const updates: [string, string][] = [];
        for (const col of columns) {
          const val = row[col];
          if (typeof val === "string" && val.length > 0) {
            const scrubbed = applyDeterministicScrub(val, table);
            if (scrubbed !== val) {
              updates.push([col, scrubbed]);
            }
          }
        }
        if (
          updates.length > 0 &&
          (typeof rowid === "number" || typeof rowid === "string")
        ) {
          const setClause = updates
            .map(([col]) => `"${col.replaceAll('"', '""')}" = ?`)
            .join(", ");
          const params: (number | string)[] = [
            ...updates.map(([, val]) => val),
            rowid,
          ];
          db.run(
            `UPDATE ${quotedTable} SET ${setClause} WHERE rowid = ?`,
            params
          );
          modified = true;
        }
      }
    }
    for (const fts of externalFtsTables) {
      const quoted = `"${fts.replaceAll('"', '""')}"`;
      db.run(`INSERT INTO ${quoted}(${quoted}) VALUES('rebuild')`);
    }
  } finally {
    db.close();
  }
  return modified;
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
