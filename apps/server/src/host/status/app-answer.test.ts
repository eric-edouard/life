import { describe, expect, it, spyOn, test } from "bun:test";

import { readSettings, setSettings } from "../../core/settings";
import { expectWire } from "../../test-data/connector/wire-fixture";
import {
  clearMoveGate,
  clearParkedState,
  writeMoveGate,
  writeParkedState,
} from "../backups/move-lease";
import { hostPlatform } from "../platform/host-platform";
import { appAnswer, readSupervisedVoice, setupCatalogOf } from "./app-answer";

test("`life app`'s answer, as Life.app decodes it (its LifeAppWireTests read this fixture), the local key masked", () => {
  const answer = appAnswer();
  expect(answer.status.key).toBeTruthy();
  expectWire(
    "life_app",
    {
      ...answer,
      fullDiskAccess: true,
      setup: setupCatalogOf(),
      showExportRecordings: false,
      showTeachVoice: false,
      status: { ...answer.status, key: "local-key" },
      transcriptionStatus: "done",
    },
    true
  );
});

test("app-answer-transcription-status: reflects host local-speech capability through transcriptionStepStatus", () => {
  const { sources, voice } = readSettings();
  const capable = spyOn(hostPlatform, "isCapableHere");
  try {
    setSettings({
      sources: ["voice"],
      voice: voice?.url !== undefined ? { url: voice.url } : {},
    });
    capable.mockReturnValue(true);
    expect(appAnswer().transcriptionStatus).toBe(
      hostPlatform.windows ? "needed" : "done"
    );
    capable.mockReturnValue(false);
    expect(appAnswer().transcriptionStatus).toBe("needed");
    setSettings({ sources: [] });
    capable.mockReturnValue(true);
    expect(appAnswer().transcriptionStatus).toBe("needed");
  } finally {
    capable.mockRestore();
    setSettings({
      sources,
      voice: voice ?? null,
    });
  }
});

test("app-answer-recognition: a computer that can't transcribe runs voice recognition alone once the cloud can transcribe", () => {
  const { voice } = readSettings();
  const key = Bun.env.OPENROUTER_API_KEY;
  const spies = [
    spyOn(hostPlatform, "isCapableHere").mockReturnValue(false),
    spyOn(hostPlatform, "canRecognizeHere").mockReturnValue(true),
  ];
  try {
    Bun.env.OPENROUTER_API_KEY = "made-up-key";
    setSettings({ voice: { transcriber: "mai" } });
    expect(readSupervisedVoice()).toEqual({
      canRunVoiceServer: true,
      speechMode: "recognition",
    });
    setSettings({ voice: { speakers: false, transcriber: "mai" } });
    expect(readSupervisedVoice().speechMode).toBeUndefined();
    setSettings({ voice: { speakers: true, transcriber: "local" } });
    expect(readSupervisedVoice().speechMode).toBeUndefined();
  } finally {
    Bun.env.OPENROUTER_API_KEY = key;
    for (const spy of spies) {
      spy.mockRestore();
    }
    setSettings({ voice: voice ?? null });
  }
});

test("app-answer-full-disk-access-bootstrap: readFullDiskAccessBootstrap returns boolean on macOS and null on Windows or probe error without leaking protected content", async () => {
  const { readFullDiskAccessBootstrap } =
    await import("../platform/mac-access");
  expect(readFullDiskAccessBootstrap(false, () => undefined)).toBe(true);
  const failure = (code: string) => () => {
    throw Object.assign(new Error("private file path"), { code });
  };
  for (const code of ["EPERM", "EACCES"]) {
    expect(readFullDiskAccessBootstrap(false, failure(code))).toBe(false);
  }
  for (const code of ["EIO", "EMFILE", "ENOENT"]) {
    expect(readFullDiskAccessBootstrap(false, failure(code))).toBeNull();
  }
  expect(
    readFullDiskAccessBootstrap(false, () => {
      throw new Error("permission probe unavailable");
    })
  ).toBeNull();
  expect(readFullDiskAccessBootstrap(true, () => undefined)).toBeNull();
});

test("update-checks-off-reaches-life-app: his `updateChecks: false` turns Sparkle's checks off, `openAtLogin: false` Life's opening at login; absent, both are on", () => {
  const { openAtLogin, updateChecks } = readSettings();
  try {
    setSettings({ openAtLogin: false, updateChecks: false });
    expect(appAnswer()).toMatchObject({
      openAtLogin: false,
      updateChecks: false,
    });
    setSettings({ openAtLogin: null, updateChecks: null });
    expect(appAnswer()).toMatchObject({
      openAtLogin: true,
      updateChecks: true,
      updateDownloads: false,
    });
    setSettings({ updateDownloads: true });
    expect(appAnswer()).toMatchObject({ updateDownloads: true });
  } finally {
    setSettings({
      openAtLogin: openAtLogin ?? null,
      updateChecks: updateChecks ?? null,
      updateDownloads: null,
    });
  }
});

