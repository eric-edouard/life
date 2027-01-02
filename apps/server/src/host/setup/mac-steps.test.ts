import { describe, expect, it, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HOUR } from "../../core/clock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME, isMac } from "../../core/platform";
import {
  readSettings,
  SETTINGS,
  Settings,
  writeSettings,
} from "../../core/settings";
import { ACCESS_STATUSES } from "../../memory/asks/access";
import { photosSource } from "../../sources/photos/photos";
import {
  FIXED_MAC_STEPS,
  MAC_STEP_WORDS,
  SETUP_CATALOG,
} from "../../wire/settings/mac-step-catalog";
import { openSetupOf } from "../platform/host-platform-mac";
import * as macAccess from "../platform/mac-access";
import { computerScreenStepOf, readSetupSteps } from "../status/setup-steps";
import {
  macStepStatusOf,
  macStepsOf,
  openMacSetupStep,
  readMacStepStatuses,
  transcriptionStepStatus,
} from "./mac-steps";
import { readSettingsView } from "./settings-view";

// Mac steps: the closed list, and "Waiting for your computer" from the moment one opens until its status changes.

test("every Mac step has its words and a pane to open, and each network has an installation step", () => {
  const steps = macStepsOf();
  const ids = steps.map((s) => s.id);
  for (const expected of ["ai", "google", "pair", "network:whatsapp"]) {
    expect(ids).toContain(expected);
  }
  for (const s of steps) {
    expect([s.id, s.label.length > 0, Boolean(s.page ?? s.permission)]).toEqual(
      [s.id, true, true]
    );
  }
  expect(Object.keys(MAC_STEP_WORDS.statuses).toSorted()).toEqual([
    "broken",
    "done",
    "needed",
    "unknown",
    "waiting",
  ]);
  expect(FIXED_MAC_STEPS.find((s) => s.id === "ai")?.page).toBe("ai");
  expect(FIXED_MAC_STEPS.find((s) => s.id === "unlock")?.page).toBe("unlock");
  expect(
    FIXED_MAC_STEPS.find((s) => s.id === "permission:reminders")?.permission
  ).toBe("reminders");
  expect(SETUP_CATALOG.firstRunPages).toContain("permissions");
  expect(SETUP_CATALOG.outsidePages).toContain("permissions");
  expect(openSetupOf("permissions", undefined, "accessibility")).toEqual([
    "open",
    "life-setup://permissions?row=accessibility",
  ]);
});

test("send recovery opens only the Automation pane on a Mac, with no global grant status", async () => {
  const id = "permission:automation";
  const opened: string[] = [];
  expect(macStepsOf().some((s) => s.id === id)).toBe(false);
  const result = openMacSetupStep(
    id,
    undefined,
    () => Promise.reject(new Error("unexpected setup prompt")),
    (check) => {
      opened.push(check);
      return Promise.resolve();
    }
  );
  const outcome = await result.catch((e: unknown) => {
    if (e instanceof Error && e.message.includes('open "Set up Life…"')) {
      return null;
    }
    throw e;
  });
  expect(outcome).toEqual(isMac ? { id, status: "unknown" } : null);
  expect(opened).toEqual(isMac ? ["automation"] : []);
});

test("agent accounts is a step only while agents are on: before, there is nothing to set up", () => {
  const before = readSettings();
  try {
    writeSettings(SETTINGS, { ...before, agentService: { off: true } });
    expect(macStepsOf().some((s) => s.id === "agents")).toBe(false);
    writeSettings(SETTINGS, { ...before, agentService: {} });
    // The phone names it as the computer's page is named.
    expect(macStepsOf().find((s) => s.id === "agents")?.label).toBe(
      "AI accounts"
    );
  } finally {
    writeSettings(SETTINGS, before);
  }
});

