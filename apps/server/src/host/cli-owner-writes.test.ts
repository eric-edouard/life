import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import type { Command } from "commander";

import { LIFE_CODE_DIR } from "../core/paths";
import { OWNER_WRITES } from "../core/write-allowlists";
import {
  buildProgram,
  isOwnerWriteOf,
  isPreParseOwnerWrite,
  runCli,
} from "./cli";
import { buildAgentServiceCommand } from "./commands/agent-service-command";

/** Runs `runCli(args)` in-process with `agent` as `LIFE_AGENT_SERVICE_AGENT` and captures stderr. */
async function runInProcess(args: readonly string[], agent?: string) {
  const prev = process.env.LIFE_AGENT_SERVICE_AGENT;
  if (agent === undefined) {
    delete process.env.LIFE_AGENT_SERVICE_AGENT;
  } else {
    process.env.LIFE_AGENT_SERVICE_AGENT = agent;
  }
  const chunks: string[] = [];
  const errSpy = spyOn(console, "error").mockImplementation((...parts) => {
    chunks.push(parts.map(String).join(" "));
  });
  const writeSpy = spyOn(process.stderr, "write").mockImplementation(
    (chunk) => {
      chunks.push(String(chunk));
      return true;
    }
  );
  try {
    const code = await runCli(args);
    return { code, error: chunks.join("\n") };
  } finally {
    writeSpy.mockRestore();
    errSpy.mockRestore();
    if (prev === undefined) {
      delete process.env.LIFE_AGENT_SERVICE_AGENT;
    } else {
      process.env.LIFE_AGENT_SERVICE_AGENT = prev;
    }
  }
}

test("settings-setup-cli-owner-gates: the CLI refuses owner writes by agents before parsing or running them", async () => {
  const cases = [
    ["change-directory-entry", "{}"],
    ["change-todo-item", "{}"],
    ["gog-keyring"],
    ["ai", "claude"],
    ["voice", "owner-confirm", "{}"],
    ["voice", "backup-password"],
    ["agent-service", "t3-pair"],
    ["sign-in", "claude"],
    ["chat-sync", "join-proof"],
    ["chat-sync", "double-puppet"],
    ["imessage-automation", "off"],
    ["imessage-automation", "check"],
    ["bridge", "add", "telegram"],
    ["bridge", "link", "telegram"],
    ["bridge", "remove", "telegram"],
    ["backup", "start", "/tmp/example"],
    ["connect-google", "owner@example.test"],
    ["init"],
    ["pair"],
    ["pair", "list"],
    ["pair", "--link"],
    ["pair", "agent"],
    ["web-address", "change", "example"],
    ["web-address", "pick", "example"],
    ["web-address", "own-domain", "life.example.test"],
    ["setup-languages", '["English"]'],
    ...["set", "reset-all", "undo"].map((verb) => ["design", verb]),
  ];
  for (const args of cases) {
    const { code, error } = await runInProcess(args, "test-agent");
    expect(code, args.join(" ")).toBe(2);
    expect(error, args.join(" ")).toContain(
      "Life's own agents never write as him"
    );
  }
  // Exercise both Commander and the satellite path that runs before it.
  for (const args of [
    ["change-directory-entry", "{}"],
    ["satellite", "status"],
  ]) {
    const child = Bun.spawn(
      [
        process.execPath,
        join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts"),
        ...args,
      ],
      {
        env: { ...process.env, LIFE_AGENT_SERVICE_AGENT: "test-agent" },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    const [code, error] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ]);
    expect(code).toBe(2);
    expect(error).toContain("Life's own agents never write as him");
  }
});

test("setup-languages-cli-refusal: invalid setup input exits cleanly without a crash report", async () => {
  const { code, error } = await runInProcess(["setup-languages", '["Bogus"]']);
  expect(code).toBe(2);
  expect(error.trim()).toBe("Unknown setup language.");
});

/** Four adversarial argv shapes for every entry in `OWNER_WRITES`. */
function ownerWriteForms(): string[][] {
  const forms: string[][] = [];
  for (const [command, verbs] of Object.entries(OWNER_WRITES)) {
    if (verbs === true) {
      forms.push(
        [command],
        ["--", command],
        [command, "--"],
        [command, "--yes"]
      );
      continue;
    }
    for (const verb of verbs) {
      forms.push(
        [command, verb],
        ["--", command, verb],
        [command, "--", verb],
        [command, "--yes", verb]
      );
    }
  }
  return forms;
}