test("unlock-from-phone-reaches-life-app: host.unlockFromPhone defaults false and mirrors live setting", () => {
  const { host } = readSettings();
  try {
    setSettings({ host: { ...host, unlockFromPhone: true } });
    expect(appAnswer().unlockFromPhone).toBe(true);
    setSettings({ host: { ...host, unlockFromPhone: false } });
    expect(appAnswer().unlockFromPhone).toBe(false);
  } finally {
    setSettings({ host: host ?? null });
  }
});

test("unlock-from-phone-gated-when-move-parked: parked host reports unlockFromPhone false so the root daemon unregisters", () => {
  const { host } = readSettings();
  setSettings({ host: { ...host, unlockFromPhone: true } });
  writeParkedState({
    hostId: "host-parked-unlock-test",
    parkedAt: "2026-12-25T10:00:00.000Z",
    repository: "/tmp/made-up-backup/restic",
    version: 1,
  });
  try {
    expect(appAnswer()).toMatchObject({
      moveParked: true,
      openAtLogin: false,
      supervised: [],
      unlockFromPhone: false,
    });
  } finally {
    clearParkedState();
    setSettings({ host: host ?? null });
  }
});

test("the OpenRouter setup card describes full coverage and the model mark", () => {
  const openrouter = appAnswer().setup.aiPicks.find(
    (p) => p.id === "openrouter"
  );
  expect(openrouter?.name).toBe("OpenRouter");
  expect(openrouter?.line).toContain("Runs everything, no plan needed");
  expect(openrouter?.line).toContain(
    "What you send isn’t normally stored. Some models are marked “May keep a copy”."
  );
});

describe("codex parity", () => {
  it("codex-setup-always-shown: always offer Codex even when its CLI is missing from PATH", () => {
    const prevPath = Bun.env.PATH;
    Bun.env.PATH = "";
    try {
      expect(setupCatalogOf().aiPicks.map((p) => p.id)).toStrictEqual([
        "claude",
        "codex",
        "openrouter",
        "both",
      ]);
      expect(appAnswer().setup.aiPicks.map((p) => p.id)).toContain("codex");
    } finally {
      Bun.env.PATH = prevPath;
    }
  });
});

test("connector-address-reaches-life-app: `life app` carries where an assistant adds Life, `<origin>/mcp`, as the phone does; none while only this Mac reaches it or the connector is off", () => {
  const { connector } = readSettings();
  try {
    setSettings({ connector: { origin: "https://example.hostedbyme.app" } });
    expect(appAnswer().connectorAddress).toBe(
      "https://example.hostedbyme.app/mcp"
    );
    setSettings({ connector: null });
    expect(appAnswer().connectorAddress).toBeNull();
    setSettings({
      connector: { off: true, origin: "https://example.hostedbyme.app" },
    });
    expect(appAnswer().connectorAddress).toBeNull();
  } finally {
    setSettings({ connector: connector ?? null });
  }
});

test("move-preparing / move-restoring gates suppress supervised only while PID is alive and within 2 hours", () => {
  try {
    // Active PID + fresh timestamp suppresses supervised helpers.
    writeMoveGate("restoring");
    expect(appAnswer().supervised).toEqual([]);
    clearMoveGate("restoring");

    writeMoveGate("preparing");
    expect(appAnswer().supervised).toEqual([]);
    clearMoveGate("preparing");

    // Dead PID (e.g. after SIGKILL) is ignored so helpers recover automatically.
    writeMoveGate("restoring", undefined, {
      pid: 2_147_483_640,
      startedAt: new Date().toISOString(),
    });
    expect(appAnswer().supervised.length).toBeGreaterThan(0);
    clearMoveGate("restoring");

    // Expired (>2 hours old) gate is ignored even for a live PID.
    writeMoveGate("preparing", undefined, {
      pid: process.pid,
      startedAt: new Date(Date.now() - 3 * 60 * 60 * 1000).toISOString(),
    });
    expect(appAnswer().supervised.length).toBeGreaterThan(0);
  } finally {
    clearMoveGate("preparing");
    clearMoveGate("restoring");
  }
});

test("showTeachVoice is false", () => {
  expect(appAnswer().showTeachVoice).toBe(false);
});
