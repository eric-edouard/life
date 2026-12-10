import { expect, test } from "bun:test";
import { join } from "node:path";
import { LIFE_CODE_DIR } from "../core/paths";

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
