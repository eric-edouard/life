import { expect, spyOn, test } from "bun:test";

import { DAY, HOUR, MIN } from "../../core/clock";
import { WINDOWS } from "../../core/platform";
import { voiceServer } from "../../test-data/store-fixtures";
import { crashCard } from "../health/crash-card";
import { quietestAt, toneOf } from "../integrations/integration-health";
import { alertKeyOf, pastCards, redCards } from "../outputs/report";
import { hostPlatform } from "../platform/host-platform";
import * as macAccess from "../platform/mac-access";
import { snapshot } from "./snapshot";

// The regression case names this file: the rule now lives in `integration-health.ts`, the card that shows it here.
test("audit-6-line-account-id: a source with parts goes amber when one part is silent, even while another is receiving", () => {
  const now = Date.parse("2026-10-21T15:00:00.000Z");
  const ago = (ms: number) => new Date(now - ms).toISOString();
  const parts = [
    { at: ago(10 * MIN), label: "telegram" },
    { at: ago(4 * DAY), label: "line" },
  ];
  expect(
    toneOf(quietestAt({ at: ago(10 * MIN), parts }), 3 * DAY, now)
  ).toEqual({ tone: "warn", word: "silent" });
  expect(quietestAt({ at: ago(HOUR) })).toBe(ago(HOUR));
});

test(
  "every card on the status snapshot has its own id",
  async () => {
    const ids = (await snapshot()).map((c) => c.id);
    expect(ids.length).toBe(new Set(ids).size);
  },
  MIN
);

test(
  "a source Life can't read is red and says why, so the tick mails it; an import never run is idle, so it doesn't",
  async () => {
    // Full Disk Access is the test process's own, which differs by machine: granted here, so the source's cause shows.
    const fda = spyOn(macAccess, "readFullDiskAccess").mockReturnValue("done");
    // Past the Mac's cached reads (5 s), so they are taken again under the spy; short of the later tests' hour.
    const later = performance.now() + MIN;
    const timer = spyOn(performance, "now").mockReturnValue(later);
    try {
      const cards = await snapshot();
      const red = new Map(redCards(cards).map((c) => [c.id, c]));
      // The made-up data has no WhatsApp bridge, no WhatsApp archive and no repos folder; claude.ai is imported or not, by the tests before.
      expect(red.has("whatsapp")).toBe(true);
      expect(cards.find((c) => c.id === "whatsapp")?.headline).toBe(
        WINDOWS
          ? "WhatsApp not archived yet"
          : "Finish messaging setup on your computer."
      );
      expect(red.get("git")?.headline).not.toBe("unreadable");
      expect(red.has("claude")).toBe(false);
    } finally {
      fda.mockRestore();
      timer.mockRestore();
    }
  },
  MIN
);

test(
  "143-email-card: the Email card follows the nightly report’s account: sending with one, kept on the Mac without",
  async () => {
    const { setSettings, settings } = await import("../../core/settings");
    const { nightlyReportAccount } = settings();
    const email = async () => (await snapshot()).find((c) => c.id === "email");
    try {
      setSettings({ nightlyReportAccount: "owner@example.com" });
      expect(await email()).toMatchObject({ tone: "ok", word: "sending" });
      setSettings({ nightlyReportAccount: undefined });
      expect(await email()).toMatchObject({
        tone: "idle",
        word: `kept on the ${hostPlatform.computerWord}`,
      });
    } finally {
      setSettings({ nightlyReportAccount });
    }
  },
  MIN
);

test(
  "a phone silent 12 h is red, so the tick mails it: its app or its way to lifelog is down, not him quiet",
  async () => {
    const knownAt = new Date(Date.now() - 13 * HOUR).toISOString();
    let phoneHeartbeats = [{ observedAt: knownAt }];
    const server = voiceServer({
      "/status/live": () => ({
        pendant: { knownAt, recording: "recording" },
        phoneHeartbeats,
      }),
    });
    // Past the snapshot's cache of the voice server's status, which earlier tests filled.
    let later = performance.now() + DAY;
    const timer = spyOn(performance, "now").mockImplementation(() => later);
    const word = async () =>
      redCards(await snapshot()).find((c) => c.id === "pendant")?.word;
    try {
      expect(await word()).toBe("phone not reporting");
      // Regression case: phone-heartbeats-hide-each-other. The phone that has the Pendant is off, another reports.
      phoneHeartbeats = [
        { observedAt: new Date(Date.now() - MIN).toISOString() },
        { observedAt: knownAt },
      ];
      later += MIN;
      expect(await word()).not.toBe("phone not reporting");
    } finally {
      timer.mockRestore();
      server.close();
    }
  },
  MIN
);

// 20 Nov 2026: the agent service crashed once every 7 s for 67 minutes, and only "Agents not running" was mailed.
test(
  "a crash loop is red, so the tick mails it, naming the helper; a crash alone is amber",
  async () => {
    const { log } = await import("../../core/log");
    // Past the snapshot's cache of the log, which earlier tests filled.
    let later = performance.now() + 2 * DAY;
    const timer = spyOn(performance, "now").mockImplementation(() => later);
    const crash = () =>
      log("run.error", {
        command: "agent-service",
        error: "TypeError: x is not a function",
        step: "crash",
      });
    const card = async () => (await snapshot()).find((c) => c.id === "crashes");
    try {
      crash();
      expect(await card()).toMatchObject({ tone: "warn" });
      for (const _ of [1, 2, 3, 4]) {
        crash();
      }
      later += HOUR;
      const red = redCards(await snapshot()).find((c) => c.id === "crashes");
      expect(red).toMatchObject({
        headline: "Agent service crashed 5 times in 30 min",
        word: "looping",
      });
    } finally {
      timer.mockRestore();
    }
  },
  MIN
);

// A loop between two ticks: amber by the 11:00 tick, still mailed once that day.
test("a crash loop that fell between two ticks is still in the alert", () => {
  const crashes = ["10:27", "10:28", "10:29", "10:31", "10:32"].map((t) => ({
    at: `2026-11-20T${t}:00.000Z`,
    command: "agent-service",
    kind: "run.error",
    step: "crash",
  }));
  const at = (t: string) => Date.parse(`2026-11-20T${t}:00.000Z`);
  expect(crashCard(crashes.slice(0, 3), at("10:30")).tone).toBe("warn");
  expect(redCards([crashCard(crashes.slice(0, 3), at("10:30"))])).toEqual([]);
  expect(crashCard(crashes, at("10:32")).tone).toBe("bad");
  const later = crashCard(crashes, at("11:00"));
  expect(later).toMatchObject({
    at: crashes[4]?.at,
    headline: "Agent service crashed 5 times in 30 min",
    tone: "warn",
    word: "looped",
  });
  expect(redCards([later])).toEqual([]);
  expect(pastCards([later])).toEqual([later]);
  // Mailed under its own day, the same key red or over, never the next day's.
  const key = alertKeyOf(later, new Date("2026-11-21T09:00:00.000Z"));
  expect(key).toBe(alertKeyOf(crashCard(crashes, at("10:32")), new Date()));
  expect(key).toBe("alert/crashes/loop/2026-11-20");
});
