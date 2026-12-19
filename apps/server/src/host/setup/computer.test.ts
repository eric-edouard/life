import { describe, expect, spyOn, test } from "bun:test";

import { expectWire } from "../../test-data/connector/wire-fixture";
import { runCommander } from "../commands/cli-output";
import { buildComputerCommand } from "../commands/computer-command";
import {
  computerLineOf,
  freeSpaceOf,
  isCapable,
  LOCAL_LANGUAGES,
  macComputerOf,
} from "../platform/computer-facts";
import {
  effectiveVoiceTranscriberOf,
  isCloudVoiceAuthorized,
  setupLanguageModeOf,
} from "./computer";

test("the line names the Mac, its chip without Apple, its memory and its free space", (): void => {
  expect(
    computerLineOf({
      chip: "Apple M2",
      free: "212 GB",
      memory: "16 GB",
      name: "MacBook Air",
    })
  ).toBe("MacBook Air · M2 · 16 GB · 212 GB free");
  expect(
    computerLineOf({ chip: "Intel Core i7", free: "40 GB", name: "PC" })
  ).toBe("PC · Intel Core i7 · 40 GB free");
});

test("a free space reads as the Finder writes it, GB below 1 TB and one decimal for TB", (): void => {
  expect(freeSpaceOf(212 * 1e9)).toBe("212 GB");
  expect(freeSpaceOf(1.8 * 1e12)).toBe("1.8 TB");
});

test("only an Apple chip, macOS 14 and 16 GB of memory can hear his voice", (): void => {
  const apple = { chip: "Apple M2", gigabytes: 16, macosMajor: 14 };
  expect(isCapable(apple)).toBe(true);
  expect(isCapable({ ...apple, chip: "Intel Core i7" })).toBe(false);
  expect(isCapable({ ...apple, macosMajor: 13 })).toBe(false);
  expect(isCapable({ ...apple, gigabytes: 8 })).toBe(false);
  expect(LOCAL_LANGUAGES).toContain("English");
  expect(LOCAL_LANGUAGES).not.toContain("Thai");
});

test("a Mac's `life computer` answer, as Life.app decodes it (its LifeAppWireTests read this fixture)", (): void => {
  expectWire(
    "life_computer",
    macComputerOf(
      {
        chip_type: "Apple M2",
        machine_name: "MacBook Air",
        physical_memory: "16 GB",
      },
      true,
      "212 GB"
    )
  );
});

test("setup-language-mode-server-authority: setup names follow six-language local vs hybrid on capable and mai on incapable", (): void => {
  expect(setupLanguageModeOf(["English", "French"], true)).toBe("local");
  expect(setupLanguageModeOf([], true)).toBe("local");
  for (const names of [
    ["English", "Thai"],
    ["Thai"],
    ["Other"],
    ["English", "Other"],
    ["Japanese"],
    ["Unknown"],
  ]) {
    expect(setupLanguageModeOf(names, true)).toBe("hybrid");
  }
  expect(setupLanguageModeOf(["English"], false)).toBe("mai");
  expect(setupLanguageModeOf(["Other"], false)).toBe("mai");
  expect(setupLanguageModeOf([], false)).toBe("mai");
});

describe("effectiveVoiceTranscriberOf", (): void => {
  test("grants cloud only on explicit hybrid (capable) or mai, never unset or incapable hybrid", (): void => {
    const cases = [
      [undefined, true, "local", false],
      [undefined, false, "local", false],
      ["local", true, "local", false],
      ["local", false, "local", false],
      ["hybrid", true, "hybrid", true],
      ["hybrid", false, "local", false],
      ["mai", false, "mai", true],
      ["mai", true, "mai", true],
    ] as const;
    expect(
      cases.map(([mode, capable]) => [
        effectiveVoiceTranscriberOf(mode, capable),
        isCloudVoiceAuthorized(mode, capable),
      ])
    ).toStrictEqual(cases.map(([, , expected, cloud]) => [expected, cloud]));
  });
});

test("setup-language-mode-server-authority: the lightweight CLI takes names and the capability already read", async (): Promise<void> => {
  const output = spyOn(console, "log").mockImplementation(() => undefined);
  try {
    expect(
      await runCommander(buildComputerCommand, [
        "--languages",
        '["English","Thai"]',
        "--capable",
        "true",
      ])
    ).toBe(0);
    expect(output).toHaveBeenLastCalledWith('"hybrid"');
    expect(
      await runCommander(buildComputerCommand, [
        "--languages",
        '["Other"]',
        "--capable",
        "true",
      ])
    ).toBe(0);
    expect(output).toHaveBeenLastCalledWith('"hybrid"');
    expect(
      await runCommander(buildComputerCommand, [
        "--languages",
        '["English"]',
        "--capable",
        "false",
      ])
    ).toBe(0);
    expect(output).toHaveBeenLastCalledWith('"mai"');
  } finally {
    output.mockRestore();
  }
});
