import "../only-in-tests";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface SwiftStructFields {
  all: string[];
  alwaysEncoded: string[];
}

export interface ExtractedLifeApiCall {
  argKeys: string[];
  source: string;
  tool: string;
  uncovered: string[];
}

/** Recursively reads all `.swift` files under `dirs`. */
export function readSwiftSources(dirs: readonly string[]): Map<string, string> {
  const out = new Map<string, string>();
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full);
      } else if (entry.endsWith(".swift")) {
        out.set(full, readFileSync(full, "utf8"));
      }
    }
  };
  for (const dir of dirs) {
    walk(dir);
  }
  return out;
}

/** Extracts balanced delimiter body (`{...}` or `(...)`) starting right after the opening delimiter. */
function balancedBodyAfter(
  source: string,
  openIdx: number,
  openCh: "{" | "(" | "[",
  closeCh: "}" | ")" | "]"
): string {
  let depth = 1;
  let i = openIdx;
  let inString = false;
  while (i < source.length && depth > 0) {
    const ch = source[i];
    if (ch === '"' && source[i - 1] !== "\\") {
      inString = !inString;
    } else if (!inString) {
      if (ch === openCh) {
        depth += 1;
      } else if (ch === closeCh) {
        depth -= 1;
      }
    }
    i += 1;
  }
  return source.slice(openIdx, i - 1);
}

/** Splits comma-separated arguments at nesting depth 0 (ignoring nested `()`, `[]`, `{}` and strings). */
function splitTopLevelArgs(argList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let inString = false;
  let start = 0;
  for (let i = 0; i < argList.length; i += 1) {
    const ch = argList[i];
    if (ch === '"' && argList[i - 1] !== "\\") {
      inString = !inString;
    } else if (!inString) {
      if (ch === "(" || ch === "[" || ch === "{") {
        depth += 1;
      } else if (ch === ")" || ch === "]" || ch === "}") {
        depth -= 1;
      } else if (ch === "," && depth === 0) {
        parts.push(argList.slice(start, i).trim());
        start = i + 1;
      }
    }
  }
  const tail = argList.slice(start).trim();
  if (tail !== "") {
    parts.push(tail);
  }
  return parts;
}

const braceBodyAfter = (source: string, openIdx: number) =>
  balancedBodyAfter(source, openIdx, "{", "}");

const parseCodingKeysBody = (ckBody: string): SwiftStructFields => {
  const keys: string[] = [];
  for (const line of ckBody.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("case ")) {
      continue;
    }
    for (const part of trimmed.slice(5).split(",")) {
      const rawVal = /[=]\s*"(?<wire>[^"]+)"/u.exec(part)?.groups?.wire;
      const ident = /^\s*(?<id>[A-Za-z_]\w*)/u.exec(part)?.groups?.id;
      const wire = rawVal ?? ident;
      if (wire !== undefined) {
        keys.push(wire);
      }
    }
  }
  return { all: keys, alwaysEncoded: keys };
};

const braceDeltaOf = (line: string): number => {
  let delta = 0;
  for (const ch of line) {
    if (ch === "{") {
      delta += 1;
    } else if (ch === "}") {
      delta -= 1;
    }
  }
  return delta;
};

const parseStoredPropertyLine = (
  trimmed: string
): { isOptional: boolean; name: string } | undefined => {
  if (trimmed.startsWith("//") || /\bstatic\b/u.test(trimmed)) {
    return undefined;
  }
  const field =
    /^(?:(?:public|internal|private|fileprivate)\s+)?(?:let|var)\s+(?<prop>[A-Za-z_]\w*)\b(?<rest>.*)$/u.exec(
      trimmed
    );
  const name = field?.groups?.prop;
  if (name === undefined) {
    return undefined;
  }
  const rest = field?.groups?.rest ?? "";
  // Skip computed properties (`var foo: Bar { ... }` where `{` precedes any `=`), keep stored defaults (`= [:]`).
  const braceIdx = rest.indexOf("{");
  const eqIdx = rest.indexOf("=");
  if (braceIdx !== -1 && (eqIdx === -1 || braceIdx < eqIdx)) {
    return undefined;
  }
  return { isOptional: /:\s*[^=]*\?\s*(?:=\s*nil)?\s*$/u.test(rest), name };
};

const parseStoredStructFields = (body: string): SwiftStructFields => {
  const all: string[] = [];
  const alwaysEncoded: string[] = [];
  let nested = 0;
  for (const line of body.split("\n")) {
    if (nested === 0) {
      const prop = parseStoredPropertyLine(line.trim());
      if (prop !== undefined) {
        all.push(prop.name);
        if (!prop.isOptional) {
          alwaysEncoded.push(prop.name);
        }
      }
    }
    nested += braceDeltaOf(line);
  }
  return { all, alwaysEncoded };
};

