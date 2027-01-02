// A replayed copy brought to today's shape (docs/operations.md, "The replay"): a nightly commit older than a migration
// holds lines today's code refuses, and `host/migrate.ts` deletes each step once it ran on his install. So the replay
// keeps the past steps its window needs, as pure line functions, and runs them with today's on the copy, never his
// data (`.claude/rules/memory.md`: a checkout migrates only a copy). Run by `replay.ts`, in the copy's
// environment, under the copy's own lock.

import { existsSync, readdirSync, renameSync, statSync } from "node:fs";
import { join } from "node:path";

import { isReplayedCopy } from "@life/server/src/core/clock";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { isObject as isRow } from "@life/server/src/core/settings";
import { convertedPluginIconLineOf } from "@life/server/src/host/updates/convert-retired-plugin-icons";

import { linesOf } from "../../apps/server/src/core/file-lines";
import { writeWhole } from "../../apps/server/src/core/files";

/** The voice source's stored name before `voice-source-2026-12` (28 Nov 2026) and after. */
const OLD_VOICE = "lifelog";
const VOICE = "voice";

type Row = Record<string, unknown>;
const renamed = (v: unknown) => (v === OLD_VOICE ? VOICE : v);
const rekeyed = (v: unknown) =>
  typeof v === "string" && v.startsWith(`${OLD_VOICE}|`)
    ? `${VOICE}${v.slice(OLD_VOICE.length)}`
    : v;
const each = (f: (v: unknown) => unknown) => (v: unknown) =>
  Array.isArray(v) ? v.map(f) : v;
const withField = (row: Row, key: string, f: (v: unknown) => unknown) =>
  key in row ? { ...row, [key]: f(row[key]) } : row;

/**
 * `voice-source-2026-12`'s typed fields, by memory file or folder (as the step had them, commit 16e2426b1): the source's
 * name, or a message key's `<source>|` prefix; never text.
 */
// ponytail: one past step kept; each later deleted migration a replay window spans adds its own here.
const VOICE_RULES: Record<string, (r: Row) => Row> = {
  "appointment-events.jsonl": (r) => withField(r, "messages", each(rekeyed)),
  "corrections.jsonl": (r) => withField(r, "inConversation", rekeyed),
  "fact-checks.jsonl": (r) => withField(r, "source", renamed),
  observations: (r) =>
    withField(r, "source", (v) =>
      isRow(v) ? withField(v, "channel", renamed) : v
    ),
  "publications.jsonl": (r) => withField(r, "sources", each(renamed)),
  "read-replies": (r) => withField(r, "messages", each(rekeyed)),
  units: (r) => withField(r, "source", renamed),
};

/** One line of memory file or folder `name` with the voice source by its new name; any other line byte for byte. Pure. */
export function voiceLineOf(name: string, line: string) {
  const rule = VOICE_RULES[name];
  if (!(rule && line.includes(OLD_VOICE))) {
    return line;
  }
  const parsed: unknown = JSON.parse(line);
  return isRow(parsed) ? JSON.stringify(rule(parsed)) : line;
}

/** `file` with each line through `lineOf`, rewritten whole only where one changed. */
function rewriteLines(file: string, lineOf: (line: string) => string) {
  const lines = existsSync(file) ? linesOf(file) : [];
  const next = lines.map(lineOf);
  if (next.some((l, i) => l !== lines[i])) {
    writeWhole(file, `${next.join("\n")}\n`);
  }
}

/** The copy's memory files `voice-source-2026-12` covers, rewritten whole where a line changed. */
function renameVoiceSource(memory: string) {
  for (const name of Object.keys(VOICE_RULES)) {
    const path = join(memory, name);
    if (!existsSync(path)) {
      continue;
    }
    const files = statSync(path).isDirectory()
      ? readdirSync(path).map((f) => join(path, f))
      : [path];
    for (const file of files) {
      rewriteLines(file, (l) => voiceLineOf(name, l));
    }
  }
}

/** The copy at `dir` (its owner data folder) in today's shape: the past steps it needs, then today's. */
export function upgradeCopy(dir: string) {
  if (!isReplayedCopy()) {
    throw new Error("only a replayed copy is upgraded here");
  }
  renameVoiceSource(join(dir, "memory"));
  // `convertRetiredPluginIcons` itself refuses Life's own folder, where the copies are.
  rewriteLines(
    join(dir, "memory", "requests-for-owner.jsonl"),
    convertedPluginIconLineOf
  );
  const oldIcons = join(dir, "memory", "matter-icons.jsonl");
  const newIcons = join(dir, "memory", "icon-picks.jsonl");
  if (existsSync(oldIcons) && !existsSync(newIcons)) {
    renameSync(oldIcons, newIcons);
  }
  const log = join(dir, "memory", "matter-log.jsonl");
  if (!existsSync(log)) {
    writeWhole(log, "");
  }
}

if (import.meta.main) {
  upgradeCopy(OWNER_DATA_DIR);
}