test("a Mac step opened reads waiting until its status changes, an hour at most; a step off the list is refused", async () => {
  const opened: string[] = [];
  const open = (s: { id: string }) => {
    opened.push(s.id);
    return Promise.resolve();
  };
  const now = Date.parse("2026-12-09T10:00:00Z");
  const pair = macStepsOf().find((s) => s.id === "pair");
  if (!pair) {
    throw new Error("no pair step");
  }
  expect((await readMacStepStatuses([pair], now)).get("pair")).toBe("needed");
  expect(await openMacSetupStep("pair", now, open)).toEqual({
    id: "pair",
    status: "waiting",
  });
  expect(opened).toEqual(["pair"]);
  expect(
    (await readMacStepStatuses([pair], now + 5 * 60_000)).get("pair")
  ).toBe("waiting");
  expect((await readMacStepStatuses([pair], now + HOUR)).get("pair")).toBe(
    "needed"
  );
  for (const id of ["password", "network:retired"]) {
    await expect(openMacSetupStep(id, now, open)).rejects.toThrow(
      'On the computer, open "Set up Life…" from Life\'s menu'
    );
  }
  expect(opened).toEqual(["pair"]);
});

test("a step just opened reads waiting in Settings at once, never the status kept from before the tap", async () => {
  const readPair = async () =>
    (await readSettingsView({ section: "devicesAndPairing" })).macSteps?.find(
      (s) => s.id === "pair"
    )?.status;
  try {
    expect(await readPair()).toBe("needed");
    await openMacSetupStep("pair", undefined, () => Promise.resolve());
    expect(await readPair()).toBe("waiting");
  } finally {
    rmSync(join(LIFE_STATE_DIR, "mac-steps-opened.json"), { force: true });
  }
});

test("a permission nothing needs yet still opens and waits, as macOS has not allowed it", async () => {
  const step = macStepsOf().find((s) => s.permission === "screen_recording");
  if (!step) {
    throw new Error("no screen recording step");
  }
  expect((await readMacStepStatuses([step])).get(step.id)).toBe("done");
  try {
    expect(
      await openMacSetupStep(step.id, undefined, () => Promise.resolve())
    ).toEqual({ id: step.id, status: "waiting" });
  } finally {
    rmSync(join(LIFE_STATE_DIR, "mac-steps-opened.json"), { force: true });
  }
});

test("an integration in connecting or working counts as a done Mac step", () => {
  expect(macStepStatusOf({ state: "working" })).toBe("done");
  expect(macStepStatusOf({ state: "connecting" })).toBe("done");
  expect(macStepStatusOf({ state: "broken" })).toBe("broken");
  expect(macStepStatusOf({ state: "waiting_on_user" })).toBe("needed");
  expect(macStepStatusOf({ state: "off" })).toBe("needed");
  expect(macStepStatusOf(undefined)).toBe("needed");
});

test("Messaging only offers desktop setup for missing keys or an uninstalled bridge", async () => {
  const steps = macStepsOf().filter((step) => step.page === "messaging");
  const statuses = await readMacStepStatuses(
    steps,
    undefined,
    undefined,
    () =>
      Promise.resolve([
        {
          id: "network:line",
          state: "waiting_on_user",
          canReconnectFromPhone: true,
          needsSignIn: true,
        },
        { id: "network:telegram", state: "waiting_on_user", needsSignIn: true },
        { id: "network:messenger", state: "working" },
        { id: "network:instagram", state: "broken" },
        { id: "network:linkedin", state: "off" },
        {
          id: "network:whatsapp",
          state: "working",
          canReconnectFromPhone: true,
        },
      ]),
    (name) => name !== "linkedin"
  );
  expect(Object.fromEntries(statuses)).toStrictEqual({
    "network:telegram": "needed",
    "network:linkedin": "needed",
  });
});

test("saved history alone does not count as a WhatsApp link", async () => {
  const steps = macStepsOf().filter((step) => step.id === "network:whatsapp");
  const statuses = await readMacStepStatuses(
    steps,
    undefined,
    undefined,
    () => Promise.resolve([{ id: "network:whatsapp", state: "working" }]),
    () => false
  );
  expect(statuses.get("network:whatsapp")).toBe("needed");
});

test("going without a backup is settled: never asked again, while one never answered still is", async () => {
  const steps = macStepsOf().filter((step) => step.id === "backup");
  const statusOf = async (settings: object) =>
    (
      await readMacStepStatuses(
        steps,
        Date.parse("2026-12-09T10:00:00Z"),
        Settings.parse(settings)
      )
    ).get("backup");
  expect(await statusOf({ backup: { off: true } })).toBe("done");
  expect(await statusOf({})).toBe("needed");
});

