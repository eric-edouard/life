import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import { createComputerScreen } from "@life/server/src/host/windows/setup/setup-computer-screen.js";
import { S } from "@life/server/src/host/windows/setup/setup-state.js";

import { swiftCodeOf } from "./gate-source.test";

// "Finish at your computer" tells him to look for the Life window it draws: its words must be the ones the Mac app, or
// Windows' setup page, shows, so a change there changes the drawing too.

const WINDOW = "apps/ios/Kit/Sources/LifeSettingsMeta/Setup/FinishWindow.swift";
const [onMac = "", onWindows = ""] = swiftCodeOf(
  readFileSync(join(LIFE_CODE_DIR, WINDOW), "utf8")
).split("private static func onWindows");
/** What the phone calls the page's "Add French": it isn't told which language. */
const ADD_LANGUAGE = "Add your language";
const drawnWords = (code: string) => [
  ...code.matchAll(
    /case \.(?<step>\w+)(?: where [^:]+)?:\s*FinishWindow\(title: (?<title>"[^"]+"), button: (?<button>"[^"]+")\)/g
  ),
];

/** The Mac app's sources of each window: its step, and where its answer is worded. */
const APP = "apps/mac/Sources/LifeApp/SetupSteps";
const CORE = "apps/mac/Sources/LifeAppCore";
const MAC_WINDOWS: Record<string, string[]> = {
  backup: [`${APP}/BackupStep.swift`],
  neverSleep: [`${APP}/PowerStep.swift`],
  screen: [
    `${APP}/ComputerScreenStep.swift`,
    `${CORE}/SetupComputerScreen.swift`,
  ],
};

test("each window the phone draws has the words of that Mac window", () => {
  const drawn = drawnWords(onMac);
  // A backup that stopped has its own, and each of the screen's two uses.
  expect(drawn).toHaveLength(Object.keys(MAC_WINDOWS).length + 2);
  expect(new Set(drawn.map((d) => d.groups?.step))).toEqual(
    new Set(Object.keys(MAC_WINDOWS))
  );
  const missing = drawn.flatMap(({ groups }) => {
    const shown = (MAC_WINDOWS[groups?.step ?? ""] ?? [])
      .map((file) =>
        swiftCodeOf(readFileSync(join(LIFE_CODE_DIR, file), "utf8"))
      )
      .join("\n");
    return [groups?.title, groups?.button].filter(
      (words) => words === undefined || !shown.includes(words)
    );
  });
  expect(missing).toEqual([]);
});

test("the page the phone draws for Windows has its setup page's own words", () => {
  const setup = "apps/server/src/host/windows/setup";
  const steps = readFileSync(
    join(LIFE_CODE_DIR, setup, "setup-steps.js"),
    "utf8"
  ).replaceAll(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  const helpers = readFileSync(
    join(LIFE_CODE_DIR, setup, "setup-steps-helpers.js"),
    "utf8"
  ).replaceAll(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, "");
  const index = readFileSync(join(LIFE_CODE_DIR, setup, "index.html"), "utf8");
  const windows = [
    ...onWindows.matchAll(/title: "([^"]+)", button: "([^"]+)"/g),
  ];
  // Two for a backup, and the one that adds text reading.
  expect(windows).toHaveLength(3);
  const backups = windows.filter((window) => window[2] !== ADD_LANGUAGE);
  expect(backups).toHaveLength(2);
  const answers =
    /const backupAnswerOf = [\s\S]*?\n\};/.exec(helpers)?.[0] ?? "";
  for (const [, title, button] of backups) {
    expect(steps).toContain(`<h2 class="q">${title}</h2>`);
    expect(answers).toContain(`return "${button}";`);
  }
  expect(index).toContain(
    `<title>${/let tab = "([^"]+)"/.exec(onWindows)?.[1]}</title>`
  );
});

test("the page the phone draws for text reading is the one Windows shows while his language is missing", () => {
  const drawn = [
    ...onWindows.matchAll(/title: "([^"]+)", button: "([^"]+)"/g),
  ].find((window) => window[2] === ADD_LANGUAGE);
  const unexpected = (): never => {
    throw new Error("Drawing the Windows page must not act");
  };
  const screen = createComputerScreen({
    busy: unexpected,
    command: unexpected,
    draw: unexpected,
    finish: unexpected,
    go: unexpected,
    json: unexpected,
    refresh: unexpected,
    writeSetting: unexpected,
  });
  const before = { ...S };
  try {
    Object.assign(S, {
      screenAdding: "",
      screenAt: 0,
      screenUnread: "fr-FR",
      screenUses: ["find"],
      settings: {},
    });
    expect(screen.page()).toContain(
      `<h2 class="q reach-title">${drawn?.[1]}</h2>`
    );
    expect(screen.answers()).toEqual({ go: "Add French", skip: "Not now" });
    S.screenUnread = "";
    expect(screen.answers().go).toBe("Turn it on");
  } finally {
    Object.assign(S, before);
  }
});

test("Windows opens none of the steps the phone draws no window for", () => {
  // Never sleep has no page there. The screen has one: remembering it can miss its text reading.
  const platform = readFileSync(
    join(
      LIFE_CODE_DIR,
      "apps/server/src/host/platform/host-platform-windows.ts"
    ),
    "utf8"
  );
  const pages =
    /WINDOWS_PAGES = new Set\(\[([^\]]+)\]/.exec(platform)?.[1] ?? "";
  expect(pages).toContain('"backup"');
  expect(pages).toContain('"computer_screen"');
  expect(pages).not.toMatch(/"power"/);
  expect(platform).toContain("asksFullDiskAccess: false");
});
