import { expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Command, CommanderError } from "commander";
import { OWNER_WRITES } from "../apps/server/src/core/names";
import { buildProgram } from "../apps/server/src/host/cli";

function filesUnder(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...filesUnder(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

const ROOT = join(import.meta.dir, "..");
const HOST_DIR = join(ROOT, "apps/server/src/host");
const DESK_HELPER = join(ROOT, "apps/server/src/desk/desk-helper.ts");
const MAC_SOURCES = join(ROOT, "apps/mac/Sources");
const WIN_SETUP_DIR = join(ROOT, "apps/server/src/host/windows/setup");

const PARSE_ARGS_IMPORT = /\bparseArgs\b/;
const PROCESS_ARGV = /\bprocess\.argv\b/;
const SWIFT_HELPER_CALL = /Helper\.run\(\s*\[([^\]]+)\]/g;
const WIN_HELPER_CALL = /\bcommand\(\s*\[([^\]]+)\]/g;
const QUOTED_TOKEN = /^\s*["']([^"']+)["']\s*$/;

/** Walks a Commander tree and returns every violation of our owner-writes structural invariants. */
function treeViolationsOf(program: Command): string[] {
  const issues: string[] = [];
  const walk = (cmd: Command, path: string[]) => {
    if (cmd.commands.length > 0 && cmd.options.length > 0) {
      const names = cmd.options.map((o) => o.flags).join(", ");
      issues.push(
        `${path.join(" ") || "<root>"} has subcommands and declares options: ${names}`
      );
    }
    for (const sub of cmd.commands) {
      walk(sub, [...path, sub.name()]);
    }
  };
  walk(program, []);

  for (const [name, verbs] of Object.entries(OWNER_WRITES)) {
    const cmd = program.commands.find((c) => c.name() === name);
    if (!cmd) {
      issues.push(`OWNER_WRITES.${name} is not a registered command`);
      continue;
    }
    if (cmd.aliases().length > 0) {
      issues.push(
        `OWNER_WRITES.${name} declares alias(es): ${cmd.aliases().join(", ")}`
      );
    }
    if (verbs === true) {
      continue;
    }
    for (const verb of verbs) {
      const sub = cmd.commands.find((c) => c.name() === verb);
      if (!sub) {
        issues.push(
          `OWNER_WRITES.${name}.${verb} is not a registered subcommand`
        );
        continue;
      }
      if (sub.aliases().length > 0) {
        issues.push(
          `OWNER_WRITES.${name}.${verb} declares alias(es): ${sub.aliases().join(", ")}`
        );
      }
    }
  }
  return issues;
}

/** Extracts literal leading command tokens from `Helper.run([...])` or `command([...])` calls. */
function literalCommandCallsOf(
  source: string,
  pattern: RegExp
): { hasDynamicNext: boolean; tokens: string[] }[] {
  const calls: { hasDynamicNext: boolean; tokens: string[] }[] = [];
  for (const m of source.matchAll(pattern)) {
    const body = m[1] ?? "";
    const parts = body.split(",");
    const tokens: string[] = [];
    let hasDynamicNext = false;
    for (const part of parts) {
      const quoted = QUOTED_TOKEN.exec(part);
      if (!quoted?.[1]) {
        hasDynamicNext = part.trim().length > 0;
        break;
      }
      tokens.push(quoted[1]);
    }
    if (tokens.length > 0) {
      calls.push({ hasDynamicNext, tokens });
    }
  }
  return calls;
}

/** Checks that a literal `[command, verb?]` invocation resolves against `program`. */
function unresolvedCallOf(
  program: Command,
  tokens: string[],
  hasDynamicNext = false
): string | null {
  const [name, second] = tokens;
  if (!name) {
    return "empty command";
  }
  const cmd = program.commands.find((c) => c.name() === name);
  if (!cmd) {
    return `unknown command "${name}"`;
  }
  if (cmd.commands.length === 0) {
    return null;
  }
  if (!second || second.startsWith("-")) {
    if (!second && hasDynamicNext) {
      return null;
    }
    const defaultName = (cmd as unknown as { _defaultCommandName?: string })
      ._defaultCommandName;
    if (!defaultName) {
      return `command "${name}" called without subcommand and has no default`;
    }
    return null;
  }
  const sub = cmd.commands.find((c) => c.name() === second);
  if (sub) {
    return null;
  }
  const defaultName = (cmd as unknown as { _defaultCommandName?: string })
    ._defaultCommandName;
  if (defaultName) {
    return null;
  }
  return `unknown subcommand "${name} ${second}"`;
}

/** Scans host/ and desk-helper.ts for hand-rolled argv parsing outside cli.ts's single entry read. */
function handParsedArgvViolationsOf(files: [string, string][]): string[] {
  const issues: string[] = [];
  for (const [rel, text] of files) {
    if (PARSE_ARGS_IMPORT.test(text)) {
      issues.push(`${rel}: uses node:util parseArgs (use Commander in host/)`);
    }
    const matches = [...text.matchAll(new RegExp(PROCESS_ARGV, "g"))];
    const allowed = rel === "apps/server/src/host/cli.ts" ? 1 : 0;
    if (matches.length > allowed) {
      issues.push(
        `${rel}: reads process.argv ${matches.length} time(s) (allowed: ${allowed})`
      );
    }
  }
  return issues;
}

test("cli-commander-tree-invariants: root and every command with subcommands declare zero options, and OWNER_WRITES commands/verbs have no aliases", () => {
  const program = buildProgram();
  expect(treeViolationsOf(program)).toEqual([]);

  // Rejecting cases: an option on a parent command or an alias on an owner-write command fails the check.
  const badOption = new Command("life");
  badOption.option("--global", "forbidden");
  badOption.command("settings").command("set");
  expect(
    treeViolationsOf(badOption).some((v) => v.includes("declares options"))
  ).toBe(true);

  const badAlias = buildProgram();
  badAlias.commands.find((c) => c.name() === "settings")?.alias("cfg");
  expect(
    treeViolationsOf(badAlias).some((v) => v.includes("declares alias"))
  ).toBe(true);
});

test("cli-exit-override: subcommands throw CommanderError instead of exiting the process", async () => {
  const program = buildProgram();
  const silence = () => undefined;
  program.configureOutput({ writeErr: silence, writeOut: silence });
  let caught: unknown;
  try {
    await program.parseAsync(["settings", "get", "--bogus"], { from: "user" });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(CommanderError);
});

test("cli-no-hand-parsed-argv-in-host: host/ and desk-helper.ts never hand-parse process.argv or node:util parseArgs", () => {
  const hostFiles = filesUnder(HOST_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .map((f): [string, string] => [
      f.slice(ROOT.length + 1),
      readFileSync(f, "utf8"),
    ]);
  hostFiles.push([
    "apps/server/src/desk/desk-helper.ts",
    readFileSync(DESK_HELPER, "utf8"),
  ]);
  expect(handParsedArgvViolationsOf(hostFiles)).toEqual([]);

  // Rejecting case.
  expect(
    handParsedArgvViolationsOf([
      ["apps/server/src/host/fake.ts", "const args = process.argv.slice(2);"],
      [
        "apps/server/src/host/fake2.ts",
        'import { parseArgs } from "node:util";',
      ],
    ])
  ).toHaveLength(2);
});

test("cli-native-callers-resolve: every literal Helper.run([...]) in apps/mac and command([...]) in Windows setup resolves to a registered CLI command", () => {
  const program = buildProgram();
  const bad: string[] = [];

  for (const file of filesUnder(MAC_SOURCES).filter((f) =>
    f.endsWith(".swift")
  )) {
    const rel = file.slice(ROOT.length + 1);
    for (const { hasDynamicNext, tokens } of literalCommandCallsOf(
      readFileSync(file, "utf8"),
      SWIFT_HELPER_CALL
    )) {
      const problem = unresolvedCallOf(program, tokens, hasDynamicNext);
      if (problem) {
        bad.push(`${rel}: [${tokens.join(", ")}] -> ${problem}`);
      }
    }
  }

  for (const file of filesUnder(WIN_SETUP_DIR).filter((f) =>
    f.endsWith(".js")
  )) {
    const rel = file.slice(ROOT.length + 1);
    for (const { hasDynamicNext, tokens } of literalCommandCallsOf(
      readFileSync(file, "utf8"),
      WIN_HELPER_CALL
    )) {
      const problem = unresolvedCallOf(program, tokens, hasDynamicNext);
      if (problem) {
        bad.push(`${rel}: [${tokens.join(", ")}] -> ${problem}`);
      }
    }
  }

  expect(bad).toEqual([]);
  // Rejecting case: an unregistered command or subcommand is caught.
  expect(unresolvedCallOf(program, ["does-not-exist"])).toContain(
    "unknown command"
  );
  expect(unresolvedCallOf(program, ["voice", "not-a-verb"])).toContain(
    "unknown subcommand"
  );
});