test("the memory's AI was never set up until Life learned something; after that, signed out, it stopped working", async () => {
  const steps = macStepsOf().filter((step) => step.id === "ai");
  const statusOf = async (
    state: "waiting_on_user" | "working",
    hasLearned: boolean
  ) =>
    (
      await readMacStepStatuses(
        steps,
        Date.parse("2026-12-09T10:00:00Z"),
        Settings.parse({}),
        () => Promise.resolve([{ id: "ai", state }]),
        undefined,
        () => hasLearned
      )
    ).get("ai");
  expect(await statusOf("waiting_on_user", false)).toBe("needed");
  expect(await statusOf("waiting_on_user", true)).toBe("broken");
  expect(await statusOf("working", true)).toBe("done");
});

test("mac-steps-unread: an AI or Google check that could not answer is unknown, never done, needed or broken", async () => {
  const steps = macStepsOf().filter((s) => ["ai", "google"].includes(s.id));
  const read = async (row: { isUnread?: true }, now?: number) =>
    Object.fromEntries(
      await readMacStepStatuses(
        steps,
        now,
        Settings.parse({}),
        () =>
          Promise.resolve(
            steps.map(({ id }) => ({
              id,
              state: "connecting" as const,
              ...row,
            }))
          ),
        undefined,
        () => true
      )
    );
  expect(await read({ isUnread: true })).toEqual({
    ai: "unknown",
    google: "unknown",
  });
  expect(await read({})).toEqual({ ai: "done", google: "done" });

  // Opened on his computer, an unread check is no change: it still waits, until an answer or the hour.
  const now = Date.parse("2026-12-09T10:00:00Z");
  const file = join(LIFE_STATE_DIR, "mac-steps-opened.json");
  try {
    writeFileSync(
      file,
      JSON.stringify({
        ai: { at: now, was: "needed" },
        google: { at: now, was: "done" },
      })
    );
    expect(await read({ isUnread: true }, now)).toEqual({
      ai: "waiting",
      google: "unknown",
    });
    expect((await read({}, now)).ai).toBe("done");
    expect((await read({ isUnread: true }, now + HOUR)).ai).toBe("unknown");
  } finally {
    rmSync(file, { force: true });
  }
});

test("a computer he lets sleep has no Never sleep setup left", async () => {
  const statuses = await readMacStepStatuses(
    macStepsOf().filter((step) => step.id === "power"),
    Date.parse("2026-12-09T10:00:00Z"),
    Settings.parse({ host: { neverSleep: false } })
  );
  expect(statuses.get("power")).toBe("done");
});

test("a paused backup remains set up without reading its password", async () => {
  const steps = macStepsOf().filter((step) => step.id === "backup");
  const statuses = await readMacStepStatuses(
    steps,
    Date.parse("2026-12-09T10:00:00Z"),
    Settings.parse({
      backup: {
        off: true,
        password: "exit 99",
        repository: "/missing/paused-backup",
      },
    })
  );
  expect(statuses.get("backup")).toBe("done");
});

test("mac-steps-shared-facts: a stopped backup and an address nobody set stand the same here and among the setup steps", async () => {
  const before = readSettings(SETTINGS);
  const status = join(LIFE_STATE_DIR, "backup.json");
  const both = async () => {
    const mac = await readMacStepStatuses(
      macStepsOf().filter((s) => ["backup", "reach"].includes(s.id)),
      Date.parse("2026-12-09T10:00:00Z")
    );
    const steps = await readSetupSteps(new Date("2026-12-09T10:00:00Z"));
    return ["backup", "reach"].map((id) => {
      const step = steps.find((s) => s.id === id);
      return [mac.get(id), step?.state, step?.reason?.includes("plug it in")];
    });
  };
  try {
    writeSettings(SETTINGS, {
      ...before,
      backup: { password: "echo made-up", repository: "/missing/drive" },
      connector: { off: true },
    });
    // The drive is unplugged: its password still reads.
    writeFileSync(
      status,
      JSON.stringify({
        error: "restic cat config: stat /missing/drive: no such file",
        okAt: "2026-12-08T03:00:00Z",
      })
    );
    expect(await both()).toEqual([
      ["broken", "broken", true],
      ["needed", "needed", undefined],
    ]);
    rmSync(status);
    writeSettings(SETTINGS, {
      ...before,
      backup: { password: "echo made-up", repository: "/missing/drive" },
      connector: { origin: "https://life.example.com" },
    });
    expect(await both()).toEqual([
      ["done", "done", undefined],
      ["done", "done", undefined],
    ]);
  } finally {
    rmSync(status, { force: true });
    writeSettings(SETTINGS, before);
  }
});

