import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { repoFiles } from "@life/server/src/core/git";
import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { OWNER_WRITES } from "@life/server/src/core/write-allowlists";
import { buildProgram } from "@life/server/src/host/cli";
import { buildAgentServiceCommand } from "@life/server/src/host/commands/agent-service-command";
import { runCommander } from "@life/server/src/host/commands/cli-output";
import { Command } from "commander";

const PARSE_ARGS = /\bparseArgs\b/;
const PROCESS_ARGV = /\bprocess\.argv\b/g;
const QUOTED_TOKEN = /^\s*["']([^"']+)["']\s*$/;
const NATIVE_CALLERS: [string, string, RegExp][] = [
  [
    "apps/mac/Sources",
    ".swift",
    /(?:(?:Helper|host)\.(?:run|stream)|readAnswer)\(\s*\[([^\]]+)\]/g,
  ],
  ["apps/server/src/host/windows/setup", ".js", /\bcommand\(\s*\[([^\]]+)\]/g],
];

/** The helper's whole tree, as `agent-service/life-entry.ts` mounts it (its actions never run here). */
const helperProgram = () => {
  const program = buildProgram([
    (slot) =>
      buildAgentServiceCommand(slot, {
        migrate: () => 0,
        providers: () => Promise.resolve(0),
        reportLine: () => 0,
        run: () => Promise.resolve(0),
        t3Pair: () => Promise.resolve(0),
      }),
  ]);
  // main dispatches this literal before Commander. cli-owner-writes tests the real entry point.
  program.command("satellite");
  return program;
};

const defaultSubOf = (cmd: Command): string | undefined =>
  "_defaultCommandName" in cmd && typeof cmd._defaultCommandName === "string"
    ? cmd._defaultCommandName
    : undefined;

