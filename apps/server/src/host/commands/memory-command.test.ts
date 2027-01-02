import { expect, test as it, spyOn } from "bun:test";

import * as memoryLock from "../../memory/store/memory-lock";
import { runCli } from "../cli";
import { runCommander } from "./cli-output";
import { buildMemoryCommand } from "./memory-command";

// In-process (rule 13, #3004): the spawned `bun agent-service/life-entry.ts` stalled the check's parallel workers (a zombie child
// spawnSync never reaped); `runCli` is the same command line `main` runs, minus process.exit.
it("unknown command or flag exits 2 with help", async (): Promise<void> => {
  const said: string[] = [];
  const errSpy = spyOn(console, "error").mockImplementation(
    (...parts: unknown[]): void => {
      said.push(parts.join(" "));
    }
  );
  const writeSpy = spyOn(process.stderr, "write").mockImplementation(
    (chunk: string | Uint8Array): boolean => {
      said.push(String(chunk));
      return true;
    }
  );
  try {
    expect(await runCli(["no-such-command"])).toBe(2);
    expect(said.join("")).toContain("change-todo-item");
    expect(said.join("")).toContain("settings");
    said.length = 0;
    expect(await runCli(["memory", "search", "--bogus"])).toBe(2);
    expect(said.join("")).toContain("--bogus");
  } finally {
    errSpy.mockRestore();
    writeSpy.mockRestore();
  }
});

it("subcommand usage errors exit 2 via exitOverride", async (): Promise<void> => {
  const errSpy = spyOn(console, "error").mockImplementation(() => undefined);
  const writeSpy = spyOn(process.stderr, "write").mockReturnValue(true);
  try {
    expect(await runCommander(buildMemoryCommand, ["fetch"])).toBe(2);
    expect(await runCommander(buildMemoryCommand, ["search", "--bogus"])).toBe(
      2
    );
  } finally {
    errSpy.mockRestore();
    writeSpy.mockRestore();
  }
});

it("locked-out memory step exits 1 without printing null", async (): Promise<void> => {
  const lockSpy = spyOn(memoryLock, "nightLocked").mockResolvedValue(null);
  const outSpy = spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    expect(await runCommander(buildMemoryCommand, ["recorded-days"])).toBe(1);
    expect(outSpy).not.toHaveBeenCalled();
  } finally {
    lockSpy.mockRestore();
    outSpy.mockRestore();
  }
});