describe("transcription Mac step", () => {
  it("setup-speech-readiness: requires voice in sources and an existing key cannot stand in for authorization", (): void => {
    const prev = Bun.env.OPENROUTER_API_KEY;
    try {
      Bun.env.OPENROUTER_API_KEY = "sk-or-test";
      for (const transcriber of [undefined, "local", "hybrid"] as const) {
        // Without "voice" in sources, even a capable Mac is needed.
        const withoutVoice = Settings.parse({ voice: { transcriber } });
        expect(
          transcriptionStepStatus(withoutVoice, true, {
            hasLanguages: false,
            windows: false,
          })
        ).toBe("needed");
        // With "voice" in sources: incapable host is always needed; capable Mac local works with empty languages.
        const withVoice = Settings.parse({
          sources: ["voice"],
          voice: { transcriber },
        });
        expect(
          transcriptionStepStatus(withVoice, false, {
            hasLanguages: true,
            windows: false,
          })
        ).toBe("needed");
        expect(
          transcriptionStepStatus(withVoice, true, {
            hasLanguages: false,
            windows: false,
          })
        ).toBe(transcriber === "hybrid" ? "needed" : "done");
      }
    } finally {
      Bun.env.OPENROUTER_API_KEY = prev;
    }
  });
  it("hybrid and Windows local require languages in truth, while capable-Mac local works without them", (): void => {
    const prev = Bun.env.OPENROUTER_API_KEY;
    try {
      Bun.env.OPENROUTER_API_KEY = "";
      expect(
        transcriptionStepStatus(
          Settings.parse({
            sources: ["voice"],
            voice: { transcriber: "hybrid" },
          }),
          true,
          { hasLanguages: true, windows: false }
        )
      ).toBe("needed");
      Bun.env.OPENROUTER_API_KEY = "sk-or-test";
      expect(
        transcriptionStepStatus(
          Settings.parse({
            sources: ["voice"],
            voice: { transcriber: "hybrid" },
          }),
          true,
          { hasLanguages: false, windows: false }
        )
      ).toBe("needed");
      expect(
        transcriptionStepStatus(
          Settings.parse({
            sources: ["voice"],
            voice: { transcriber: "hybrid" },
          }),
          true,
          { hasLanguages: true, windows: false }
        )
      ).toBe("done");
      // Capable Mac with seeded local voice is done even with zero languages written to truth/.
      expect(
        transcriptionStepStatus(
          Settings.parse({
            sources: ["voice"],
            voice: { transcriber: "local" },
          }),
          true,
          { hasLanguages: false, windows: false }
        )
      ).toBe("done");
      // Windows requires explicit languages even when local speech is installed.
      expect(
        transcriptionStepStatus(
          Settings.parse({
            sources: ["voice"],
            voice: { transcriber: "local" },
          }),
          true,
          { hasLanguages: false, windows: true }
        )
      ).toBe("needed");
      expect(
        transcriptionStepStatus(
          Settings.parse({
            sources: ["voice"],
            voice: { transcriber: "local" },
          }),
          true,
          { hasLanguages: true, windows: true }
        )
      ).toBe("done");
    } finally {
      Bun.env.OPENROUTER_API_KEY = prev;
    }
  });
  test("replaces retired elevenlabs step and reflects OpenRouter key and languages", () => {
    const step = macStepsOf().find((s) => s.id === "transcription");
    const prev = Bun.env.OPENROUTER_API_KEY;
    const mai = Settings.parse({
      sources: ["voice"],
      voice: { transcriber: "mai" },
    });
    try {
      Bun.env.OPENROUTER_API_KEY = "";
      expect(
        transcriptionStepStatus(mai, false, {
          hasLanguages: true,
          windows: false,
        })
      ).toBe("needed");
      Bun.env.OPENROUTER_API_KEY = "sk-or-test";
      expect(
        transcriptionStepStatus(mai, false, {
          hasLanguages: false,
          windows: false,
        })
      ).toBe("needed");
      expect(
        transcriptionStepStatus(mai, false, {
          hasLanguages: true,
          windows: false,
        })
      ).toBe("done");
      expect([
        macStepsOf().some((s) => s.id === "elevenlabs"),
        step?.page,
      ]).toEqual([false, "langs"]);
    } finally {
      Bun.env.OPENROUTER_API_KEY = prev;
    }
  });
});

