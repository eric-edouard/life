import { expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "../core/paths";
import { OWNER_WRITES } from "../core/write-allowlists";
import { buildProgram, isPreParseOwnerWrite, runCli } from "./cli";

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
    ["ai", "claude"],
    ["voice", "owner-confirm", "{}"],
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
  // One real CLI spawn proves the entrypoint wiring end to end.
  const child = Bun.spawn(
    [
      process.execPath,
      join(LIFE_CODE_DIR, "apps/server/src/agent-service/life-entry.ts"),
      "change-directory-entry",
      "{}",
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
        ["ask", "hello"],
        ["chat-marks", "{}", "--said", "ok"],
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
      ].map((args) =>
        expect(
          buildProgram().parseAsync(args, { from: "user" })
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
  const output = spyOn(console, "log").mockImplementation(() => {});
  try {
    const { code } = await runInProcess(["settings", "setup-report", "status"]);
    expect(code).toBe(0);
    expect(output).toHaveBeenCalledWith('"off"');
  } finally {
    output.mockRestore();
  }
});
