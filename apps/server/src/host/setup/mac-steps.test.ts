import { describe, expect, it, test } from "bun:test";

import { HOUR } from "../../core/clock";
import {
  readSettings,
  SETTINGS,
  Settings,
  writeSettings,
} from "../../core/settings";
import {
  FIXED_MAC_STEPS,
  MAC_STEP_WORDS,
} from "../../wire/settings/mac-step-catalog";
import {
  macStepStatusOf,
  macStepsOf,
  openMacSetupStep,
  readMacStepStatuses,
  transcriptionStepStatus,
} from "./mac-steps";

// Mac steps: the closed list, and "Waiting for your Mac" from the moment one opens until its status changes.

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
    expect(macStepsOf().some((s) => s.id === "agents")).toBe(true);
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
  const [pair] = macStepsOf().filter((s) => s.id === "pair");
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

test("native WhatsApp history does not count as installing the optional sending bridge", async () => {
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

describe("transcription Mac step", () => {
  it("setup-speech-readiness: an existing key cannot stand in for authorization", (): void => {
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
        const current = Settings.parse({ voice: { transcriber } });
        expect(transcriptionStepStatus(current, false)).toBe("needed");
        expect(transcriptionStepStatus(current, true)).toBe("done");
      }
    } finally {
      Bun.env.OPENROUTER_API_KEY = prev;
    }
  });
  it("hybrid requires a key and a reset on capable hardware stays local", (): void => {
    const prev = Bun.env.OPENROUTER_API_KEY;
    try {
      Bun.env.OPENROUTER_API_KEY = "";
      expect(
        transcriptionStepStatus(
          Settings.parse({ voice: { transcriber: "hybrid" } }),
          true
        )
      ).toBe("needed");
      expect(transcriptionStepStatus(Settings.parse({}), true)).toBe("done");
    } finally {
      Bun.env.OPENROUTER_API_KEY = prev;
    }
  });
  test("replaces retired elevenlabs step and reflects OpenRouter key", async () => {
    const step = macStepsOf().find((s) => s.id === "transcription");
    const prev = Bun.env.OPENROUTER_API_KEY;
    const mai = Settings.parse({ voice: { transcriber: "mai" } });
    try {
      Bun.env.OPENROUTER_API_KEY = "";
      const needed = await readMacStepStatuses(step ? [step] : [], 0, mai);
      Bun.env.OPENROUTER_API_KEY = "sk-or-test";
      const done = await readMacStepStatuses(step ? [step] : [], 0, mai);
      expect([
        macStepsOf().some((s) => s.id === "elevenlabs"),
        step?.page,
        needed.get("transcription"),
        done.get("transcription"),
      ]).toEqual([false, "langs", "needed", "done"]);
    } finally {
      Bun.env.OPENROUTER_API_KEY = prev;
    }
  });
});
