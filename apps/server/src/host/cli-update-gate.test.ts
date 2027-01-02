import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { Command } from "commander";

import { LIFE_STATE_DIR } from "../core/paths";
import { buildProgram, runCli } from "./cli";

const folder = join(LIFE_STATE_DIR, "host-update");
const version = process.env.LIFE_VERSION;
const id = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

beforeEach(() => {
  process.env.LIFE_VERSION = "0.15.0";
  mkdirSync(join(folder, id), { recursive: true });
  writeFileSync(
    join(folder, "transaction.json"),
    JSON.stringify({
      id,
      phase: "preflight",
      recoveryProtocol: 2,
      shape: "a",
      target: "0.15.0",
      targetShape: "b",
    })
  );
});

afterEach(() => {
  rmSync(folder, { force: true, recursive: true });
  if (version === undefined) {
    delete process.env.LIFE_VERSION;
  } else {
    process.env.LIFE_VERSION = version;
  }
});

/** Runs `args` with every command's own work replaced: whether the gate let it through. */
async function isLetThrough(args: string[]): Promise<boolean> {
  let ran = false;
  const program = buildProgram([
    () => {
      const service = new Command("agent-service");
      service.command("migrate");
      service.command("start");
      return service;
    },
  ]);
  let command: Command | undefined = program;
  for (const name of args) {
    command = command?.commands.find((sub) => sub.name() === name);
  }
  command?.action(() => {
    ran = true;
  });
  await program.parseAsync(args, { from: "user" }).catch(() => undefined);
  return ran;
}

test("before the write boundary, only what leads an update there runs", async () => {
  for (const args of [
    ["supervise"],
    ["app"],
    ["admit"],
    ["gateway"],
    ["agent-service", "migrate"],
  ]) {
    expect([args, await isLetThrough(args)]).toEqual([args, true]);
  }
  for (const args of [["watch"], ["validate"], ["agent-service", "start"]]) {
    expect([args, await isLetThrough(args)]).toEqual([args, false]);
  }
  const chunks: string[] = [];
  const said = spyOn(process.stderr, "write").mockImplementation((chunk) => {
    chunks.push(String(chunk));
    return true;
  });
  try {
    // launchd starts the voice server by itself; importing recordings opens the same database.
    expect(await runCli(["voice", "run", "server"])).toBe(2);
    expect(await runCli(["voice", "import", "/tmp/none"])).toBe(2);
    expect(chunks.join(" ")).toContain("an update is starting");
  } finally {
    said.mockRestore();
  }
});

test("after the write boundary, or once the update is over, every command runs", async () => {
  writeFileSync(join(folder, id, "write-boundary.ack"), JSON.stringify(id));
  expect(await isLetThrough(["validate"])).toBe(true);
  rmSync(folder, { force: true, recursive: true });
  expect(await isLetThrough(["validate"])).toBe(true);
});
