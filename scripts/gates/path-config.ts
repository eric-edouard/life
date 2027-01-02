// What the gates' own configuration names: every path, glob, path regex and zone in the JSON files and rules the gates
// read, `.fallowrc.json`, `.work-on-code.json` and the constants of gate code. Two readers: `dead-config.test.ts` (each
// must match something) and `moved-rules.ts` (a moved file keeps the rules it had).

import { z } from "zod";

import { gitOut, repoFiles } from "../../apps/server/src/core/git";
import { parseCode } from "./gate-source.test";

type MatcherKind = "glob" | "import" | "path" | "regex" | "zone";

/** One path, glob, regex, zone name or import text a gate's configuration holds, and where it is written. */
export interface ConfigMatcher {
  kind: MatcherKind;
  value: string;
  /** Its file, then the rule, key or constant that holds it. */
  where: string;
}

const Texts = z.array(z.string());
const Fallow = z.object({
  boundaries: z.object({
    rules: z.array(z.object({ allow: Texts, from: z.string() })),
    zones: z.array(z.object({ name: z.string(), patterns: Texts })),
  }),
  entry: Texts.optional(),
  ignorePatterns: Texts.optional(),
  rulePacks: Texts.optional(),
});
const RulePack = z.object({
  rules: z.array(
    z.object({
      exclude: Texts.optional(),
      files: Texts.optional(),
      id: z.string(),
      specifiers: Texts.optional(),
      zones: Texts.optional(),
    })
  ),
});
const WorkOnCode = z.record(z.string(), Texts);
const SwiftRule = z.object({
  files: Texts.optional(),
  ignores: Texts.optional(),
});

type Statement = ReturnType<typeof parseCode>["program"]["body"][number];
type Expression = NonNullable<
  Extract<
    Statement,
    { type: "VariableDeclaration" }
  >["declarations"][number]["init"]
>;
type CodeNode = Expression | Statement;

/** Reads a repo file on one side of a comparison; undefined when that side lacks it. */
export type ReadText = (path: string) => string | undefined;

