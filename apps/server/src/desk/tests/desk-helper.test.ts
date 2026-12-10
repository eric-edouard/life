import { expect, test } from "bun:test";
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
import { buildDeskCommand } from "./desk-helper";

test("a frozen copy runs no desk: its deadlines would never come", () => {
  const dir = mkdtempSync(join(tmpdir(), "frozen-desk-"));
  mkdirSync(join(dir, "state"));
  writeFileSync(join(dir, "state", "settings.json"), '{"desk":{}}');
  const r = Bun.spawnSync(
    [
      "bun",
      "-e",
      'require("../../core/platform"); require("../../host/commands/cli-output").runCommander((slot) => require("../../host/commands/desk-command").buildDeskCommand(slot, {run: require("../desk-helper").runDeskDaemon, reportLine: require("../desk-helper").postDeskReportLine}), []).then((c) => process.exit(c))',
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
  expect(r.stderr.toString()).toContain("a frozen copy runs no desk");
});

const QUOTES = /^(['"])(.*)\1$/;
const TOKEN = /'(?:[^']*)'|"(?:[^"\\]|\\.)*"|[^\s]+/g;
const EXAMPLE = /`bun life ([^`\n]+)`/g;
const META = /^(?:[<[].*[>\]]|…|\.\.\.|\$[A-Z_]+)$/;
function problemOf(example: string) {
  const tokens = (example.match(TOKEN) ?? []).map((t) =>
    t.replace(QUOTES, "$2")
  );
  let cmd: Command = buildProgram([buildDeskCommand]);
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i] ?? "";
    if (["|", "||", "&&", "#"].includes(token)) {
      break;
    }
    if (META.test(token)) {
      continue;
    }
    if (token.startsWith("-")) {
      const [flag] = token.split("=");
      const option = cmd.options.find(
        (o) => o.long === flag || o.short === flag
      );
      if (!option) {
        return `unknown flag ${token}`;
      }
      if (
        (option.required || option.optional) &&
        !token.includes("=") &&
        tokens[i + 1] &&
        !tokens[i + 1]?.startsWith("-")
      ) {
        i += 1;
      }
      continue;
    }
    const sub = cmd.commands.find((c) => c.name() === token);
    if (sub) {
      cmd = sub;
      continue;
    }
    if (cmd.commands.length > 0) {
      return `unknown command ${cmd.name()} ${token}`;
    }
  }
  return null;
}

test("documented-commands-exist: active manual examples resolve without running an action", () => {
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
      const example = m[1] ?? "";
      const problem = problemOf(example);
      return problem ? [`${path}: ${example}: ${problem}`] : [];
    })
  );
  expect(problems).toEqual([]);
  expect(problemOf("memory status")).toContain("unknown command");
  expect(problemOf("voice invented")).toContain("unknown command");
  expect(problemOf("status --invented")).toContain("unknown flag");
  expect(problemOf("status")).toBeNull();
  expect(problemOf('memory correct \'{"kind":"outdated"}\'')).toBeNull();
  expect(
    problemOf("settings set sources '[\"mail\"]' --said '<his words>'")
  ).toBeNull();
});
