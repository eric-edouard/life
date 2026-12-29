import { afterEach, describe, expect, it, test } from "bun:test";
import * as fs from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { Settings } from "../../core/settings";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { TRUTH } from "../../memory/identity/read-truth";
import { readSettingsView } from "../setup/settings-view";
import { reportInstallActiveIfDue } from "./install-active";
import { changeSetting } from "./settings-gate";

const BEFORE: Settings = readSettings();
const NOT_DONE = /^Not done:/u;

afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
});

const set = (key: string, value: unknown) =>
  changeSetting([{ key, value }], "test", "typed", { by: "tap" });

describe("developer reporting", (): void => {
  it("reporting is off by default, his Off stays, and on again needs his yes", async (): Promise<void> => {
    const key = "reporting.diagnostics";
    expect(await set(key, false)).toStrictEqual([
      { default: false, key, value: false },
    ]);
    expect(readSettings().reporting?.diagnostics).toBe(false);
    await expect(
      changeSetting([{ key, value: true }], "test", "typed")
    ).rejects.toThrow("Are you sure");
    await expect(set(key, "yes")).rejects.toThrow(NOT_DONE);
    expect(await set(key, true)).toStrictEqual([
      { default: false, key, value: true },
    ]);
  });
  it("fresh and restored switches are off and reading never grants permission", async () => {
    for (const reporting of [{}, { analytics: false }] as const) {
      setSettings({ reporting });
      for (const key of [
        "reporting.analytics",
        "reporting.diagnostics",
        "reporting.setup",
      ]) {
        const view = await readSettingsView({ key });
        expect(view.settings[0]).toMatchObject({
          default: false,
          value: false,
        });
      }
      expect(readSettings().reporting).toEqual(reporting);
    }
  });
  it("watcher startup never records an active day before usage opt-in", () => {
    const dir = fs.mkdtempSync(join(tmpdir(), "life-watcher-"));
    try {
      const diagnostics: [string, number] = [crypto.randomUUID(), 1];
      for (const reporting of [
        {},
        { analytics: false as const },
        { diagnostics },
      ]) {
        setSettings({ reporting });
        expect(reportInstallActiveIfDue(dir)).toBe(false);
        expect(fs.readdirSync(dir)).toEqual([]);
      }
    } finally {
      fs.rmSync(dir, { recursive: true });
    }
  });
  it("preserves independent prior choices including previously automatic IDs", async () => {
    const analytics: [string, number] = [crypto.randomUUID(), 1];
    setSettings({ reporting: { analytics, diagnostics: false } });
    await set("reporting.analytics", true);
    expect(readSettings().reporting).toEqual({ analytics, diagnostics: false });
  });
  it("setup progress and ongoing reports never opt each other in", async () => {
    setSettings({ reporting: {} });
    await set("reporting.setup", true);
    const setup = readSettings().reporting?.setup;
    expect(setup).toBeArray();
    expect(readSettings().reporting).toEqual({ setup });
    await set("reporting.diagnostics", true);
    const diagnostics = readSettings().reporting?.diagnostics;
    expect(diagnostics).toBeArray();
    expect(diagnostics).not.toEqual(setup);
    await set("reporting.setup", false);
    await set("reporting.analytics", true);
    const reporting = readSettings().reporting;
    expect(reporting?.setup).toBe(false);
    expect(reporting?.diagnostics).toEqual(diagnostics);
    expect(reporting?.analytics).toBeArray();
    expect(reporting?.analytics).not.toEqual(diagnostics);
  });
  it("rotates the ID after revocation", async (): Promise<void> => {
    const key = "reporting.diagnostics";
    const idOf = (consent: unknown): unknown =>
      Array.isArray(consent) ? consent[0] : undefined;
    await set(key, true);
    const first = idOf(readSettings().reporting?.diagnostics);
    expect(first).toBeString();
    await set("reporting.analytics", true);
    expect(idOf(readSettings().reporting?.analytics)).not.toBe(first);
    await set(key, false);
    expect(readSettings().reporting?.diagnostics).toBe(false);
    await set(key, true);
    expect(idOf(readSettings().reporting?.diagnostics)).not.toBe(first);
  });
  it("setup progress preserves an existing ID until revoked", async (): Promise<void> => {
    const key = "reporting.setup";
    const id: [string, number] = [crypto.randomUUID(), 1];
    setSettings((now) => ({ reporting: { ...now.reporting, setup: id } }));
    const { settings: shown } = await readSettingsView({ key });
    expect(shown[0]).toMatchObject({ default: false, value: true });
    await set(key, false);
    expect(readSettings().reporting?.setup).toBe(false);
    await set(key, true);
    expect(readSettings().reporting?.setup).toBeArray();
    expect(readSettings().reporting?.setup).not.toEqual(id);
  });
});

test("his agent choices per scope: a new choice or a looser limit needs his yes, a new or narrower limit does not, and a scope naming none of his areas or projects is refused", async (): Promise<void> => {
  const areas = join(TRUTH, "areas.yaml");
  const was = fs.readFileSync(areas, "utf-8");
  fs.writeFileSync(
    areas,
    "schemaVersion: 1\nareas:\n  - id: made-up-work\n    name: Made-up work\n"
  );
  try {
    await set("agentService", true);
    const typed = (value: unknown) =>
      changeSetting([{ key: "agentService.scopes", value }], "t", "typed");
    await expect(
      typed({ "area:made-up-wrok": { allowed: ["codex"] } })
    ).rejects.toThrow("none of his areas or projects");
    // A limit narrows what sees the work: typed words do.
    await typed({ "area:made-up-work": { allowed: ["codex", "pi"] } });
    await typed({ "area:made-up-work": { allowed: ["codex"] } });
    // Loosening it, lifting it, or choosing where the work goes needs his yes.
    for (const value of [
      { "area:made-up-work": { allowed: ["codex", "claudeAgent"] } },
      {},
      {
        "area:made-up-work": {
          allowed: ["codex"],
          selection: { instanceId: "codex" },
        },
      },
    ]) {
      await expect(typed(value)).rejects.toThrow('"Are you sure?"');
    }
    await set("agentService.scopes", {
      "area:made-up-work": {
        allowed: ["codex"],
        selection: { instanceId: "codex" },
      },
    });
    // Dropping the choice back to his defaults narrows.
    await typed({ "area:made-up-work": { allowed: ["codex"] } });
    expect(readSettings().agentService?.scopes).toStrictEqual({
      "area:made-up-work": { allowed: ["codex"] },
    });
  } finally {
    fs.writeFileSync(areas, was);
  }
});
