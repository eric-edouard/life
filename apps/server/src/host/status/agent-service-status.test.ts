import { afterEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { writeJson } from "../../core/files";
import { AGENT_SERVICE_PARKED } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { agentServiceCard } from "./agent-service-status";

// A made-up failure of a made-up store step, against a helper started at 10:00.

const SINCE = new Date("2026-12-08T10:00:00.000Z");
const ERROR = "store step made-up: no such column: made_up";
const card = (parkedAt: string, now: string) => {
  writeJson(AGENT_SERVICE_PARKED, { at: parkedAt, error: ERROR });
  return agentServiceCard(Date.parse(now));
};

afterEach(() => {
  setSettings({ agentService: null });
  rmSync(AGENT_SERVICE_PARKED, { force: true });
});

test("store-step-park-reported: a store step that failed since the helper started turns the card red with its error, days later too (#2630); one before does not", async () => {
  setSettings({ agentService: {} });
  const live = spyOn(await import("../../core/lock"), "holder").mockReturnValue(
    {
      note: "",
      pid: String(process.pid),
      since: SINCE,
    }
  );
  try {
    const red = {
      at: "2026-12-08T10:00:00.000Z",
      headline: ERROR,
      tone: "bad",
      word: "store step failed",
    };
    expect(
      card("2026-12-08T10:00:00.000Z", "2026-12-08T11:00:00.000Z")
    ).toMatchObject(red);
    // Parked for two days, no one having started it again: still red, still why.
    expect(
      card("2026-12-08T10:00:00.000Z", "2026-12-10T11:00:00.000Z")
    ).toMatchObject(red);
    expect(
      card("2026-12-08T09:59:59.000Z", "2026-12-08T11:00:00.000Z")
    ).toMatchObject({ tone: "idle", word: "0 active" });
    setSettings({ agentService: null });
    expect(
      card("2026-12-08T10:30:00.000Z", "2026-12-08T11:00:00.000Z")
    ).toMatchObject({ tone: "idle", word: "off" });
  } finally {
    live.mockRestore();
  }
});
