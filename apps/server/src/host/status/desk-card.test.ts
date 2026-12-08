import { afterEach, expect, spyOn, test } from "bun:test";
import { setSettings } from "../../core/settings";
import { deskCard } from "./desk-card";

// A made-up failure of a made-up store step, against a helper started at 10:00.

const SINCE = new Date("2026-12-08T10:00:00.000Z");
const failedAt = (at: string) => ({
  at,
  command: "desk",
  error: "store step made-up: no such column: made_up",
  kind: "run.error",
  step: "store_step",
});

afterEach(() => setSettings({ desk: null }));

test("store-step-park-reported: a store step that failed since the helper started turns the card red with its error; one before does not", async () => {
  setSettings({ desk: { runtimes: {} } });
  const live = spyOn(await import("../../core/lock"), "holder").mockReturnValue(
    {
      note: "",
      pid: String(process.pid),
      since: SINCE,
    }
  );
  try {
    const now = Date.parse("2026-12-08T11:00:00.000Z");
    expect(deskCard(now, [failedAt("2026-12-08T10:00:00.000Z")])).toMatchObject(
      {
        at: "2026-12-08T10:00:00.000Z",
        headline: "store step made-up: no such column: made_up",
        tone: "bad",
        word: "store step failed",
      }
    );
    expect(deskCard(now, [failedAt("2026-12-08T09:59:59.000Z")])).toMatchObject(
      { tone: "idle", word: "0 active" }
    );
    setSettings({ desk: null });
    expect(deskCard(now, [failedAt("2026-12-08T10:30:00.000Z")])).toMatchObject(
      { tone: "idle", word: "off" }
    );
  } finally {
    live.mockRestore();
  }
});
