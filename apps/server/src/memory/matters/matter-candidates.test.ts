import { expect, test } from "bun:test";

import { EMBEDDER_MODEL } from "../../core/embedder";
import { matterNowFixture } from "../../test-data/test-matters";
import { readMatterCandidates } from "./matter-candidates";

const matter = matterNowFixture({
  at: "2026-12-01T10:00:00.000Z",
  delivery: "offer",
  evidence: "strong",
  goal: "Fix the garden gate",
  id: "matter_aaaaaaaaaaaa",
  impact: "medium",
  matterKey: "gate:garden",
  people: ["person:test-one"],
  primary: {
    at: "2026-12-01T09:00:00.000Z",
    channel: "whatsapp",
    quote: "The garden gate is broken again",
    ref: "msg:whatsapp|g1",
  },
  steps: [],
  title: "Garden gate",
});

test("a query embed past its timeout ranks by words and keeps the passages it embedded", async () => {
  const passages: string[] = [];
  const embedder = {
    embed: (texts: string[], as: "passage" | "query") => {
      if (as === "query") {
        return Promise.reject(new DOMException("timed out", "TimeoutError"));
      }
      passages.push(...texts);
      return Promise.resolve(texts.map(() => [1, 0]));
    },
    model: EMBEDDER_MODEL,
  };
  const items = [
    {
      at: "2026-12-02T09:00:00.000Z",
      channel: "whatsapp",
      people: [],
      ref: "msg:whatsapp|g2",
      text: "the garden gate again",
    },
  ];
  expect(await readMatterCandidates(items, [matter], embedder)).toEqual([
    matter,
  ]);
  await readMatterCandidates(items, [matter], embedder);
  expect(passages).toHaveLength(1);
});
