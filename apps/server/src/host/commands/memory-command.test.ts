import { expect, test as it } from "bun:test";

import { runCli } from "../cli";
import { runCommander } from "./cli-output";
import { buildMemoryCommand } from "./memory-command";

// In-process (rule 13, #3004): the spawned `bun agent-service/life-entry.ts` stalled the check's parallel workers (a zombie child
// spawnSync never reaped); `runCli` is the same command line `main` runs, minus process.exit.
it("unknown command or flag exits 2 with help", async (): Promise<void> => {
  const said: string[] = [];
  const origErr = console.error;
  const origWrite = process.stderr.write.bind(process.stderr);
  console.error = (...parts: unknown[]) => said.push(parts.join(" "));
  process.stderr.write = ((chunk: string | Uint8Array) => {
    said.push(String(chunk));
    return true;
  }) as typeof process.stderr.write;
  try {
    expect(await runCli(["no-such-command"])).toBe(2);
    expect(said.join("")).toContain("change-todo-item");
    expect(said.join("")).toContain("settings");
    said.length = 0;
    expect(await runCli(["memory", "search", "--bogus"])).toBe(2);
    expect(said.join("")).toContain("--bogus");
  } finally {
    console.error = origErr;
    process.stderr.write = origWrite;
  }
});

it("subcommand usage errors exit 2 via exitOverride", async (): Promise<void> => {
  const origErr = console.error;
  const origWrite = process.stderr.write.bind(process.stderr);
  console.error = () => undefined;
  process.stderr.write = (() => true) as typeof process.stderr.write;
  try {
    expect(await runCommander(buildMemoryCommand, ["fetch"])).toBe(2);
    expect(await runCommander(buildMemoryCommand, ["search", "--bogus"])).toBe(
      2
    );
  } finally {
    console.error = origErr;
    process.stderr.write = origWrite;
  }
});
