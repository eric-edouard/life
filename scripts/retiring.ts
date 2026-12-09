import { readFileSync } from "node:fs";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";

export interface RetiringEntry {
  issue: number;
  max: number;
  rg: string;
}

export interface RgResult {
  error?: string;
  matches: string[];
}

const DOUBLE_QUOTE_ESCAPES = new Set(['"', "\\", "$", "`"]);

export function readRetiringList(
  path = join(LIFE_CODE_DIR, "scripts/retiring.json")
): RetiringEntry[] {
  return JSON.parse(readFileSync(path, "utf8")) as RetiringEntry[];
}

function readDoubleQuoted(
  input: string,
  start: number
): { end: number; error?: string; text: string } {
  let text = "";
  for (let i = start; i < input.length; i += 1) {
    const ch = input[i] ?? "";
    if (ch === '"') {
      return { end: i + 1, text };
    }
    if (ch === "\\" && DOUBLE_QUOTE_ESCAPES.has(input[i + 1] ?? "")) {
      i += 1;
      text += input[i] ?? "";
    } else {
      text += ch;
    }
  }
  return { end: input.length, error: 'unterminated " quote', text };
}

function readSingleQuoted(input: string, start: number) {
  const end = input.indexOf("'", start);
  if (end === -1) {
    return { end: input.length, error: "unterminated ' quote", text: "" };
  }
  return { end: end + 1, text: input.slice(start, end) };
}

function readToken(
  input: string,
  start: number
): { end: number; error?: string; text: string } {
  let text = "";
  let i = start;
  while (i < input.length && input[i] !== " " && input[i] !== "\t") {
    const ch = input[i] ?? "";
    if (ch === "'" || ch === '"') {
      const quoted =
        ch === "'"
          ? readSingleQuoted(input, i + 1)
          : readDoubleQuoted(input, i + 1);
      if (quoted.error) {
        return quoted;
      }
      text += quoted.text;
      i = quoted.end;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= input.length) {
        return { end: input.length, error: "dangling backslash", text: "" };
      }
      i += 1;
    }
    text += input[i] ?? "";
    i += 1;
  }
  return { end: i, text };
}

export function parseRgLine(line: string): { args: string[]; error?: string } {
  const input = line.trim();
  const tokens: string[] = [];
  let i = 0;
  while (i < input.length) {
    if (input[i] === " " || input[i] === "\t") {
      i += 1;
      continue;
    }
    const token = readToken(input, i);
    if (token.error) {
      return { args: [], error: token.error };
    }
    tokens.push(token.text);
    i = token.end;
  }
  if (tokens[0] !== "rg") {
    return {
      args: [],
      error: `expected rg command, got "${tokens[0] ?? ""}"`,
    };
  }
  return { args: tokens.slice(1) };
}

export function runRgLine(line: string, cwd = LIFE_CODE_DIR): RgResult {
  const parsed = parseRgLine(line);
  if (parsed.error) {
    return { error: parsed.error, matches: [] };
  }
  const proc = Bun.spawnSync(
    ["rg", "-g", "!scripts/retiring.json", ...parsed.args],
    { cwd, stderr: "pipe", stdout: "pipe" }
  );
  if (proc.exitCode === 1) {
    return { matches: [] };
  }
  if (proc.exitCode !== 0) {
    return {
      error:
        proc.stderr.toString().trim() || `rg failed (exit ${proc.exitCode})`,
      matches: [],
    };
  }
  const matches = proc.stdout
    .toString()
    .split("\n")
    .filter((l) => l.length > 0);
  return { matches };
}

export function checkRetiring(
  entries: RetiringEntry[],
  run: (line: string) => RgResult = (line) => runRgLine(line, LIFE_CODE_DIR)
): string[] {
  const errors: string[] = [];
  for (const entry of entries) {
    const result = run(entry.rg);
    if (result.error) {
      errors.push(`#${entry.issue} (${entry.rg}): rg errored: ${result.error}`);
      continue;
    }
    const count = result.matches.length;
    if (count > entry.max) {
      errors.push(
        `#${entry.issue} (${entry.rg}): lowered? no: rose to ${count} (max ${entry.max})`
      );
    } else if (count < entry.max) {
      errors.push(
        `#${entry.issue} (${entry.rg}): lower max to ${count} in scripts/retiring.json (was ${entry.max})`
      );
    }
  }
  return errors;
}
