import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCommander } from "./cli-output";
import { buildMemoryCommand } from "./memory-command";

test("unknown command or flag exits 2 with help and no crash log", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-cli-"));
  const cli = join(import.meta.dir, "../../desk/life-entry.ts");
  const env = { ...process.env, LIFE_OWNER_DATA_DIR: dir, LIFE_STATE_DIR: dir };
  try {
    const unknown = Bun.spawnSync(["bun", cli, "no-such-command"], { env });
    expect(unknown.exitCode).toBe(2);
    expect(unknown.stderr.toString()).toContain("change-todo-item");
    expect(unknown.stderr.toString()).toContain("settings");

    const badFlag = Bun.spawnSync(["bun", cli, "memory", "search", "--bogus"], {
      env,
    });
    expect(badFlag.exitCode).toBe(2);
    expect(badFlag.stderr.toString()).toContain("--bogus");
    expect(existsSync(join(dir, "log"))).toBe(false);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("subcommand usage errors exit 2 via exitOverride", async () => {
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
