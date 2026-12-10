import { expect, test } from "bun:test";
import { join } from "node:path";
import { OWNER_WRITES } from "../core/names";
import { LIFE_CODE_DIR } from "../core/paths";
import { buildProgram, isPreParseOwnerWrite } from "./cli";

test("settings-setup-cli-owner-gates: desk CLI refuses owner writes before parsing or running them", async () => {
  for (const args of [
    ["change-directory-entry", "{}"],
    ["ai", "claude"],
    ["connect"],
    ["voice", "key", "elevenLabsKey"],
    ["voice", "sign-in-chatgpt"],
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
    ["web-address", "pick", "example"],
    ["web-address", "own-domain", "life.example.test"],
    ["setup-languages", '["English"]'],
    ...["set", "reset-all", "undo", "save", "publish"].map((verb) => [
      "design",
      verb,
    ]),
  ]) {
    const child = Bun.spawn(
      [
        process.execPath,
        join(LIFE_CODE_DIR, "apps/server/src/desk/life-entry.ts"),
        ...args,
      ],
      {
        env: { ...process.env, LIFE_DESK_AGENT: "test-agent" },
        stderr: "pipe",
        stdout: "pipe",
      }
    );
    // biome-ignore lint/performance/noAwaitInLoops: bound CLI startup to one process at a time
    const [code, error] = await Promise.all([
      child.exited,
      new Response(child.stderr).text(),
    ]);
    expect(code).toBe(2);
    expect(error).toContain("Life's own agents never write as him");
  }
}, 20_000);

test("setup-languages-cli-refusal: invalid setup input exits cleanly without a crash report", async () => {
  const env = { ...process.env };
  env.LIFE_DESK_AGENT = undefined;
  const child = Bun.spawn(
    [
      process.execPath,
      join(LIFE_CODE_DIR, "apps/server/src/desk/life-entry.ts"),
      "setup-languages",
      '["Bogus"]',
    ],
    { env, stderr: "pipe", stdout: "pipe" }
  );
  const [code, error] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ]);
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
  }
  // Spawn the real CLI for every entry in all 4 forms (bounded concurrency so it stays fast).
  const entry = join(LIFE_CODE_DIR, "apps/server/src/desk/life-entry.ts");
  const env = { ...process.env, LIFE_DESK_AGENT: "test-agent" };
  for (let i = 0; i < forms.length; i += 8) {
    // biome-ignore lint/performance/noAwaitInLoops: bounded concurrency batching
    await Promise.all(
      forms.slice(i, i + 8).map(async (args) => {
        const child = Bun.spawn([process.execPath, entry, ...args], {
          env,
          stderr: "pipe",
          stdout: "pipe",
        });
        const [code, error] = await Promise.all([
          child.exited,
          new Response(child.stderr).text(),
        ]);
        expect(code, args.join(" ")).toBe(2);
        expect(error, args.join(" ")).toContain(
          "Life's own agents never write as him"
        );
      })
    );
  }
  // Authoritative preAction hook also refuses when parseAsync runs directly (bypassing main's pre-parse check).
  const prev = process.env.LIFE_DESK_AGENT;
  process.env.LIFE_DESK_AGENT = "test-agent";
  try {
    await Promise.all(
      [
        ["agents", "change", "{}", "--said", "ok"],
        ["ask", "hello"],
        ["chat-marks", "{}", "--said", "ok"],
        ["instructions", "add", "--text", "be concise", "--said", "ok"],
        ["send-guard", "repos"],
        ["settings", "set", "mail", "true", "--said", "ok"],
        ["settings", "reset", "mail", "--said", "ok"],
        ["settings", "mac-step", "fda"],
      ].map((args) =>
        expect(
          buildProgram().parseAsync(args, { from: "user" })
        ).rejects.toThrow("Life's own agents never write as him")
      )
    );
  } finally {
    if (prev === undefined) {
      process.env.LIFE_DESK_AGENT = undefined;
    } else {
      process.env.LIFE_DESK_AGENT = prev;
    }
  }
}, 30_000);

test("cli-subcommand-usage-exit-2: subcommand usage error exits 2 cleanly", async () => {
  const env = { ...process.env };
  env.LIFE_DESK_AGENT = undefined;
  const child = Bun.spawn(
    [
      process.execPath,
      join(LIFE_CODE_DIR, "apps/server/src/desk/life-entry.ts"),
      "settings",
      "get",
    ],
    { env, stderr: "pipe", stdout: "pipe" }
  );
  const [code, error] = await Promise.all([
    child.exited,
    new Response(child.stderr).text(),
  ]);
  expect(code).toBe(2);
  expect(error).toContain("missing required argument");
});
