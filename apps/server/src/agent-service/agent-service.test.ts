import { expect, test as it } from "bun:test";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Command } from "commander";

import { repoFiles } from "../core/git";
import { LIFE_CODE_DIR } from "../core/paths";
import { buildProgram } from "../host/cli";
import { buildAgentServiceCommand } from "../host/commands/agent-service-command";
import {
  postAgentServiceReportLine,
  printT3OwnerPairingCredential,
  runAgentService,
  runProviderSetupAsk,
} from "./agent-service";

it("a frozen copy runs no agent service: its deadlines would never come", (): void => {
  const dir = mkdtempSync(join(tmpdir(), "frozen-agent-service-"));
  mkdirSync(join(dir, "state"));
  writeFileSync(join(dir, "state", "settings.json"), '{"agentService":{}}');
  const r = Bun.spawnSync(
    [
      "bun",
      "-e",
      `require("../core/platform");
       const { runCommander } = require("../host/commands/cli-output");
       const { buildAgentServiceCommand } = require("../host/commands/agent-service-command");
       const { runAgentService, postAgentServiceReportLine } = require("./agent-service");
       runCommander(slot => buildAgentServiceCommand(slot, {
         run: runAgentService, reportLine: postAgentServiceReportLine
       }), []).then(code => process.exit(code))`,
    ],
    {
      cwd: import.meta.dir,
      // Out of test mode, where the data folder is always a test copy.
      env: {
        ...process.env,
        LIFE_MACHINE_DIR: join(dir, "machine"),
        LIFE_NOW: "2026-03-01T09:30:00.000Z",
        LIFE_OWNER_DATA_DIR: join(dir, "life"),
        LIFE_STATE_DIR: join(dir, "state"),
        NODE_ENV: "",
      },
    }
  );
  rmSync(dir, { force: true, recursive: true });
  expect(r.exitCode).toBe(1);
  expect(r.stderr.toString()).toContain("a frozen copy runs no agent service");
});

const QUOTES = /^(?<quote>['"])(?<text>.*)\k<quote>$/u;
const TOKEN = /'(?:[^']*)'|"(?:[^"\\]|\\.)*"|[^\s]+/gu;
const EXAMPLE = /`bun life (?<command>[^`\n]+)`/gu;
const SHELL_STOPS = new Set(["|", "||", "&&", "#"]);
const META = /^(?:[<[].*[>\]]|…|\.\.\.|\$[A-Z_]+)$/u;
interface TokenStep {
  command?: Command;
  problem?: string;
  skip?: number;
}
const flagStepOf = (
  cmd: Command,
  token: string,
  next: string | undefined
): TokenStep => {
  const [flag] = token.split("=");
  const option = cmd.options.find((o) => o.long === flag || o.short === flag);
  if (!option) {
    return { problem: `unknown flag ${token}` };
  }
  return {
    skip: Number(
      Boolean(
        (option.required || option.optional) &&
        !token.includes("=") &&
        typeof next === "string" &&
        next !== "" &&
        !next.startsWith("-")
      )
    ),
  };
};
const commandStepOf = (
  cmd: Command,
  token: string,
  next: string | undefined
): TokenStep => {
  if (META.test(token)) {
    return {};
  }
  if (token.startsWith("-")) {
    return flagStepOf(cmd, token, next);
  }
  const sub = cmd.commands.find((c) => c.name() === token);
  return sub
    ? { command: sub }
    : {
        problem:
          cmd.commands.length > 0
            ? `unknown command ${cmd.name()} ${token}`
            : undefined,
      };
};
function problemOf(example: string): string | undefined {
  const tokens = (example.match(TOKEN) ?? []).map((t) =>
    t.replace(QUOTES, "$<text>")
  );
  let cmd = buildProgram([
    (slot) =>
      buildAgentServiceCommand(slot, {
        migrate: () => 0,
        providers: runProviderSetupAsk,
        reportLine: postAgentServiceReportLine,
        run: runAgentService,
        t3Pair: printT3OwnerPairingCredential,
      }),
  ]);
  for (
    let i = 0;
    i < tokens.length && !SHELL_STOPS.has(tokens[i] ?? "");
    i += 1
  ) {
    const token = tokens[i] ?? "";
    const step = commandStepOf(cmd, token, tokens[i + 1]);
    if (step.problem !== undefined) {
      return step.problem;
    }
    cmd = step.command ?? cmd;
    i += step.skip ?? 0;
  }
  return undefined;
}

it("documented-commands-exist: active manual examples resolve without running an action", (): void => {
  const paths = [
    "AGENTS.md",
    "docs/operations.md",
    "docs/helpers.md",
    "docs/status-reads.md",
    ...repoFiles(LIFE_CODE_DIR, [".claude/rules", "docs/use"], [".md"]),
  ];
  const problems = paths.flatMap((path) =>
    [
      ...readFileSync(join(LIFE_CODE_DIR, path), "utf8").matchAll(EXAMPLE),
    ].flatMap((m) => {
      const example = m.groups?.command ?? "";
      const problem = problemOf(example);
      return problem === undefined ? [] : [`${path}: ${example}: ${problem}`];
    })
  );
  expect(problems).toStrictEqual([]);
  expect(problemOf("memory status")).toContain("unknown command");
  expect(problemOf("voice invented")).toContain("unknown command");
  expect(problemOf("status --invented")).toContain("unknown flag");
  expect(problemOf("status")).toBeUndefined();
  expect(problemOf('memory correct \'{"kind":"outdated"}\'')).toBeUndefined();
  expect(
    problemOf("settings set sources '[\"mail\"]' --said '<his words>'")
  ).toBeUndefined();
});