test("the computer's screen asks for the Mac only when it is on and can show nothing: off is his choice, and a refused hand or voice is too", async () => {
  const steps = macStepsOf().filter((step) => step.id === "computer_screen");
  const helper = join(LIFE_STATE_DIR, "fake-eventkit-screen");
  const statusWith = async (
    screenOnPhone: boolean | undefined,
    screen: string,
    on: Record<string, unknown> = {}
  ) => {
    writeFileSync(
      helper,
      `#!/bin/sh\necho '${JSON.stringify({ accessibility: "refused", automation: "done", calendars: "done", contacts: "done", photos: "done", screen_recording: screen })}'\n`
    );
    chmodSync(helper, 0o755);
    rmSync(ACCESS_STATUSES, { force: true });
    const statuses = await readMacStepStatuses(
      steps,
      Date.parse("2026-12-23T10:00:00Z"),
      Settings.parse(
        screenOnPhone === undefined ? on : { host: { screenOnPhone } }
      )
    );
    return statuses.get("computer_screen");
  };
  mkdirSync(HOME, { recursive: true });
  process.env.LIFE_EVENTKIT = helper;
  try {
    expect(steps).toHaveLength(1);
    expect(await statusWith(undefined, "missing")).toBe("done");
    expect(await statusWith(false, "missing")).toBe("done");
    expect(await statusWith(true, "missing")).toBe("needed");
    expect(await statusWith(true, "done")).toBe("done");
    // Macs set up before the page: what he turned on in Settings needs the same permission.
    expect(
      await statusWith(undefined, "missing", {
        screen: { remembersWords: true },
      })
    ).toBe("needed");
  } finally {
    delete process.env.LIFE_EVENTKIT;
    rmSync(helper, { force: true });
    rmSync(ACCESS_STATUSES, { force: true });
  }
});

test("screen-words-missing-setup: Windows without text reading needs the computer's screen step only while it remembers the screen here", async () => {
  const steps = macStepsOf().filter((step) => step.id === "computer_screen");
  const statusWith = async (screen: object, ok?: boolean) =>
    (
      await readMacStepStatuses(
        steps,
        Date.parse("2027-01-02T10:00:00Z"),
        Settings.parse({ screen }),
        undefined,
        undefined,
        undefined,
        () =>
          ok === undefined
            ? Promise.reject(new Error("OCR unavailable"))
            : Promise.resolve({ language: "de-DE", ok })
      )
    ).get("computer_screen");
  mkdirSync(HOME, { recursive: true });
  const helper = join(LIFE_STATE_DIR, "fake-eventkit-text");
  writeFileSync(
    helper,
    `#!/bin/sh\necho '${JSON.stringify({ accessibility: "done", automation: "done", calendars: "done", contacts: "done", photos: "done", screen_recording: "done" })}'\n`
  );
  chmodSync(helper, 0o755);
  rmSync(ACCESS_STATUSES, { force: true });
  process.env.LIFE_EVENTKIT = helper;
  try {
    expect(await statusWith({ remembersWords: true })).toBe("unknown");
    expect(await statusWith({ remembersWords: true }, false)).toBe("needed");
    expect(await statusWith({ remembersWords: true }, true)).toBe("done");
    expect(await statusWith({ remembersWords: false }, false)).toBe("done");
    expect(
      await statusWith({ remembersWords: true, source: "satellite" }, false)
    ).toBe("done");
  } finally {
    delete process.env.LIFE_EVENTKIT;
    rmSync(helper, { force: true });
    rmSync(ACCESS_STATUSES, { force: true });
  }
});

