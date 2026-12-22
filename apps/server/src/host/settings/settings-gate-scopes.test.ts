import { afterEach, describe, expect, it, test } from "bun:test";
import * as fs from "node:fs";
import { join } from "node:path";

import type { Settings } from "../../core/settings";
import {
  readSettings,
  SETTINGS,
  setSettings,
  writeSettings,
} from "../../core/settings";
import { TRUTH } from "../../memory/identity/read-truth";
import type { MacStepStatus } from "../../wire/settings/mac-step-catalog";
import { readSettingsView } from "../setup/settings-view";
import { mintReportingConsents } from "./reporting-consents";
import { changeSetting } from "./settings-gate";

const BEFORE: Settings = readSettings();
const NOT_DONE = /^Not done:/u;

afterEach(() => {
  writeSettings(SETTINGS, BEFORE);
});

const set = (key: string, value: unknown) =>
  changeSetting([{ key, value }], "test", "typed", { by: "tap" });

describe("developer reporting", (): void => {
  it("reporting is on by default, his Off stays, and on again needs his yes", async (): Promise<void> => {
    const key = "reporting.diagnostics";
    expect(await set(key, false)).toStrictEqual([
      { default: true, key, value: false },
    ]);
    expect(readSettings().reporting?.diagnostics).toBe(false);
    await expect(
      changeSetting([{ key, value: true }], "test", "typed")
    ).rejects.toThrow("Are you sure");
    await expect(set(key, "yes")).rejects.toThrow(NOT_DONE);
    expect(await set(key, true)).toStrictEqual([
      { default: true, key, value: true },
    ]);
  });
  it("Life mints each switch's consent at start, never over his Off", (): void => {
    setSettings({ reporting: { analytics: false } });
    mintReportingConsents();
    const { analytics, diagnostics } = readSettings().reporting ?? {};
    expect(analytics).toBe(false);
    expect(diagnostics).toBeArray();
    mintReportingConsents();
    expect(readSettings().reporting?.diagnostics).toStrictEqual(diagnostics);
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
  it("setup progress is on until refused; turning it back on forgets the old ID", async (): Promise<void> => {
    const key = "reporting.setup";
    const id: [string, number] = [crypto.randomUUID(), 1];
    setSettings((now) => ({ reporting: { ...now.reporting, setup: id } }));
    const { settings: shown } = await readSettingsView({ key });
    expect(shown[0]).toMatchObject({ default: true, value: true });
    await set(key, false);
    expect(readSettings().reporting?.setup).toBe(false);
    await set(key, true);
    expect(readSettings().reporting?.setup).toBeUndefined();
  });
});

describe("phone dictation", (): void => {
  it("ios-apple-local-dictation: defaults to apple, requires typed words and switches to host", async (): Promise<void> => {
    const {
      settings: [before],
    } = await readSettingsView({ key: "phone.dictation" });
    expect(before).toMatchObject({
      default: "apple",
      isChanged: false,
      section: "general",
      value: "apple",
    });
    await expect(
      changeSetting([{ key: "phone.dictation", value: "host" }], "t", "spoken")
    ).rejects.toThrow("typed words");
    await expect(set("phone.dictation", "cloud")).rejects.toThrow(NOT_DONE);
    await set("phone.dictation", "host");
    expect(readSettings().phone?.dictation).toBe("host");
    await set("phone.dictation", undefined);
    expect(readSettings().phone).toBeUndefined();
  });

  it("ios-apple-local-dictation: projects Mac label to Computer on Windows", async (): Promise<void> => {
    const {
      settings: [win],
    } = await readSettingsView(
      { key: "phone.dictation" },
      () => Promise.resolve(new Map<string, MacStepStatus>()),
      true
    );
    expect(win?.choices?.map((c) => c.label)).toStrictEqual([
      "Apple on-device",
      "Computer",
      "Remote (MAI)",
    ]);
    expect(JSON.stringify(win)).not.toContain("Mac");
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
