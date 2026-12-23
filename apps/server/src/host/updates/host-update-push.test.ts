import { expect, spyOn, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HOUR, MIN } from "../../core/clock";
import { writeJson } from "../../core/files";
import { setSettings } from "../../core/settings";
import {
  notifyPhone,
  readPhonePushFailing,
} from "../../phone-push/voice-server-push";
import { WATCH_JOBS } from "../watcher/watch-jobs";
import { announceHostUpdate } from "./host-update-push";
import { reportHostUpdate, reportParkedUpdate } from "./host-update-report";

const START = 1_798_000_000_000;
const OFFER_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

function hostIn(dir: string) {
  const host = {
    announced: join(dir, "announced.json"),
    dir,
    isEnabled: () => true,
    isPaired: () => true,
    now: () => START,
    push: () => {
      pushes += 1;
      return Promise.resolve(accepts);
    },
  };
  let accepts = true;
  let pushes = 0;
  return {
    host,
    pushes: () => pushes,
    refuse: (isRefused: boolean) => {
      accepts = !isRefused;
    },
    status: (over: Record<string, unknown>, at = host.now()) =>
      writeJson(join(dir, "status.json"), {
        at,
        current: "1.0.0",
        phase: "desktop",
        platform: "mac",
        target: "1.1.0",
        ...over,
      }),
  };
}

test("host-update-push: only a fresh, undeferred update he can act on is announced", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-update-push-"));
  const h = hostIn(dir);
  try {
    expect(await announceHostUpdate(h.host)).toBe(false);
    for (const quiet of [
      { phase: "current", target: undefined },
      { target: "1.0.0" },
      { deferred: true },
      { phase: "downloading" },
      { phase: "waiting" },
      { phase: "updated" },
      { phase: "failed" },
    ]) {
      h.status(quiet);
      expect(await announceHostUpdate(h.host)).toBe(false);
    }
    h.status({}, START - 2 * MIN);
    expect(await announceHostUpdate(h.host)).toBe(false);
    h.status({});
    expect(
      await announceHostUpdate({ ...h.host, isEnabled: () => false })
    ).toBe(false);
    expect(await announceHostUpdate({ ...h.host, isPaired: () => false })).toBe(
      false
    );
    expect(h.pushes()).toBe(0);
    // A download he cancelled stored nothing: the version is still news.
    expect(await announceHostUpdate(h.host)).toBe(true);
    expect(h.pushes()).toBe(1);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("host-update-push: once per version, a refused one again after an hour, a newer one at once", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-update-push-"));
  const h = hostIn(dir);
  try {
    h.refuse(true);
    h.status({});
    expect(await announceHostUpdate(h.host)).toBe(false);
    expect(await announceHostUpdate(h.host)).toBe(false);
    expect(h.pushes()).toBe(1);
    h.refuse(false);
    h.host.now = () => START + HOUR;
    h.status({});
    expect(await announceHostUpdate(h.host)).toBe(true);
    h.host.now = () => START + 50 * HOUR;
    h.status({});
    expect(await announceHostUpdate(h.host)).toBe(false);
    expect(h.pushes()).toBe(2);
    h.status({ offerId: OFFER_ID, phase: "available", target: "1.2.0" });
    expect(await announceHostUpdate(h.host)).toBe(true);
    expect(h.pushes()).toBe(3);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("only-what-i-ask: no update push; the same version is announced once he leaves that level", async () => {
  const dir = mkdtempSync(join(tmpdir(), "life-update-push-"));
  const h = hostIn(dir);
  try {
    h.status({});
    setSettings({ preferences: { minInterruptImpact: "asked" } });
    expect(await announceHostUpdate(h.host)).toBe(false);
    expect(h.pushes()).toBe(0);
    setSettings({ preferences: { minInterruptImpact: "high" } });
    expect(await announceHostUpdate(h.host)).toBe(true);
    expect(h.pushes()).toBe(1);
  } finally {
    setSettings({ preferences: {} });
    rmSync(dir, { force: true, recursive: true });
  }
});

test("host-update-push-old-relay: a relay that refuses the new kind raises no broken-notifications ask", async () => {
  const call = await import("../../voice-server/voice-server-call");
  const missing = spyOn(call, "voiceServerMissing").mockReturnValue(undefined);
  const write = spyOn(call, "writeVoiceServer");
  try {
    write.mockResolvedValue({ sent: true });
    await notifyPhone({ kind: "hostUpdate.available" });
    expect(readPhonePushFailing()).toBeUndefined();
    write.mockResolvedValue({ reason: "400", sent: false });
    expect(await notifyPhone({ kind: "hostUpdate.available" })).toBe(false);
    expect(readPhonePushFailing()).toBeUndefined();
  } finally {
    missing.mockRestore();
    write.mockRestore();
  }
});

test("host-update-push: the watcher runs it every minute", () => {
  const job = WATCH_JOBS.find(({ name }) => name === "watch.host-update");
  expect(job?.every).toBe(MIN);
});

test("host-update-reported: each step and failure once, the new version's first run, never a reason", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-update-report-"));
  const h = hostIn(dir);
  const reports: unknown[] = [];
  const host = {
    dir,
    now: () => START,
    report: (event: unknown) => {
      reports.push(event);
    },
    reported: join(dir, "reported.json"),
  };
  const see = (over: Record<string, unknown>) => {
    h.status(over);
    reportHostUpdate(host);
    reportHostUpdate(host);
  };
  try {
    reportHostUpdate(host);
    expect(reports).toStrictEqual([]);
    see({});
    see({ phase: "downloading" });
    see({ phase: "failed", reason: "private detail" });
    see({ current: "1.1.0", phase: "current", target: undefined });
    const step = { event: "host_update_step", from: "1.0.0", to: "1.1.0" };
    expect(reports).toStrictEqual([
      { event: "host_update_step", step: "started", to: "1.0.0" },
      { ...step, step: "offered" },
      { ...step, step: "downloading" },
      "host_update_failed",
      { ...step, step: "started" },
    ]);
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});

test("host-update-parked-reported: a start that finds the update parked reports it once per attempt, and never throws", () => {
  const dir = mkdtempSync(join(tmpdir(), "life-update-parked-"));
  const reports: unknown[] = [];
  const host = {
    dir,
    now: () => START,
    report: (event: unknown) => {
      reports.push(event);
    },
    reported: join(dir, "reported.json"),
  };
  try {
    const parked = { id: "attempt-1", target: "1.2.0" };
    reportParkedUpdate(parked, dir, host);
    reportParkedUpdate(parked, dir, host);
    reportParkedUpdate({ ...parked, id: "attempt-2" }, dir, host);
    expect(reports).toEqual([
      "host_update_needs_help",
      "host_update_needs_help",
    ]);
    const broken = () => {
      throw new Error("disk full");
    };
    reportParkedUpdate({ ...parked, id: "attempt-3" }, dir, {
      ...host,
      report: broken,
    });
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
});