const parseStructBody = (body: string): SwiftStructFields => {
  const codingKeyRe =
    /\benum\s+(?:CodingKeys|Key)\s*:\s*[^{]*CodingKey[^{]*\{/u;
  const ckMatch = codingKeyRe.exec(body);
  if (ckMatch !== null) {
    return parseCodingKeysBody(
      braceBodyAfter(body, ckMatch.index + ckMatch[0].length)
    );
  }
  return parseStoredStructFields(body);
};

/**
 * Parses every `struct <Name>: ... Encodable|Codable` across Swift sources into its encoded JSON keys.
 */
function parseSwiftEncodableStructs(
  swiftSources: ReadonlyMap<string, string>
): Map<string, SwiftStructFields> {
  const map = new Map<string, SwiftStructFields>();
  const declRe =
    /\bstruct\s+(?<name>[A-Za-z_]\w*)\s*:\s*[^{]*\b(?:Encodable|Codable)\b[^{]*\{/gu;
  for (const swift of swiftSources.values()) {
    for (const match of swift.matchAll(declRe)) {
      const name = match.groups?.name;
      if (name !== undefined) {
        const body = braceBodyAfter(swift, match.index + match[0].length);
        map.set(name, parseStructBody(body));
      }
    }
  }
  const aliasRe =
    /\btypealias\s+(?<alias>[A-Za-z_]\w*)\s*=\s*(?<target>[A-Za-z_]\w*)\b/gu;
  for (const swift of swiftSources.values()) {
    for (const match of swift.matchAll(aliasRe)) {
      const alias = match.groups?.alias;
      const target = match.groups?.target;
      if (alias !== undefined && target !== undefined && !map.has(alias)) {
        const fields = map.get(target);
        if (fields !== undefined) {
          map.set(alias, fields);
        }
      }
    }
  }
  return map;
}

interface ReadPagesHelper {
  alwaysKeys: string[];
  nilDefaultParams: Set<string>;
  paramToWireKey: Map<string, string>;
}

/**
 * Parses `func readPages(...)` and its `ReadPageRequest(...)` call directly from `ReadPages.swift`
 * so changes to default parameter values (e.g. `history: Bool? = false`) or new fields are never missed.
 */
function parseReadPagesHelper(readPagesSwift: string): ReadPagesHelper {
  const sigMatch = /\bfunc\s+readPages\(/u.exec(readPagesSwift);
  if (sigMatch === null) {
    throw new Error("ReadPages.swift: missing func readPages(...)");
  }
  const sigBody = balancedBodyAfter(
    readPagesSwift,
    sigMatch.index + sigMatch[0].length,
    "(",
    ")"
  );
  const nilDefaultParams = new Set<string>();
  const nonNilDefaultParams = new Set<string>();
  for (const param of splitTopLevelArgs(sigBody)) {
    const m =
      /^(?:_\s+)?(?<name>[A-Za-z_]\w*)\s*:\s*[^=]+(?:[=]\s*(?<def>.+))?$/u.exec(
        param
      );
    const name = m?.groups?.name;
    if (name === undefined) {
      continue;
    }
    const def = m?.groups?.def?.trim();
    if (def === "nil") {
      nilDefaultParams.add(name);
    } else if (def !== undefined) {
      nonNilDefaultParams.add(name);
    }
  }

  const reqMatch = /ReadPageRequest\(/u.exec(readPagesSwift);
  if (reqMatch === null) {
    throw new Error("ReadPages.swift: missing ReadPageRequest(...) call");
  }
  const reqBody = balancedBodyAfter(
    readPagesSwift,
    reqMatch.index + reqMatch[0].length,
    "(",
    ")"
  );
  const alwaysKeys: string[] = [];
  const paramToWireKey = new Map<string, string>();
  for (const arg of splitTopLevelArgs(reqBody)) {
    const kv = /^(?<key>[A-Za-z_]\w*)\s*:\s*(?<val>.+)$/u.exec(arg);
    const key = kv?.groups?.key;
    const val = kv?.groups?.val?.trim();
    if (key === undefined || val === undefined) {
      continue;
    }
    if (nilDefaultParams.has(val)) {
      paramToWireKey.set(val, key);
    } else if (nonNilDefaultParams.has(val) || val !== "nil") {
      alwaysKeys.push(key);
      if (/^[A-Za-z_]\w*$/u.test(val)) {
        paramToWireKey.set(val, key);
      }
    }
  }
  return { alwaysKeys, nilDefaultParams, paramToWireKey };
}

const dictKeysIn = (dict: string): string[] =>
  [...dict.matchAll(/(?:^|,)\s*"(?<k>[A-Za-z_]\w*)"\s*:/gu)]
    .map((m) => m.groups?.k ?? "")
    .filter((k) => k !== "");

const extractReadPagesCalls = (
  lifeApi: string,
  helper: ReadPagesHelper
): ExtractedLifeApiCall[] => {
  const out: ExtractedLifeApiCall[] = [];
  for (const match of lifeApi.matchAll(/readPages\(/gu)) {
    const callBody = balancedBodyAfter(
      lifeApi,
      match.index + match[0].length,
      "(",
      ")"
    );
    const args = splitTopLevelArgs(callBody);
    const tool = /^"(?<tool>[a-z_]+)"$/u.exec(args[0] ?? "")?.groups?.tool;
    if (tool === undefined) {
      continue;
    }
    const argKeys = new Set(helper.alwaysKeys);
    for (const arg of args.slice(1)) {
      const label = /^(?<lbl>[A-Za-z_]\w*)\s*:/u.exec(arg)?.groups?.lbl;
      const wireKey =
        label === undefined ? undefined : helper.paramToWireKey.get(label);
      if (wireKey !== undefined) {
        argKeys.add(wireKey);
      }
    }
    out.push({
      argKeys: [...argKeys],
      source: "readPages",
      tool,
      uncovered: [],
    });
  }
  return out;
};

const resolveStructCtorCall = (
  tool: string,
  expr: string,
  structs: ReadonlyMap<string, SwiftStructFields>
): ExtractedLifeApiCall | undefined => {
  const ctorMatch = /^(?<type>[A-Z][A-Za-z_]\w*)(?<sep>\(|\.)/u.exec(expr);
  const typeName = ctorMatch?.groups?.type;
  if (typeName === undefined || ctorMatch === null) {
    return undefined;
  }
  const info = structs.get(typeName);
  if (info === undefined) {
    return {
      argKeys: [],
      source: `struct:${typeName}`,
      tool,
      uncovered: [`unknown struct ${typeName}`],
    };
  }
  if (ctorMatch.groups?.sep === "(") {
    const ctorBody = balancedBodyAfter(expr, ctorMatch[0].length, "(", ")");
    const passedLabels = splitTopLevelArgs(ctorBody)
      .map((arg) => /^(?<lbl>[A-Za-z_]\w*)\s*:/u.exec(arg)?.groups?.lbl)
      .filter((lbl): lbl is string => lbl !== undefined);
    return {
      argKeys: [...new Set([...info.alwaysEncoded, ...passedLabels])],
      source: `struct:${typeName}`,
      tool,
      uncovered: [],
    };
  }
  return {
    argKeys: info.all,
    source: `struct:${typeName}`,
    tool,
    uncovered: [],
  };
};

const resolveMutatedDictCall = (
  tool: string,
  varName: string,
  funcContext: string
): ExtractedLifeApiCall | undefined => {
  const decl = new RegExp(
    `\\bvar\\s+${varName}(?:\\s*:\\s*\\[[^\\]]+\\])?\\s*=\\s*(?<init>\\S[^\\n]*)`,
    "u"
  ).exec(funcContext);
  if (decl === null) {
    return undefined;
  }
  const init = (decl.groups?.init ?? "").trim();
  let initialKeys: string[];
  if (init === "[:]" || /^\[String:\s*[^\]]+\]\(\)$/u.test(init)) {
    initialKeys = [];
  } else if (init.startsWith("[")) {
    const body = balancedBodyAfter(
      funcContext,
      decl.index + decl[0].indexOf(init) + 1,
      "[",
      "]"
    );
    initialKeys = dictKeysIn(body);
    if (initialKeys.length === 0) {
      return undefined;
    }
  } else {
    return undefined;
  }
  const assignedDictKeys = [
    ...funcContext.matchAll(
      new RegExp(`\\b${varName}\\["(?<k>[A-Za-z_]\\w*)"\\]\\s*=(?!=)`, "gu")
    ),
  ]
    .map((m) => m.groups?.k ?? "")
    .filter((k) => k !== "");
  const argKeys = [...new Set([...initialKeys, ...assignedDictKeys])];
  return argKeys.length > 0
    ? { argKeys, source: `mutated-dict:${varName}`, tool, uncovered: [] }
    : undefined;
};

const resolveVarCall = (
  tool: string,
  varName: string,
  funcContext: string,
  structs: ReadonlyMap<string, SwiftStructFields>
): ExtractedLifeApiCall | undefined => {
  const localCtor = new RegExp(
    `(?:let|var)\\s+${varName}\\s*=\\s*(?<type>[A-Z][A-Za-z_]\\w*)\\(`,
    "u"
  ).exec(funcContext)?.groups?.type;
  if (localCtor !== undefined) {
    const info = structs.get(localCtor);
    return {
      argKeys: info?.all ?? [],
      source: `local-struct:${localCtor}`,
      tool,
      uncovered: info === undefined ? [`unknown struct ${localCtor}`] : [],
    };
  }
  const paramType = new RegExp(
    `\\b${varName}\\s*:\\s*(?<type>[A-Z][A-Za-z_]\\w*)`,
    "u"
  ).exec(funcContext)?.groups?.type;
  if (paramType !== undefined) {
    const info = structs.get(paramType);
    return {
      argKeys: info?.all ?? [],
      source: `param-struct:${paramType}`,
      tool,
      uncovered: info === undefined ? [`unknown struct ${paramType}`] : [],
    };
  }
  const switchDictKeys = [
    ...funcContext.matchAll(/case\s+[^:]+:\s*\[(?<dict>[^\]]+)\]/gu),
  ].flatMap((m) => dictKeysIn(m.groups?.dict ?? ""));
  if (switchDictKeys.length > 0) {
    return {
      argKeys: [...new Set(switchDictKeys)],
      source: `switch-dict:${varName}`,
      tool,
      uncovered: [],
    };
  }
  return resolveMutatedDictCall(tool, varName, funcContext);
};

const resolveClientCallExpr = (
  tool: string,
  expr: string,
  funcContext: string,
  structs: ReadonlyMap<string, SwiftStructFields>
): ExtractedLifeApiCall => {
  if (expr === "[String: String]()" || expr === "[:]") {
    return { argKeys: [], source: "empty-dict", tool, uncovered: [] };
  }
  const structCall = resolveStructCtorCall(tool, expr, structs);
  if (structCall !== undefined) {
    return structCall;
  }
  const dict = /\[(?<dict>[^\]]+)\]/u.exec(expr)?.groups?.dict;
  if (dict !== undefined) {
    const argKeys = dictKeysIn(dict);
    return {
      argKeys,
      source: "inline-dict",
      tool,
      uncovered: argKeys.length === 0 ? [expr] : [],
    };
  }
  const varName = /^(?<var>[a-z_]\w*)$/u.exec(expr)?.groups?.var;
  if (varName !== undefined) {
    const resolved = resolveVarCall(tool, varName, funcContext, structs);
    if (resolved !== undefined) {
      return resolved;
    }
  }
  return {
    argKeys: [],
    source: "unresolved",
    tool,
    uncovered: [`unresolved client.call("${tool}", ${expr})`],
  };
};

/** Extracts `(toolName, argKeys)` for EVERY `readPages` and `client.call` site in `LifeAPI.swift`. */
export function extractLifeApiCallArgs(
  lifeApi: string,
  swiftSources: ReadonlyMap<string, string>
): ExtractedLifeApiCall[] {
  const structs = parseSwiftEncodableStructs(swiftSources);
  const readPagesEntry = [...swiftSources.entries()].find(([p]) =>
    p.endsWith("/ReadPages.swift")
  );
  if (readPagesEntry === undefined) {
    throw new Error("ReadPages.swift missing from Swift sources");
  }
  const extracted = extractReadPagesCalls(
    lifeApi,
    parseReadPagesHelper(readPagesEntry[1])
  );
  for (const match of lifeApi.matchAll(/client\.call\(/gu)) {
    const body = balancedBodyAfter(
      lifeApi,
      match.index + match[0].length,
      "(",
      ")"
    );
    const args = splitTopLevelArgs(body);
    const tool = /^"(?<tool>[a-z_]+)"$/u.exec(args[0] ?? "")?.groups?.tool;
    if (tool === undefined) {
      continue;
    }
    const expr = (args[1] ?? "").trim();
    const lastFuncIdx = lifeApi.slice(0, match.index).lastIndexOf("func ");
    const funcContext =
      lastFuncIdx !== -1 ? lifeApi.slice(lastFuncIdx, match.index + 200) : "";
    extracted.push(resolveClientCallExpr(tool, expr, funcContext, structs));
  }
  return extracted;
}

/** Validates one tool call's argument keys against a host contract and explicit allowed gaps. */
export function findUnsupportedArgs(
  tool: string,
  argKeys: readonly string[],
  allowedArgs: readonly string[],
  knownGaps: Record<string, string>
): string[] {
  const allowed = new Set(allowedArgs);
  return argKeys.filter(
    (key) => !allowed.has(key) && !Object.hasOwn(knownGaps, `${tool}.${key}`)
  );
}