const FALLOW = ".fallowrc.json";
export const RULE_PACK = "rules/fallow/life.json";
const WORK_ON_CODE = ".work-on-code.json";
const JSON_FOLDER = "scripts/gates/";
const PUBLIC_SURFACE = "scripts/gates/public-surface.json";
const SERVER_SRC = "apps/server/src/";
/** JSON records of what the repo once held, never read as configuration: they name retired files on purpose. */
const HISTORY = new Set([
  "scripts/gates/behaviour-baseline.json",
  "scripts/gates/behaviour-renames.json",
  "scripts/gates/inline-regression-cases.json",
]);
const HISTORY_DIR = "scripts/gates/approved-drift/";
const GATE_CODE = /^(?:scripts\/(?:doors|gates)\/.*|rules\/lint\/life)\.ts$/u;
const LINT = "oxlint.config.ts";
const SWIFT_RULE = /^rules\/swift\/[^/]+\.yml$/u;
/** A named constant. One named for made-up data (`…FIXTURES`, `…SAMPLES`, `…CASES`) holds a test's example paths. */
const NAMED = /^(?!.*(?:FIXTURE|SAMPLE|CASES))[A-Z][A-Z\d_]*$/u;
/** Calls that select files by a literal path. */
const PATH_CALLS = new Set(["readCode", "repoFiles", "startsWith"]);
const PATH_TEXT = /^!?(?:\.\/)?[\w.@*{},[\]/-]+$/u;
const GLOB_CHARS = /[*{[]/u;
const SPACES = /\s+/u;

const isNode = (value: unknown): value is CodeNode =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  typeof value.type === "string";

/** The repo's files at `ref`, or the working tree's, new ones included. */
export const repoPathsOf = (ref?: string): string[] =>
  ref === undefined
    ? repoFiles(".", ["."], [""])
    : gitOut(".", ["ls-tree", "-r", "-z", "--name-only", ref])
        .split("\0")
        .filter(Boolean);

/** The path a text names: `apps/x.ts:take` and `./apps/x.ts` are `apps/x.ts`; undefined when it names none. */
const pathIn = (text: string, topFolders: ReadonlySet<string>) =>
  text
    .split(":")
    .map((part) => part.replace(/^(!?)\.\//u, "$1"))
    .find(
      (part) =>
        PATH_TEXT.test(part) &&
        part.includes("/") &&
        (/^!?\*\*\//u.test(part) ||
          topFolders.has(part.replace(/^!/u, "").split("/")[0] ?? ""))
    );

const pathMatchersIn = (
  text: string,
  where: string,
  topFolders: ReadonlySet<string>
): ConfigMatcher[] =>
  text.split(SPACES).flatMap((word) => {
    const value = pathIn(word, topFolders);
    return value === undefined
      ? []
      : [{ kind: GLOB_CHARS.test(value) ? "glob" : "path", value, where }];
  });

const stringsIn = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.flatMap(stringsIn);
  }
  return typeof value === "object" && value !== null
    ? Object.entries(value).flatMap(([key, item]) => [key, ...stringsIn(item)])
    : [];
};

/**
 * The path matchers of one JSON file, each row under its own label (its text without its paths), so a broad row cannot
 * hide a narrow one lost. A record keyed by path is one rule with a value per path: one label.
 */
const jsonMatchersOf = (
  file: string,
  text: string,
  topFolders: ReadonlySet<string>
): ConfigMatcher[] => {
  const json: unknown = JSON.parse(text);
  if (typeof json !== "object" || json === null) {
    return [];
  }
  if (file === PUBLIC_SURFACE) {
    return Object.entries(json).flatMap(([layer, entries]) =>
      Array.isArray(entries)
        ? entries
            .filter((entry): entry is string => typeof entry === "string")
            .map((entry): ConfigMatcher => ({
              kind: "path",
              value: `${SERVER_SRC}${layer}/${entry}`,
              where: `${file} ${layer}`,
            }))
        : []
    );
  }
  const rows = Array.isArray(json)
    ? json.map((row: unknown) => ({ row, says: stringsIn(row) }))
    : Object.entries(json).map(([key, row]) => ({
        row: [key, row],
        says: pathIn(key, topFolders) === undefined ? [key] : [],
      }));
  return rows.flatMap(({ row, says }) => {
    const label = says
      .flatMap((said) => said.split(SPACES))
      .filter((word) => pathIn(word, topFolders) === undefined);
    return stringsIn(row).flatMap((said) =>
      pathMatchersIn(said, [file, ...label].join(" "), topFolders)
    );
  });
};

/** A string or template literal's text, its `${NAME}` read from the file's own string constants. */
const literalOf = (
  node: CodeNode,
  constants: ReadonlyMap<string, string>
): string | undefined => {
  if (node.type === "StringLiteral") {
    return node.value;
  }
  if (node.type !== "TemplateLiteral") {
    return undefined;
  }
  let text = "";
  for (const [i, quasi] of node.quasis.entries()) {
    text += quasi.value.cooked ?? "";
    const expression = node.expressions[i];
    if (expression) {
      const known =
        expression.type === "Identifier"
          ? constants.get(expression.name)
          : undefined;
      if (known === undefined) {
        return undefined;
      }
      text += known;
    }
  }
  return text;
};

/** Whether a call selects files by its literal arguments (`f.startsWith("apps/…")`, `repoFiles(…)`). */
const isPathCall = (callee: unknown): boolean => {
  if (!isNode(callee)) {
    return false;
  }
  return callee.type === "MemberExpression"
    ? isPathCall(callee.property)
    : callee.type === "Identifier" && PATH_CALLS.has(callee.name);
};

/** The path matchers of one gate file's code: its named constants, and the literal paths it selects files by. */
export const codeMatchersOf = (
  file: string,
  text: string,
  topFolders: ReadonlySet<string>
): ConfigMatcher[] => {
  const { program } = parseCode(text);
  const constants = new Map<string, string>();
  const found: ConfigMatcher[] = [];
  // `where` is the constant or call being read; undefined outside both, where a literal is no configuration.
  const read = (value: unknown, where: string | undefined): void => {
    if (Array.isArray(value)) {
      for (const item of value) {
        read(item, where);
      }
      return;
    }
    if (!isNode(value)) {
      return;
    }
    const literal = literalOf(value, constants);
    if (literal !== undefined) {
      if (where !== undefined) {
        found.push(...pathMatchersIn(literal, where, topFolders));
      }
    } else if (value.type === "RegExpLiteral") {
      if (where !== undefined) {
        found.push({ kind: "regex", value: value.pattern, where });
      }
    } else if (value.type === "CallExpression") {
      read(value.callee, where);
      read(
        value.arguments,
        where ?? (isPathCall(value.callee) ? `${file} path call` : undefined)
      );
    } else {
      for (const [key, child] of Object.entries(value)) {
        if (key !== "loc" && !key.endsWith("omments")) {
          read(child, where);
        }
      }
    }
  };
  for (const statement of program.body) {
    const declaration =
      statement.type === "ExportNamedDeclaration"
        ? (statement.declaration ?? statement)
        : statement;
    if (declaration.type === "VariableDeclaration") {
      for (const { id, init } of declaration.declarations) {
        const name = id.type === "Identifier" ? id.name : "";
        const literal = init ? literalOf(init, constants) : undefined;
        if (literal !== undefined) {
          constants.set(name, literal);
        }
        read(init, NAMED.test(name) ? `${file} ${name}` : undefined);
      }
    } else {
      read(
        declaration,
        declaration.type === "ExportDefaultDeclaration"
          ? `${file} default`
          : undefined
      );
    }
  }
  return found;
};

const fieldOf = (node: CodeNode | undefined, name: string) => {
  if (node?.type !== "ObjectExpression") {
    return undefined;
  }
  for (const field of node.properties) {
    if (
      field.type === "ObjectProperty" &&
      ((field.key.type === "Identifier" && field.key.name === name) ||
        (field.key.type === "StringLiteral" && field.key.value === name))
    ) {
      return isNode(field.value) ? field.value : undefined;
    }
  }
  return undefined;
};

/**
 * `oxlint.config.ts`'s path matchers, one label per lint rule, in the order its overrides apply: the files a rule is on
 * for, then `!` the files it is off for, so the last match wins as it does in oxlint. Each override is `{ files, rules }`
 * or `...lifeRule(name, files, except)`; any other shape throws, since a shape it skipped would look clean.
 */
export const lintMatchersOf = (text: string): ConfigMatcher[] => {
  const { program } = parseCode(text);
  const constants = new Map<string, string>();
  let config: CodeNode | undefined;
  for (const statement of program.body) {
    if (statement.type === "VariableDeclaration") {
      for (const { id, init } of statement.declarations) {
        const literal = init ? literalOf(init, constants) : undefined;
        if (id.type === "Identifier" && literal !== undefined) {
          constants.set(id.name, literal);
        }
      }
    } else if (
      statement.type === "ExportDefaultDeclaration" &&
      isNode(statement.declaration)
    ) {
      config = statement.declaration;
    }
  }
  const unread = (what: string): never => {
    throw new Error(`${LINT}: cannot read ${what}; teach lintMatchersOf it`);
  };
  const textOf = (node: unknown): string =>
    (isNode(node)
      ? node.type === "Identifier"
        ? constants.get(node.name)
        : literalOf(node, constants)
      : undefined) ?? unread("a glob or name that is no plain text");
  const textsOf = (node: unknown): string[] =>
    isNode(node) && node.type === "ArrayExpression"
      ? node.elements.map(textOf)
      : unread("a list of globs");
  const found: ConfigMatcher[] = [];
  const listed = new Set<string>();
  const add = (rule: string, files: string[], isOff: boolean) => {
    const where = `${LINT} ${rule}`;
    // Off before any override turned it on: it is on everywhere else.
    if (isOff && !listed.has(rule)) {
      found.push({ kind: "glob", value: "**", where });
    }
    listed.add(rule);
    found.push(
      ...files.map((file): ConfigMatcher => ({
        kind: "glob",
        value: isOff ? `!${file}` : file,
        where,
      }))
    );
  };
  const ignored = fieldOf(config, "ignorePatterns");
  if (ignored) {
    for (const value of textsOf(ignored)) {
      found.push({ kind: "glob", value, where: `${LINT} ignorePatterns` });
    }
  }
  const overrides = fieldOf(config, "overrides");
  if (overrides?.type !== "ArrayExpression") {
    return unread("its overrides");
  }
  for (const item of overrides.elements) {
    if (item?.type === "ObjectExpression") {
      const files = textsOf(fieldOf(item, "files"));
      const rules = fieldOf(item, "rules");
      if (rules?.type !== "ObjectExpression") {
        return unread("an override's rules");
      }
      for (const rule of rules.properties) {
        if (rule.type !== "ObjectProperty") {
          return unread("an override's rules");
        }
        const level = isNode(rule.value)
          ? literalOf(rule.value, constants)
          : undefined;
        add(
          rule.key.type === "Identifier" ? rule.key.name : textOf(rule.key),
          files,
          level === "off"
        );
      }
    } else if (
      item?.type === "SpreadElement" &&
      item.argument.type === "CallExpression" &&
      item.argument.callee.type === "Identifier" &&
      item.argument.callee.name === "lifeRule"
    ) {
      const [name, files, except] = item.argument.arguments;
      const rule = `life/${textOf(name)}`;
      add(rule, textsOf(files), false);
      add(
        rule,
        except ? textsOf(except) : [constants.get("TESTS") ?? unread("TESTS")],
        true
      );
    } else {
      return unread("an override");
    }
  }
  return found;
};

const at = (
  kind: MatcherKind,
  where: string,
  values: readonly string[] = []
): ConfigMatcher[] => values.map((value) => ({ kind, value, where }));

const fallowOf = (read: ReadText) =>
  Fallow.parse(JSON.parse(read(FALLOW) ?? "null"));
export const boundariesOf = (read: ReadText) => fallowOf(read).boundaries;
export const packRulesOf = (read: ReadText) =>
  RulePack.parse(JSON.parse(read(RULE_PACK) ?? "null")).rules;

/** Every matcher the gates' configuration holds on one side: its text through `read`, its file names in `files`. */
export const configMatchersOf = (
  read: ReadText,
  files: readonly string[]
): ConfigMatcher[] => {
  const topFolders = new Set(
    files.filter((f) => f.includes("/")).map((f) => f.split("/")[0] ?? "")
  );
  const { boundaries, entry, ignorePatterns, rulePacks } = fallowOf(read);
  const { rules, zones } = boundaries;
  const workOnCode = WorkOnCode.parse(JSON.parse(read(WORK_ON_CODE) ?? "null"));
  return [
    ...packRulesOf(read).flatMap((rule) => [
      ...at("zone", `${RULE_PACK} ${rule.id} zones`, rule.zones),
      ...at("glob", `${RULE_PACK} ${rule.id} files`, rule.files),
      ...at("glob", `${RULE_PACK} ${rule.id} exclude`, rule.exclude),
      ...at("import", `${RULE_PACK} ${rule.id} specifiers`, rule.specifiers),
    ]),
    ...zones.flatMap(({ name, patterns }) =>
      at("glob", `${FALLOW} zone ${name}`, patterns)
    ),
    ...rules.flatMap((r) => at("zone", `${FALLOW} rule ${r.from}`, r.allow)),
    ...at("glob", `${FALLOW} entry`, entry),
    ...at("glob", `${FALLOW} ignorePatterns`, ignorePatterns),
    ...at("glob", `${FALLOW} rulePacks`, rulePacks),
    ...Object.entries(workOnCode).flatMap(([key, globs]) =>
      at("glob", `${WORK_ON_CODE} ${key}`, globs)
    ),
    ...files
      .filter(
        (f) =>
          f.startsWith(JSON_FOLDER) &&
          f.endsWith(".json") &&
          !HISTORY.has(f) &&
          !f.startsWith(HISTORY_DIR)
      )
      .flatMap((f) => jsonMatchersOf(f, read(f) ?? "null", topFolders)),
    ...files
      .filter((f) => SWIFT_RULE.test(f))
      .flatMap((f) => {
        const rule = SwiftRule.parse(Bun.YAML.parse(read(f) ?? ""));
        return (["files", "ignores"] as const).flatMap((key) =>
          (rule[key] ?? []).flatMap((text) =>
            pathMatchersIn(text, `${f} ${key}`, topFolders)
          )
        );
      }),
    ...files
      .filter((f) => GATE_CODE.test(f))
      .flatMap((f) => codeMatchersOf(f, read(f) ?? "", topFolders)),
    ...(files.includes(LINT) ? lintMatchersOf(read(LINT) ?? "") : []),
  ];
};

const globs = new Map<string, Bun.Glob>();
const globOf = (pattern: string) => {
  const glob = globs.get(pattern) ?? new Bun.Glob(pattern);
  globs.set(pattern, glob);
  return glob;
};
const regexes = new Map<string, RegExp>();
const regexOf = (source: string) => {
  const regex = regexes.get(source) ?? new RegExp(source);
  regexes.set(source, regex);
  return regex;
};

/** Whether a path, glob or regex covers `file`; a path covers its folder's files and, as a prefix, any it starts. */
export const isCovered = (
  { kind, value }: ConfigMatcher,
  file: string
): boolean => {
  const pattern = value.replace(/^!/u, "");
  if (kind === "regex") {
    return regexOf(value).test(file);
  }
  return kind === "glob"
    ? globOf(pattern).match(file)
    : file.startsWith(pattern);
};
