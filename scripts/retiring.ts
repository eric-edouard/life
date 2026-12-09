import { readFileSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { repoFiles } from "@life/server/src/core/proc";

export interface RetiringEntry {
  definedIn?: string;
  issue: number;
  max: number;
  module?: string;
  symbol?: string;
}

export interface RetiringFinding {
  count: number;
  entry: RetiringEntry;
  files: string[];
}

const FROM_SPEC = /\bfrom\s+"([^"]+)"/g;
const COMMENTS = /\/\*[\s\S]*?\*\/|\/\/.*$/gm;
const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
const SCAN_ROOTS = ["apps/server/src", "scripts", "apps/voice"];

export function readRetiringList(
  path = join(LIFE_CODE_DIR, "scripts/retiring.json")
): RetiringEntry[] {
  return JSON.parse(readFileSync(path, "utf8")) as RetiringEntry[];
}

function resolveImport(fromFile: string, spec: string): string | null {
  if (spec.startsWith(".")) {
    return normalize(join(dirname(fromFile), spec));
  }
  if (spec.startsWith("@life/server/")) {
    return normalize(join("apps/server", spec.slice("@life/server/".length)));
  }
  return null;
}

function moduleImporters(
  targetNoExt: string,
  texts: Map<string, string>
): string[] {
  const self = `${targetNoExt}.ts`;
  const hits: string[] = [];
  for (const [file, text] of texts) {
    if (file === self) {
      continue;
    }
    for (const [, spec = ""] of text.matchAll(FROM_SPEC)) {
      const resolved = resolveImport(file, spec);
      if (resolved === targetNoExt || resolved === self) {
        hits.push(file);
        break;
      }
    }
  }
  return hits.sort();
}

function symbolCallers(
  symbol: string,
  definedIn: string | undefined,
  texts: Map<string, string>
): string[] {
  const escaped = symbol.replace(ESCAPE_RE, "\\$&");
  const callRe = new RegExp(
    `(?<!function\\s)(?<!const\\s)\\b${escaped}\\s*\\(`
  );
  const hits: string[] = [];
  for (const [file, text] of texts) {
    if (definedIn && file === definedIn) {
      continue;
    }
    if (callRe.test(text.replace(COMMENTS, ""))) {
      hits.push(file);
    }
  }
  return hits.sort();
}

export function labelOf(entry: RetiringEntry): string {
  return entry.module ?? entry.symbol ?? "unknown";
}

export function checkRetiring(
  entries: RetiringEntry[],
  texts: Map<string, string>
): RetiringFinding[] {
  const exceeded: RetiringFinding[] = [];
  for (const entry of entries) {
    let files: string[] = [];
    if (entry.module) {
      files = moduleImporters(entry.module, texts);
    } else if (entry.symbol) {
      files = symbolCallers(entry.symbol, entry.definedIn, texts);
    }
    if (files.length > entry.max) {
      exceeded.push({ count: files.length, entry, files });
    }
  }
  return exceeded;
}

export function readNonTestTexts(root = LIFE_CODE_DIR): Map<string, string> {
  const files = repoFiles(root, SCAN_ROOTS, [".ts"]).filter(
    (f) => !(f.endsWith(".test.ts") || f.endsWith(".test.tsx"))
  );
  return new Map(files.map((f) => [f, readFileSync(join(root, f), "utf8")]));
}
