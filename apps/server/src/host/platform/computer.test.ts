import { describe, expect, spyOn, test } from "bun:test";

import { expectWire } from "../../test-data/connector/wire-fixture";
import { runCommander } from "../commands/cli-output";
import { buildComputerCommand } from "../commands/computer-command";
import {
  effectiveVoiceTranscriberOf,
  isCloudVoiceAuthorized,
  setupLanguageModeOf,
  setupLanguageNamesOf,
} from "./computer";
import {
  computerLineOf,
  computerShapeOf,
  freeSpaceOf,
  hostComputerOf,
  isCapable,
  LOCAL_LANGUAGES,
  macComputerOf,
} from "./computer-facts";
import {
  readHostComputerOnWindows,
  readWindowsDisplayName,
  trustedDisplayNameOf,
  windowsHostComputerOf,
} from "./computer-windows";

test("setup-languages-again: saved languages read as setup's own pills, one without a pill as Other", () => {
  expect(setupLanguageNamesOf(["en", "pt-BR", "sw", "fi"])).toEqual([
    "English",
    "Portuguese",
    "Other",
  ]);
  expect(setupLanguageNamesOf([])).toEqual([]);
});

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

test("hostComputerOf detects Mac mini and whether a display is attached", (): void => {
  expect(computerShapeOf("Mac mini")).toBe("mini");
  expect(computerShapeOf("iMac")).toBe("mini");
  expect(computerShapeOf("Mac Studio")).toBe("mini");
  expect(computerShapeOf("Mac Pro")).toBe("mini");
  expect(computerShapeOf("MacBook Pro")).toBe("laptop");
  expect(computerShapeOf(undefined)).toBe("laptop");
  expect(hostComputerOf({ machine_name: "MacBook Air" }, [])).toEqual({
    shape: "laptop",
  });
  expect(
    hostComputerOf({ machine_name: "Mac mini" }, [
      { spdisplays_ndrvs: [{ _name: "Studio Display" }] },
    ])
  ).toEqual({ hasScreen: true, shape: "mini" });
  expect(
    hostComputerOf({ machine_name: "Mac mini" }, [{ spdisplays_ndrvs: [] }])
  ).toEqual({ hasScreen: false, shape: "mini" });
  expect(hostComputerOf({ machine_name: "Mac mini" })).toEqual({
    shape: "mini",
  });
});

test("Windows host computer shape maps no-battery to desktop (mini) and battery or unknown to laptop", async (): Promise<void> => {
  expect(windowsHostComputerOf(128)).toEqual({ shape: "mini" });
  expect(windowsHostComputerOf(1)).toEqual({ shape: "laptop" });
  expect(windowsHostComputerOf(9)).toEqual({ shape: "laptop" });
  expect(windowsHostComputerOf(255)).toEqual({ shape: "laptop" });
  expect(windowsHostComputerOf(null)).toEqual({ shape: "laptop" });
  expect(windowsHostComputerOf(undefined)).toEqual({ shape: "laptop" });

  expect(
    await readHostComputerOnWindows(() => ({ getBatteryFlag: () => 128 }))
  ).toEqual({ shape: "mini" });
  expect(
    await readHostComputerOnWindows(() => ({ getBatteryFlag: () => 8 }))
  ).toEqual({ shape: "laptop" });
  expect(
    await readHostComputerOnWindows(() => ({ getBatteryFlag: () => null }))
  ).toEqual({ shape: "laptop" });
  expect(
    await readHostComputerOnWindows(() => {
      throw new Error("no kernel32.dll");
    })
  ).toEqual({ shape: "laptop" });
  expect(["laptop", "mini"]).toContain(
    (await readHostComputerOnWindows()).shape
  );
});

test("a Mac's `life computer` answer, as Life.app decodes it (its LifeAppWireTests read this fixture)", (): void => {
  const answer = macComputerOf(
    {
      chip_type: "Apple M2",
      machine_name: "MacBook Air",
      physical_memory: "16 GB",
    },
    true,
    "212 GB"
  );
  expect(answer.capable).toBe(true);
  expectWire("life_computer", answer);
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
    ).toStrictEqual(cases.map((row) => [row[2], row[3]]));
  });
});

test("setup-language-mode-server-authority: the lightweight CLI takes names and the capability already read", async (): Promise<void> => {
  const output = spyOn(process.stdout, "write").mockReturnValue(true);
  try {
    expect(
      await runCommander(buildComputerCommand, [
        "--languages",
        '["English","Thai"]',
        "--capable",
        "true",
      ])
    ).toBe(0);
    expect(output).toHaveBeenLastCalledWith('"hybrid"\n');
    expect(
      await runCommander(buildComputerCommand, [
        "--languages",
        '["Other"]',
        "--capable",
        "true",
      ])
    ).toBe(0);
    expect(output).toHaveBeenLastCalledWith('"hybrid"\n');
    expect(
      await runCommander(buildComputerCommand, [
        "--languages",
        '["English"]',
        "--capable",
        "false",
      ])
    ).toBe(0);
    expect(output).toHaveBeenLastCalledWith('"mai"\n');
  } finally {
    output.mockRestore();
  }
});

describe("Windows local display-name suggestion", () => {
  test("trustedDisplayNameOf accepts human local, domain, and non-Latin names and rejects raw machine/account identifiers", () => {
    const ctx = {
      hostname: "DESKTOP-9K2M4AB",
      profileDirName: "jsmith",
      username: "jsmith",
    };
    expect(trustedDisplayNameOf("Sam Rivera", ctx)).toBe("Sam Rivera");
    expect(trustedDisplayNameOf("  Élodie   Moreau  ", ctx)).toBe(
      "Élodie Moreau"
    );
    expect(trustedDisplayNameOf("田中 太郎", ctx)).toBe("田中 太郎");
    expect(trustedDisplayNameOf("สมชาย ใจดี", ctx)).toBe("สมชาย ใจดี");
    expect(trustedDisplayNameOf("محمد علي", ctx)).toBe("محمد علي");

    for (const untrusted of [
      "",
      "   ",
      undefined,
      null,
      "DESKTOP-9K2M4AB",
      "desktop-9k2m4ab",
      "LAPTOP-A1B2C3D4",
      "jsmith",
      "JSMITH",
      "CORP\\jsmith",
      "sam@example.com",
      "S-1-5-21-3623811015-3361044348-30300820-1013",
      "{12345678-1234-1234-1234-1234567890ab}",
      "Administrator",
      "DefaultAccount",
      "Guest",
      "user",
      "owner",
      "12345",
      "Sam\u0007Rivera",
    ]) {
      expect(trustedDisplayNameOf(untrusted, ctx)).toBeUndefined();
    }
  });

  test("readWindowsDisplayName sanitizes command output and handles failures cleanly", async () => {
    const ctx = {
      hostname: "DESKTOP-9K2M4AB",
      profileDirName: "samr",
      username: "samr",
    };
    expect(
      await readWindowsDisplayName(
        () => Promise.resolve({ code: 0, stdout: "Sam Rivera\r\n" }),
        ctx
      )
    ).toBe("Sam Rivera");
    expect(
      await readWindowsDisplayName(
        () => Promise.resolve({ code: 0, stdout: "DESKTOP-9K2M4AB\r\n" }),
        ctx
      )
    ).toBeUndefined();
    expect(
      await readWindowsDisplayName(
        () => Promise.resolve({ code: 1, stdout: "Sam Rivera" }),
        ctx
      )
    ).toBeUndefined();
    expect(
      await readWindowsDisplayName(
        () => Promise.reject(new Error("powershell missing")),
        ctx
      )
    ).toBeUndefined();
  });
});
