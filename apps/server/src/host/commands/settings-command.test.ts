import { afterEach, expect, test as it, spyOn } from "bun:test";
import type { Settings } from "../../core/settings";
import { readSettings, SETTINGS, writeSettings } from "../../core/settings";
import { runCommander } from "./cli-output";
import { buildSettingsCommand } from "./settings-command";

const BEFORE: Settings = readSettings();
afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
});

it("bun life settings set writes its pairs together (mail's two addresses), resets a key, and refuses the old whole-part write", async (): Promise<void> => {
  const run = (args: string[]): Promise<number> =>
    runCommander(buildSettingsCommand, args);
  const quiet = [spyOn(console, "log"), spyOn(console, "error")];
  for (const s of quiet) {
    s.mockImplementation(() => undefined);
  }
  try {
    const mail = [
      "set",
      "mail",
      JSON.stringify({ from: "life@example.com", to: "ada@example.com" }),
    ];
    // Widening what leaves the Mac needs his "Are you sure?".
    expect(await run([...mail, "--said", "mail me"])).toBe(2);
    expect(await run([...mail, "--said", "mail me", "--yes"])).toBe(0);
    expect(readSettings().mail).toStrictEqual({
      from: "life@example.com",
      to: "ada@example.com",
    });
    // Disabling mail (`disable` rule) also needs his "Are you sure?".
    expect(await run(["reset", "mail", "--said", "no mail"])).toBe(2);
    expect(await run(["reset", "mail", "--said", "no mail", "--yes"])).toBe(0);
    expect(readSettings().mail).toBeUndefined();
    // No `--said`, an odd pair, or setup's old JSON: refused, nothing written.
    expect(await run(["set", "reposFolder", "~/Code"])).toBe(2);
    expect(await run(["set", "reposFolder", "--said", "x"])).toBe(2);
    expect(await run(["set", '{"reposFolder":"~/Code"}', "--setup"])).toBe(2);
    const { mail: _, ...rest } = BEFORE;
    expect(readSettings()).toStrictEqual(rest);
  } finally {
    for (const s of quiet) {
      s.mockRestore();
    }
  }
});

it("settings-setup-allowlist: setup refuses ordinary keys before changing any pair", async (): Promise<void> => {
  const run = (args: string[]): Promise<number> =>
    runCommander(buildSettingsCommand, args);
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(await run(["set", "connector", "false", "--setup"])).toBe(2);
    expect(
      await run(["set", "sources", "[]", "connector", "false", "--setup"])
    ).toBe(2);
    expect(readSettings()).toStrictEqual(BEFORE);
  } finally {
    quiet.mockRestore();
  }
});