test("a failed permission helper leaves active checks unknown even after a grant", async () => {
  const ids = [
    "permission:screen_recording",
    "permission:accessibility",
    "computer_screen",
    "unlock",
  ];
  const steps = FIXED_MAC_STEPS.filter(
    (s) => ids.includes(s.id) || s.permission === "full_disk_access"
  );
  const current = Settings.parse({
    host: { screenOnPhone: true, unlockFromPhone: true },
    sources: [],
    todoList: { backend: "reminders" },
  });
  using access = spyOn(macAccess, "readAccessNow").mockRejectedValue(
    new Error("helper unavailable")
  );
  using disk = spyOn(macAccess, "readFullDiskAccess").mockReturnValue(
    "missing"
  );
  const check = async () => {
    const statuses = await readMacStepStatuses(steps, 0, current);
    for (const id of ids) expect(statuses.get(id)).toBe("unknown");
    expect(statuses.get("permission:full_disk_access")).toBe("needed");
  };
  rmSync(ACCESS_STATUSES, { force: true });
  try {
    await check();
    writeFileSync(
      ACCESS_STATUSES,
      JSON.stringify({
        statuses: { accessibility: "done", screen_recording: "done" },
      })
    );
    await check();
    expect(access).toHaveBeenCalledTimes(2);
    expect(disk).toHaveBeenCalledTimes(2);
  } finally {
    rmSync(ACCESS_STATUSES, { force: true });
  }
});

test("unlock Mac step is done when off or Accessibility is granted, and needed when on without Accessibility", async () => {
  const steps = macStepsOf().filter((step) => step.id === "unlock");
  const helper = join(LIFE_STATE_DIR, "fake-eventkit-unlock");
  const statusWith = async (
    unlockFromPhone: boolean | undefined,
    accessibility: string
  ) => {
    writeFileSync(
      helper,
      `#!/bin/sh\necho '${JSON.stringify({ accessibility, automation: "done", calendars: "done", contacts: "done", photos: "done", screen_recording: "done" })}'\n`
    );
    chmodSync(helper, 0o755);
    rmSync(ACCESS_STATUSES, { force: true });
    const statuses = await readMacStepStatuses(
      steps,
      Date.parse("2026-12-25T10:00:00Z"),
      Settings.parse(
        unlockFromPhone === undefined ? {} : { host: { unlockFromPhone } }
      )
    );
    return statuses.get("unlock");
  };
  mkdirSync(HOME, { recursive: true });
  process.env.LIFE_EVENTKIT = helper;
  try {
    expect(steps).toHaveLength(1);
    expect(await statusWith(undefined, "missing")).toBe("done");
    expect(await statusWith(false, "missing")).toBe("done");
    expect(await statusWith(true, "missing")).toBe("needed");
    expect(await statusWith(true, "done")).toBe("done");
  } finally {
    delete process.env.LIFE_EVENTKIT;
    rmSync(helper, { force: true });
    rmSync(ACCESS_STATUSES, { force: true });
  }
});