test("cli-owner-writes-all-forms: every OWNER_WRITES entry is refused in 4 forms by CLI pre-parse and preAction", async () => {
  const forms = ownerWriteForms();
  for (const args of forms) {
    expect(isPreParseOwnerWrite(args), args.join(" ")).toBe(true);
    const { code, error } = await runInProcess(args, "test-agent");
    expect(code, args.join(" ")).toBe(2);
    expect(error, args.join(" ")).toContain(
      "Life's own agents never write as him"
    );
  }
  // Authoritative preAction hook also refuses when parseAsync runs directly (bypassing main's pre-parse check).
  const prev = process.env.LIFE_AGENT_SERVICE_AGENT;
  process.env.LIFE_AGENT_SERVICE_AGENT = "test-agent";
  try {
    await Promise.all(
      [
        ["agents", "change", "{}", "--said", "ok"],
        ["agent-service", "t3-pair"],
        ["ask", "hello"],
        ["change-todo-item", "{}"],
        ["chat-marks", "{}", "--said", "ok"],
        ["gog-keyring"],
        ["instructions", "add", "--text", "be concise", "--said", "ok"],
        [
          "settings",
          "set",
          "nightlyReportAccount",
          "a@example.com",
          "--said",
          "ok",
        ],
        ["settings", "reset", "nightlyReportAccount", "--said", "ok"],
        ["settings", "mac-step", "fda"],
        ["settings", "choose", "limit", "none", "--confirmed"],
        ["settings", "setup-report", "computer"],
        ["voice", "backup-password"],
      ].map((args) =>
        expect(
          buildProgram([
            (slot) =>
              buildAgentServiceCommand(slot, {
                migrate: () => 0,
                providers: () => Promise.resolve(0),
                reportLine: () => 0,
                run: () => Promise.resolve(0),
                t3Pair: () => Promise.resolve(0),
              }),
          ]).parseAsync(args, { from: "user" })
        ).rejects.toThrow("Life's own agents never write as him")
      )
    );
  } finally {
    if (prev === undefined) {
      delete process.env.LIFE_AGENT_SERVICE_AGENT;
    } else {
      process.env.LIFE_AGENT_SERVICE_AGENT = prev;
    }
  }
});

test("cli-memory-writes-owner-only: a registered agent is refused before the call is read; the owner's own shell reaches its door", async () => {
  // Each names nothing real, so its own door refuses it and nothing is written.
  const calls: [args: string[], door: string][] = [
    [["delete", '{"said":"that goes"}'], "a deletion names refs or cuts"],
    [["correct", '{"kind":"deleted"}'], "goes through `delete_from_memory`"],
    [
      ["answer-request-for-owner", "person:inf_kit", "this-is"],
      "this ask is no longer open",
    ],
  ];
  for (const [args, door] of calls) {
    const agent = await runInProcess(["memory", ...args], "test-agent");
    expect(agent.code, args[0]).toBe(2);
    expect(agent.error).toContain("Life's own agents never write as him");
    const owner = await runInProcess(["memory", ...args]);
    expect(owner.error).toContain(door);
    expect(owner.error).not.toContain("never write as him");
  }
  expect(isPreParseOwnerWrite(["memory", "search", "delete"])).toBe(false);
});

test("cli-subcommand-usage-exit-2: subcommand usage error exits 2 cleanly", async () => {
  const { code, error } = await runInProcess(["settings", "get"]);
  expect(code).toBe(2);
  expect(error).toContain("missing required argument");
});

test("Mac setup can read the switch through the helper without starting a report", async () => {
  const output = spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    const { code } = await runInProcess(["settings", "setup-report", "status"]);
    expect(code).toBe(0);
    expect(output).toHaveBeenCalledWith('"off"\n');
  } finally {
    output.mockRestore();
  }
});

/**
 * Every registered CLI leaf command that is intentionally NOT guarded by `OWNER_WRITES`.
 * Adding any new CLI command or subcommand requires explicitly classifying it here (agent-safe) or in `OWNER_WRITES`.
 */