function treeViolationsOf(program: Command): string[] {
  const issues: string[] = [];
  const walk = (cmd: Command, path: string[]) => {
    if (cmd.commands.length > 0 && cmd.options.length > 0) {
      issues.push(
        `${path.join(" ") || "<root>"} has subcommands and declares options: ${cmd.options.map((o) => o.flags).join(", ")}`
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
      issues.push(`OWNER_WRITES.${name} is not registered`);
      continue;
    }
    if (cmd.aliases().length > 0) {
      issues.push(`OWNER_WRITES.${name} declares alias`);
    }
    if (verbs === true) {
      continue;
    }
    for (const verb of verbs) {
      const sub = cmd.commands.find((c) => c.name() === verb);
      if (!sub) {
        issues.push(`OWNER_WRITES.${name}.${verb} is not registered`);
      } else if (sub.aliases().length > 0) {
        issues.push(`OWNER_WRITES.${name}.${verb} declares alias`);
      }
    }
  }
  return issues;
}

function unresolvedCallOf(
  program: Command,
  tokens: string[],
  hasDynamicNext = false
): string | null {
  const [name, second] = tokens;
  const cmd = program.commands.find((c) => c.name() === name);
  if (!cmd) {
    return `unknown command "${name}"`;
  }
  if (cmd.commands.length === 0) {
    return null;
  }
  const hasDefaultSub = (): boolean => {
    const sub = defaultSubOf(cmd);
    return sub !== undefined && sub !== "";
  };
  if (second === undefined || second === "" || second.startsWith("-")) {
    return ((second === undefined || second === "") && hasDynamicNext) ||
      hasDefaultSub()
      ? null
      : `command "${name}" has no default subcommand`;
  }
  return cmd.commands.some((c) => c.name() === second) || hasDefaultSub()
    ? null
    : `unknown subcommand "${name} ${second}"`;
}

function handParsedArgvOf(files: [string, string][]): string[] {
  return files.flatMap(([rel, text]) => {
    const issues: string[] = [];
    if (PARSE_ARGS.test(text)) {
      issues.push(`${rel}: uses parseArgs`);
    }
    const allowed = rel === "apps/server/src/host/cli.ts" ? 1 : 0;
    const count = [...text.matchAll(PROCESS_ARGV)].length;
    if (count > allowed) {
      issues.push(`${rel}: reads process.argv ${count}x (allowed ${allowed})`);
    }
    return issues;
  });
}

test("cli-commander-tree-invariants: parent commands declare zero options and OWNER_WRITES commands/verbs have no aliases", () => {
  expect(treeViolationsOf(helperProgram())).toEqual([]);
  const badOption = new Command("life").option("--global", "forbidden");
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

test("cli-exit-override: the production runner converts subcommand usage errors instead of exiting the process", async () => {
  const program = buildProgram();
  const silence = () => undefined;
  program.configureOutput({ writeErr: silence, writeOut: silence });
  await expect(
    runCommander((): Command => program, ["settings", "get", "--bogus"])
  ).resolves.toBe(2);
});

test("cli-no-hand-parsed-argv-in-host: host/ and agent-service.ts never hand-parse process.argv or parseArgs", () => {
  const files: [string, string][] = [
    ...repoFiles(LIFE_CODE_DIR, ["apps/server/src/host"], [".ts"])
      .filter((f) => !f.endsWith(".test.ts"))
      .map((f): [string, string] => [
        f,
        readFileSync(join(LIFE_CODE_DIR, f), "utf8"),
      ]),
    [
      "apps/server/src/agent-service/agent-service.ts",
      readFileSync(
        join(LIFE_CODE_DIR, "apps/server/src/agent-service/agent-service.ts"),
        "utf8"
      ),
    ],
  ];
  expect(handParsedArgvOf(files)).toEqual([]);
  expect(
    handParsedArgvOf([
      ["apps/server/src/host/fake.ts", "process.argv.slice(2)"],
      [
        "apps/server/src/host/fake2.ts",
        'import { parseArgs } from "node:util"',
      ],
    ])
  ).toHaveLength(2);
});

test("cli-native-callers-resolve: every literal Helper.run([...]) in apps/mac and command([...]) in Windows setup resolves to a registered command", () => {
  const program = helperProgram();
  const bad: string[] = [];
  for (const [dir, ext, pattern] of NATIVE_CALLERS) {
    for (const rel of repoFiles(LIFE_CODE_DIR, [dir], [ext])) {
      for (const m of readFileSync(join(LIFE_CODE_DIR, rel), "utf8").matchAll(
        pattern
      )) {
        const tokens: string[] = [];
        let hasDynamicNext = false;
        for (const part of (m[1] ?? "").split(",")) {
          const quoted = QUOTED_TOKEN.exec(part);
          if (quoted?.[1] === undefined || quoted[1] === "") {
            hasDynamicNext = part.trim().length > 0;
            break;
          }
          tokens.push(quoted[1]);
        }
        const problem =
          tokens.length > 0
            ? unresolvedCallOf(program, tokens, hasDynamicNext)
            : null;
        if (problem !== null && problem !== "") {
          bad.push(`${rel}: [${tokens.join(", ")}] -> ${problem}`);
        }
      }
    }
  }
  expect(bad).toEqual([]);
  expect(unresolvedCallOf(program, ["does-not-exist"])).toContain(
    "unknown command"
  );
  expect(unresolvedCallOf(program, ["voice", "not-a-verb"])).toContain(
    "unknown subcommand"
  );
});

test("Mac host stream and run verbs are checked alongside Helper calls", () => {
  const source =
    'host.run(["made-up-command"])\nhost.stream(["ai", selected])\nreadAnswer(["settings"], as: SetupSettings.self)';
  const pattern = NATIVE_CALLERS[0]?.[2];
  expect(pattern).toBeDefined();
  if (!pattern) {
    throw new Error("Mac caller pattern missing");
  }
  expect([...source.matchAll(pattern)].map((m) => m[1])).toEqual([
    '"made-up-command"',
    '"ai", selected',
    '"settings"',
  ]);
  expect(
    unresolvedCallOf(buildProgram(), ["made-up-command"], false)
  ).not.toBeNull();
});
