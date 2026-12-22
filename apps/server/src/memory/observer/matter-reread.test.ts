import { expect, test } from "bun:test";

import type { FreshRead } from "../matters/matter-support";
import {
  citeUnitRefs,
  recordingPartOf,
  readSourceAgain,
  withoutLifeQuotesOn,
} from "./matter-reread";

// Regression case: mail-source-read-as-voice-turn
test("mail-source-read-as-voice-turn: mail refs with colons parse as messages, never voice turns", async () => {
  const read = await readSourceAgain({
    at: "2026-12-02T09:00:00Z",
    ref: "msg:gmail|190:1@2026-12-02T09:00:00Z",
  });
  expect(read).toBeUndefined();
});

// Regression case: observer-quotes-their-words
test("observer-quotes-their-words: summary-only quotes are dropped while their own words stay; citeUnitRefs rewrites unit citations", async () => {
  const readInRun = new Map<string, FreshRead>([
    [
      "ep_000000000001",
      { summary: "Plumber fixed the boiler.", text: "unrelated" },
    ],
    [
      "msg:whatsapp|m7",
      { summary: "Promised to pay", text: "No, let me pay for it." },
    ],
  ]);
  const cleaned = withoutLifeQuotesOn(
    [
      {
        at: "2026-12-02T09:00:00Z",
        quote: "Plumber fixed the boiler.",
        ref: "ep_000000000001",
      },
      {
        at: "2026-12-02T09:01:00Z",
        quote: "No, let me pay for it.",
        ref: "msg:whatsapp|m7",
      },
    ],
    readInRun
  );
  expect(cleaned[0]?.quote).toBeUndefined();
  expect(cleaned[1]?.quote).toBe("No, let me pay for it.");
  expect(readInRun.get("ep_000000000001")?.record).toBe("derived");

  const cited = await citeUnitRefs(
    [
      {
        at: "2026-12-02T09:00:00Z",
        quote: "We sent the invoice",
        ref: "unit_000000000001",
      },
    ],
    [],
    (req) =>
      Promise.resolve({
        fresh: { "msg:whatsapp|m42": { text: "We sent the invoice today." } },
        payload: {
          refs: ["msg:whatsapp|m42"],
          text: "We sent the invoice today.",
        },
        request: req,
        status: "ok",
      }),
    readInRun
  );
  expect(cited[0]?.ref).toBe("msg:whatsapp|m42");
});

// Regression case: matter-look-long-recording
test("matter-look-long-recording: what was said two hours in is read by its time, and a part cut short says where it stopped", () => {
  const start = Date.parse("2026-12-02T08:00:00.000Z");
  const lines = Array.from({ length: 1200 }, (_, i) => ({
    at: new Date(start + i * 6000).toISOString(),
    line: `P One: ${i === 1150 ? "there is your cash" : "and so we talked on ".repeat(5)}`,
    ref: `pendant-9:${i}@${new Date(start + i * 6000).toISOString()}`,
  }));
  const whole = recordingPartOf(lines, {});
  expect(whole.cutAt).toBeDefined();
  expect(whole.lines.some((l) => l.text.includes("cash"))).toBe(false);
  const rest = recordingPartOf(lines, { from: whole.cutAt });
  expect(rest.cutAt).toBeUndefined();
  expect(rest.lines.some((l) => l.text.includes("cash"))).toBe(true);
  expect(
    recordingPartOf(lines, { from: whole.cutAt, to: whole.cutAt }).lines.length
  ).toBeLessThan(12);
});