const AGENT_SAFE_CLI_COMMANDS = [
  "admit",
  "agent-service migrate",
  "agent-service report-line",
  "agent-service run",
  "agents list",
  "app",
  "archive deleted",
  "archive run",
  "archive whatsapp-history",
  "asks",
  "backup check",
  "backup folders",
  "backup run",
  "bridge restart",
  "bridge run",
  "bridge status",
  "browser back",
  "browser captcha",
  "browser click",
  "browser close",
  "browser goto",
  "browser hand",
  "browser look",
  "browser open",
  "browser press",
  "browser screenshot",
  "browser select",
  "browser start",
  "browser status",
  "browser type",
  "browser verify-checkout-url",
  "chat-sync run",
  "computer",
  "computer-screen ocr-status",
  "computer-screen status",
  "computer-screen today",
  "design list",
  "design show",
  "events wait",
  "export",
  "gateway",
  "imessage-automation status",
  "install-speech",
  "instructions list",
  "memory appointments",
  "memory area",
  "memory changes",
  "memory chats",
  "memory closeness",
  "memory communication-styles",
  "memory contact-people",
  "memory conversation-summaries",
  "memory day",
  "memory episodes",
  "memory exchange-counts",
  "memory exchange-reads",
  "memory extract",
  "memory fetch",
  "memory first-message",
  "memory hear-voice-notes",
  "memory historical-units",
  "memory histories",
  "memory index",
  "memory look-at",
  "memory mentions",
  "memory observation",
  "memory pages",
  "memory passages",
  "memory person",
  "memory personas",
  "memory places",
  "memory project-situations",
  "memory rebuild-derived",
  "memory recorded-days",
  "memory requests-for-owner",
  "memory rule-matches",
  "memory runs",
  "memory search",
  "memory situations",
  "memory source-use",
  "memory sweep-matters",
  "memory topics",
  "memory voice-naming",
  "move discover",
  "move status",
  "move summary",
  "plugin list",
  "plugin status",
  "settings get",
  "settings list",
  "settings show",
  "status",
  "supervise",
  "validate",
  "visual",
  "voice owner-clip",
  "voice owner-state",
  "voice owner-turns",
  "voice run",
  "voice start",
  "voice status",
  "watch run",
  "watch status",
  "web-address check",
  "web-address status",
] as const;

test("cli-owner-writes-exhaustive: every registered CLI command is explicitly in OWNER_WRITES or AGENT_SAFE_CLI_COMMANDS", () => {
  const noop = () => 0;
  const noopAsync = () => Promise.resolve(0);
  const program = buildProgram([
    (slot) =>
      buildAgentServiceCommand(slot, {
        migrate: noop,
        providers: noopAsync,
        reportLine: noop,
        run: noopAsync,
        t3Pair: noopAsync,
      }),
  ]);
  const leaves: string[][] = [];
  const walk = (cmd: Command, prefix: string[] = []) => {
    if (cmd.commands.length === 0) {
      leaves.push(prefix);
      return;
    }
    for (const sub of cmd.commands) {
      walk(sub, [...prefix, sub.name()]);
    }
  };
  walk(program);
  // `satellite` short-circuits in `main()` before `buildProgram()` and enforces `isPreParseOwnerWrite(rawArgs)`.
  leaves.push(["satellite"]);

  const unguarded = leaves
    .filter((chain) => !isOwnerWriteOf(chain[0] ?? "", chain[1]))
    .map((chain) => chain.join(" "))
    .sort();
  expect(unguarded).toEqual([...AGENT_SAFE_CLI_COMMANDS].sort());

  // Every OWNER_WRITES entry must match at least one registered CLI command/subcommand.
  const missingOwnerWrites = Object.entries(OWNER_WRITES).flatMap(
    ([command, verbs]) =>
      verbs === true
        ? leaves.some((chain) => chain[0] === command)
          ? []
          : [command]
        : verbs.flatMap((verb) =>
            leaves.some((chain) => chain[0] === command && chain[1] === verb)
              ? []
              : [`${command} ${verb}`]
          )
  );
  expect(missingOwnerWrites).toEqual([]);
});
