import { expect, test } from "bun:test";
import {
  citeUnitRefs,
  readSourceAgain,
  withoutLifeQuotesOn,
} from "./matter-reread";
import type { FreshRead } from "./matter-support";

// Regression case: mail-source-read-as-voice-turn
test("mail-source-read-as-voice-turn: mail refs with colons parse as messages, never voice turns", async () => {
  const read = await readSourceAgain({
    at: "2026-12-02T09:00:00Z",
    ref: "msg:gmail|190:1@2026-12-02T09:00:00Z",
  });
  expect(read).toBeUndefined();
});

test("withoutLifeQuotesOn strips summary-only quotes and marks the read derived; citeUnitRefs rewrites unit citations", async () => {
  const readInRun = new Map<string, FreshRead>([
    [
      "ep_000000000001",
      { summary: "Plumber fixed the boiler.", text: "unrelated" },
    ],
  ]);
  const cleaned = withoutLifeQuotesOn(
    [
      {
        at: "2026-12-02T09:00:00Z",
        quote: "Plumber fixed the boiler.",
        ref: "ep_000000000001",
      },
    ],
    readInRun
  );
  expect(cleaned[0]?.quote).toBeUndefined();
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
