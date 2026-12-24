import { describe, expect, it, spyOn, test } from "bun:test";
import { chmodSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { HOUR } from "../../core/clock";
import { LIFE_STATE_DIR } from "../../core/paths";
import { HOME } from "../../core/platform";
import {
  readSettings,
  SETTINGS,
  Settings,
  writeSettings,
} from "../../core/settings";
import { ACCESS_STATUSES } from "../../memory/asks/access";
import {
  FIXED_MAC_STEPS,
  MAC_STEP_WORDS,
} from "../../wire/settings/mac-step-catalog";
import { hostPlatform } from "../platform/host-platform";
import * as unlockMac from "../platform/unlock-mac";
import { readSetupSteps } from "../status/setup-steps";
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
  expect(steps.map((s) => s.id)).toEqual(
    expect.arrayContaining(["ai", "google", "pair", "network:whatsapp"])
  );
  for (const s of steps) {
    expect([s.id, s.label.length > 0, Boolean(s.page ?? s.permission)]).toEqual(
      [s.id, true, true]
    );
  }
  expect(Object.keys(MAC_STEP_WORDS.statuses).toSorted()).toEqual([
    "broken",
    "done",
    "needed",
    "waiting",
  ]);
  expect(FIXED_MAC_STEPS.find((s) => s.id === "ai")?.page).toBe("ai");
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
  await expect(openMacSetupStep("password", now, open)).rejects.toThrow(
    "no Mac step `password`"
  );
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

test("mac-step-unlock-paused: never offered to set up or called broken; whatever of it is on this Mac is offered its removal", async () => {
  const step = FIXED_MAC_STEPS.filter((s) => s.id === "unlock");
  const read = spyOn(unlockMac, "readUnlock");
  const toRemove = spyOn(unlockMac, "hasUnlockToRemove");
  const now = Date.parse("2026-12-23T10:00:00Z");
  try {
    for (const unlockFromPhone of [true, false]) {
      const statusWith = async (
        hasRule: boolean,
        hasFiles: boolean,
        isUnsafe = false
      ) => {
        read.mockResolvedValue({ hasRule, isLocked: false, isUnsafe });
        toRemove.mockImplementation((rule) => rule || hasFiles);
        const statuses = await readMacStepStatuses(step, now, {
          ...readSettings(),
          host: { unlockFromPhone },
        });
        return statuses.get("unlock");
      };
      expect(await statusWith(false, false)).toBeUndefined();
      // A checkout on Linux, where the hosted suite runs, has nothing to unlock.
      const removal = hostPlatform.unlocksFromPhone ? "needed" : undefined;
      expect(await statusWith(true, true)).toBe(removal);
      expect(await statusWith(true, false)).toBe(removal);
      // The install's last line refused, or a repair: its files without our rule.
      expect(await statusWith(false, true)).toBe(removal);
      // The alert still stands with nothing of ours found: its Remove stays.
      expect(await statusWith(false, false, true)).toBe(removal);
    }
  } finally {
    toRemove.mockRestore();
    read.mockRestore();
  }
});

// A checkout on Linux, where the hosted suite runs, has no unlock step to open.
test.skipIf(!hostPlatform.unlocksFromPhone)(
  "mac-step-unlock-paused-open: files without our rule open its removal; with nothing to remove it opens nothing and says why",
  async () => {
    const read = spyOn(unlockMac, "readUnlock").mockResolvedValue({
      hasRule: false,
      isLocked: false,
      isUnsafe: false,
    });
    const toRemove = spyOn(unlockMac, "hasUnlockToRemove");
    const opened: string[] = [];
    const openStep = () =>
      openMacSetupStep("unlock", Date.parse("2026-12-23T10:00:00Z"), (s) => {
        opened.push(s.id);
        return Promise.resolve();
      });
    try {
      toRemove.mockReturnValue(false);
      await expect(openStep()).rejects.toThrow(
        "There is no old Unlock on this Mac."
      );
      expect(opened).toEqual([]);
      toRemove.mockReturnValue(true);
      await openStep();
      expect(opened).toEqual(["unlock"]);
    } finally {
      toRemove.mockRestore();
      read.mockRestore();
    }
  }
);

test("an integration in connecting or working counts as a done Mac step", () => {
  expect(macStepStatusOf("working")).toBe("done");
  expect(macStepStatusOf("connecting")).toBe("done");
  expect(macStepStatusOf("broken")).toBe("broken");
  expect(macStepStatusOf("waiting_on_user")).toBe("needed");
  expect(macStepStatusOf("off")).toBe("needed");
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
      for (const transcriber of [
        undefined,
        "speech",
        "scribe",
        "local",
        "hybrid",
      ]) {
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
      `#!/bin/sh\necho '${JSON.stringify({ accessibility: "refused", automation: "done", calendars: "done", contacts: "done", microphone: "refused", photos: "done", screen_recording: screen })}'\n`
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
    for (const on of [
      { screen: { remembersWords: true } },
      { voice: { listensToCalls: true } },
    ]) {
      expect(await statusWith(undefined, "missing", on)).toBe("needed");
    }
  } finally {
    delete process.env.LIFE_EVENTKIT;
    rmSync(helper, { force: true });
    rmSync(ACCESS_STATUSES, { force: true });
  }
});
