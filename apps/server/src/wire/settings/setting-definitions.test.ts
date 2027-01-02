import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Settings } from "../../core/settings-schema";
import { SOURCE_NAMES } from "../../core/source-name";
import {
  controlOf,
  SETTING_DEFINITIONS,
  settingsWithOf,
  settingValueOf,
  storedAt,
} from "./setting-definitions";
import ROWS from "./setting-rows.json";

test("messaging-defaults-in-schema: the schema alone yields every messaging default, and no row repeats one it holds", () => {
  const empty = Settings.parse({});
  expect(empty.messaging).toEqual({
    agentReplies: false,
    groupNotifications: "all",
    messageNotifications: {},
    readReceipts: {},
    typing: {},
  });
  const messaging = SETTING_DEFINITIONS.filter((d) =>
    d.key.startsWith("messaging.")
  );
  expect(messaging.map((d) => d.key)).toEqual([
    "messaging.agentReplies",
    "messaging.readReceipts",
    "messaging.typing",
    "messaging.messageNotifications",
    "messaging.groupNotifications",
  ]);
  for (const d of messaging) {
    expect([d.key, d.default]).toEqual([d.key, storedAt(empty, d.key)]);
  }
  const repeated = ROWS.filter(
    (r) =>
      "default" in r &&
      JSON.stringify(r.default) === JSON.stringify(storedAt(empty, r.key))
  ).map((r) => r.key);
  expect(repeated).toEqual([]);
});

test("sources and memory.hiddenSources stay multi controls with all built-in options", () => {
  const expected = [...SOURCE_NAMES].toSorted((a, b) => a.localeCompare(b));
  for (const key of ["sources", "memory.hiddenSources"] as const) {
    const def = SETTING_DEFINITIONS.find((d) => d.key === key);
    if (!def) {
      throw new Error(`missing setting definition: ${key}`);
    }
    const control = controlOf(def);
    expect(control.kind).toBe("multi");
    const options =
      control.kind === "multi"
        ? control.options.map(String).toSorted((a, b) => a.localeCompare(b))
        : [];
    expect(options).toEqual(expected);
  }
});

test("setting labels match between iPhone/Mac and Android for every shared SettingNames key", () => {
  const repoRoot = join(import.meta.dir, "../../../../..");
  const swift = readFileSync(
    join(
      repoRoot,
      "apps/ios/LifeWire/Sources/LifeWire/Models/SettingNames.swift"
    ),
    "utf8"
  );
  const kotlin = readFileSync(
    join(
      repoRoot,
      "apps/android/app/src/main/kotlin/com/ericedouard/life/settings/SettingNames.kt"
    ),
    "utf8"
  );
  const parse = (src: string, re: RegExp) =>
    new Map(
      [...src.matchAll(re)].map((m) => [m[1] ?? "", m[2] ?? ""] as const)
    );
  const swiftNames = parse(
    swift.slice(swift.indexOf("static let all:")),
    /"([^"]+)":\s*\(\s*"([^"]+)"/gu
  );
  const kotlinNames = parse(
    kotlin.slice(kotlin.indexOf("val all:")),
    /"([^"]+)"\s+to\s+Name\("([^"]+)"/gu
  );
  expect(swiftNames.size).toBeGreaterThan(20);
  expect(kotlinNames.size).toBeGreaterThan(20);
  const diffs: string[] = [];
  for (const [key, iosLabel] of swiftNames) {
    const androidLabel = kotlinNames.get(key);
    if (androidLabel !== undefined && androidLabel !== iosLabel) {
      diffs.push(`${key}: iOS="${iosLabel}" vs Android="${androidLabel}"`);
    }
  }
  expect(diffs).toEqual([]);
});

test("unlock action button uses one word ('Unlock') on iPhone/Mac and Android sheets", () => {
  const repoRoot = join(import.meta.dir, "../../../../..");
  const iosSheet = readFileSync(
    join(repoRoot, "apps/ios/Life/Settings/Areas/Computer/UnlockSheet.swift"),
    "utf8"
  );
  const androidSheet = readFileSync(
    join(
      repoRoot,
      "apps/android/app/src/main/kotlin/com/ericedouard/life/unlock/UnlockSheet.kt"
    ),
    "utf8"
  );
  expect(iosSheet).not.toContain('Button("Unlock your computer")');
  expect(iosSheet).toContain('Button("Unlock")');
  expect(androidSheet).not.toContain('"Unlock now"');
  expect(androidSheet).toContain('else "Unlock"');
});

test("autoAdd and phone.siri setting descriptions match live behavior", () => {
  const autoAdd = SETTING_DEFINITIONS.find((d) => d.key === "autoAdd");
  expect(autoAdd?.info.what).toContain("connected assistant");
  expect(autoAdd?.info.effect).toContain("Life itself does not add them");
  const siri = SETTING_DEFINITIONS.find((d) => d.key === "phone.siri");
  expect(siri).toBeDefined();
  expect(siri?.default).toBe(false);
  expect(siri?.info.default).toContain("Off.");
  expect(siri?.info.effect).not.toContain("still waits for your Send");
  expect(siri?.info.effect).toContain("Always ask before sending");
  if (!siri) throw new Error("missing phone.siri");
  expect(settingValueOf(siri, {})).toBe(false);
  expect(settingsWithOf({ phone: { siri: true } }, siri, null)).toEqual({
    phone: { siri: false },
  });
});