test("device- and feature-aware permission gating: dead TCC permissions stay done, offloaded satellite sources require no local permission, and feature permissions only demand access when enabled", async () => {
  const permSteps = macStepsOf().filter((s) => s.permission !== undefined);
  using access = spyOn(macAccess, "readAccessNow").mockResolvedValue({
    statuses: {
      accessibility: "missing",
      automation: "missing",
      calendars: "missing",
      contacts: "missing",
      full_disk_access: "missing",
      photos: "missing",
      reminders: "missing",
      screen_recording: "missing",
    },
  });
  const prev = readSettings();
  try {
    // Minimal config: no local FDA sources, Photos & Screen offloaded to satellite, calls/unlock/reminders off.
    const minimal = Settings.parse({
      photos: { source: "satellite" },
      screen: { remembersWords: true, source: "satellite" },
      sources: ["photos", "whatsapp"],
    });
    const minStatuses = await readMacStepStatuses(
      permSteps,
      Date.parse("2026-12-26T10:00:00Z"),
      minimal
    );
    expect(minStatuses.get("permission:photos")).toBe("done");
    expect(minStatuses.get("permission:contacts")).toBe("done");
    expect(minStatuses.get("permission:screen_recording")).toBe("done");
    expect(minStatuses.get("permission:full_disk_access")).toBe("done");
    expect(minStatuses.get("permission:accessibility")).toBe("done");
    expect(minStatuses.get("permission:calendars")).toBe("done");
    expect(minStatuses.get("permission:reminders")).toBe("done");

    const remindersOnly = await readMacStepStatuses(
      permSteps,
      Date.parse("2026-12-26T10:00:30Z"),
      Settings.parse({ sources: [], todoList: { backend: "reminders" } })
    );
    expect(remindersOnly.get("permission:full_disk_access")).toBe("needed");

    // photosSource.integration.requirements omits full_disk_access in satellite mode and requires it in local mode.
    writeSettings(SETTINGS, minimal);
    expect(photosSource.integration?.requirements).toEqual([]);
    writeSettings(
      SETTINGS,
      Settings.parse({ photos: { source: "local" }, sources: ["photos"] })
    );
    expect(photosSource.integration?.requirements).toEqual([
      { check: "full_disk_access", kind: "permission" },
    ]);

    // computerScreenStepOf ignores offloaded satellite Screen Words for local Screen Recording & Windows OCR.
    expect(
      computerScreenStepOf({
        asksFullDiskAccess: true,
        host: { screenOnPhone: false },
        screen: { remembersWords: true, source: "satellite" },
        screenRecording: "missing",
      }).state
    ).toBe("needed");
    expect(
      computerScreenStepOf({
        asksFullDiskAccess: false,
        host: { screenOnPhone: true },
        ocrStatus: { language: "en-US", ok: false },
        screen: { remembersWords: true, source: "satellite" },
      }).state
    ).toBe("done");

    // Enabling local features demands their corresponding permissions, while dead photos/contacts stay done.
    const fullLocal = Settings.parse({
      host: { screenOnPhone: true, unlockFromPhone: true },
      photos: { source: "local" },
      screen: { remembersWords: true, source: "local" },
      sources: ["calendar", "imessage", "photos"],
      todoList: { backend: "reminders" },
    });
    const fullStatuses = await readMacStepStatuses(
      permSteps,
      Date.parse("2026-12-26T10:01:00Z"),
      fullLocal
    );
    expect(fullStatuses.get("permission:photos")).toBe("done");
    expect(fullStatuses.get("permission:contacts")).toBe("done");
    expect(fullStatuses.get("permission:screen_recording")).toBe("needed");
    expect(fullStatuses.get("permission:full_disk_access")).toBe("needed");
    expect(fullStatuses.get("permission:accessibility")).toBe("needed");
    expect(fullStatuses.get("permission:calendars")).toBe("needed");
    expect(fullStatuses.get("permission:reminders")).toBe("needed");

    // Apple Past Calendar output (no Google account) requires Calendars even when calendar source is off;
    // a Google-backed Past Calendar does not require Apple Calendars.
    const applePastCal = Settings.parse({
      pastCalendar: { calendar: "Life" },
      sources: [],
    });
    expect(
      (
        await readMacStepStatuses(
          permSteps,
          Date.parse("2026-12-26T10:02:00Z"),
          applePastCal
        )
      ).get("permission:calendars")
    ).toBe("needed");
    const googlePastCal = Settings.parse({
      pastCalendar: { account: "me@example.test", calendar: "Life" },
      sources: [],
    });
    expect(
      (
        await readMacStepStatuses(
          permSteps,
          Date.parse("2026-12-26T10:03:00Z"),
          googlePastCal
        )
      ).get("permission:calendars")
    ).toBe("done");

    const local = Settings.parse({ sources: ["photos"] });
    const disk = async () =>
      (await readMacStepStatuses(permSteps, undefined, local)).get(
        "permission:full_disk_access"
      );
    using absent = spyOn(photosSource, "storeAbsent").mockReturnValue(true);
    expect(await disk()).toBe("done");
    absent.mockReturnValue(false);
    expect(await disk()).toBe("needed");
    access.mockResolvedValue({ statuses: {} });
    expect(await disk()).toBe("unknown");
    access.mockResolvedValue({ statuses: { full_disk_access: "done" } });
    expect(await disk()).toBe("done");
  } finally {
    writeSettings(SETTINGS, prev);
  }
});
