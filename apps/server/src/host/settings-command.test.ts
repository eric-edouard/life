import { afterEach, expect, spyOn, test } from "bun:test";
import {
  readSettings,
  SETTINGS,
  type Settings,
  writeSettings,
} from "../core/settings";
import { settingsCommand } from "./settings-command";

const BEFORE: Settings = readSettings();
afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
});

test("bun life settings set writes its pairs together (mail's two addresses), resets a key, and refuses the old whole-part write", async () => {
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
    expect(await settingsCommand([...mail, "--said", "mail me"])).toBe(2);
    expect(await settingsCommand([...mail, "--said", "mail me", "--yes"])).toBe(
      0
    );
    expect(readSettings().mail).toEqual({
      from: "life@example.com",
      to: "ada@example.com",
    });
    // Disabling mail (`disable` rule) also needs his "Are you sure?".
    expect(await settingsCommand(["reset", "mail", "--said", "no mail"])).toBe(
      2
    );
    expect(
      await settingsCommand(["reset", "mail", "--said", "no mail", "--yes"])
    ).toBe(0);
    expect(readSettings().mail).toBeUndefined();
    // No `--said`, an odd pair, or setup's old JSON: refused, nothing written.
    expect(await settingsCommand(["set", "reposFolder", "~/Code"])).toBe(2);
    expect(await settingsCommand(["set", "reposFolder", "--said", "x"])).toBe(
      2
    );
    expect(
      await settingsCommand(["set", '{"reposFolder":"~/Code"}', "--setup"])
    ).toBe(2);
    const { mail: _, ...rest } = BEFORE;
    expect(readSettings()).toEqual(rest);
  } finally {
    for (const s of quiet) {
      s.mockRestore();
    }
  }
});

test("settings-setup-allowlist: setup refuses ordinary keys before changing any pair", async () => {
  const quiet = spyOn(console, "error").mockImplementation(() => undefined);
  try {
    expect(
      await settingsCommand(["set", "connector", "false", "--setup"])
    ).toBe(2);
    expect(
      await settingsCommand([
        "set",
        "sources",
        "[]",
        "connector",
        "false",
        "--setup",
      ])
    ).toBe(2);
    expect(readSettings()).toEqual(BEFORE);
  } finally {
    quiet.mockRestore();
  }
});
