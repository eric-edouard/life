import { expect, test } from "bun:test";

import { openSetupOf } from "./host-platform-mac";
import { WINDOWS_HOST } from "./host-platform-windows";
import { MAC_JOBS } from "./launchd-mac";

test("a setup page opens in the Life.app this helper runs from, not in another copy macOS knows", () => {
  expect(
    openSetupOf("power", "/Applications/Life.app/Contents/Helpers/eventkit")
  ).toEqual(["open", "-a", "/Applications/Life.app", "life-setup://power"]);
});

test("outside the app the link alone opens it", () => {
  expect(openSetupOf("power", undefined)).toEqual([
    "open",
    "life-setup://power",
  ]);
  expect(openSetupOf("power", "/tmp/build/eventkit")).toEqual([
    "open",
    "life-setup://power",
  ]);
});

test("WINDOWS_HOST.launchd implements every member without MAC_JOBS or macOS launchd paths", async () => {
  const { launchd } = WINDOWS_HOST;
  for (const [key, macMember] of Object.entries(MAC_JOBS)) {
    expect(Reflect.get(launchd, key)).not.toBe(macMember);
  }
  expect(launchd.appContentsDir).toBe("");
  expect(launchd.launchAgentsDir()).toBe("");
  expect(launchd.launchdDomain()).toBe("");
  expect(launchd.mayChangeJobs()).toBe(false);
  expect(launchd.plistOf("voice-server", "/dir", ["a"])).toEqual({
    path: "",
    text: "",
  });
  expect(await launchd.isKeptAs("voice-server", "/dir", ["a"])).toBe(false);
  expect(await launchd.isLoaded("voice-server")).toBe(false);
  expect(await launchd.isUnloaded("voice-server")).toBe(false);
  expect(await launchd.readJobState("voice-server")).toBeUndefined();
  expect(launchd.logOf("voice-server")).toMatch(/life-voice-run-server\.log$/u);
  expect(launchd.logOf("bridges")).toMatch(/life-bridge-run\.log$/u);
  expect(launchd.logOf("voice-server")).not.toContain("com.ericedouard.life.");
  await expect(
    launchd.reloadJob("com.ericedouard.life.satellite", "")
  ).resolves.toBeUndefined();
  await expect(launchd.stopRunning("voice-server")).resolves.toBeUndefined();
});
