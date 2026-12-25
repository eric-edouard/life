import { afterEach, describe, expect, test } from "bun:test";

import { setSettings } from "../../core/settings";
import type { Deletions } from "../../memory/corrections/deletions";
import { threadEntryRefOf } from "../../memory/refs/refs";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { searchPhone } from "./phone-search";

const emptyDeletions = (refs: string[] = []): Deletions => ({
  cuts: new Map(),
  obs: new Set(),
  refs: new Set(refs),
});

describe("searchPhone", () => {
  afterEach(() => {
    setSettings({ memory: null });
  });

  test("returns empty hits for blank queries without calling voice search", async () => {
    let called = false;
    const reply = await searchPhone(
      { query: "   ", tier: "deep" },
      {
        voiceSearch: async () => {
          called = true;
          return [];
        },
      }
    );
    expect(called).toBe(false);
    expect(reply).toEqual({ hits: [], tier: "deep" });
  });

  test("fast tier searches typed and spoken Life turns newest-first, handles null wakeStart, and excludes deleted turns", async () => {
    const rows = [
      {
        answer: "First Kyoto answer",
        id: 10,
        refs: "[]",
        wakeStart: null,
        words: "Kyoto flights",
      },
      {
        answer: "Deleted Kyoto note",
        id: 11,
        refs: "[]",
        wakeStart: "2026-12-21T08:00:00+07:00",
        words: "Kyoto deleted",
      },
      {
        answer: "Newest Kyoto answer",
        id: 12,
        refs: "[]",
        wakeStart: null,
        words: "Kyoto ryokan",
      },
    ];
    const reply = await searchPhone(
      { query: "kyoto", tier: "fast" },
      {
        deletions: emptyDeletions([threadEntryRefOf(11)]),
        readThreadRows: () => rows,
      }
    );
    expect(reply.tier).toBe("fast");
    expect(reply.hits.map((h) => h.turnId)).toEqual([12, 10]);
    expect(reply.hits[0]).toMatchObject({
      at: "",
      id: "thread:12",
      kind: "life_turn",
      snippet: "Newest Kyoto answer",
      title: "Kyoto ryokan",
      turnId: 12,
    });
  });

  test("deep tier maps voice hits, excludes deleted turns across turn range, and degrades gracefully on voice error", async () => {
    const sampleHit = {
      capturedFrom: "2026-12-20T09:15:00+07:00",
      conversationId: "conv_kyoto_1",
      firstTurn: 4,
      jobId: "job_1",
      lastTurn: 6,
      speakers: ["Maya", "Sam"],
      text: "If we do Kyoto first we can take the early train back.",
    };

    const ok = await searchPhone(
      { query: "kyoto", tier: "deep" },
      { deletions: emptyDeletions(), voiceSearch: async () => [sampleHit] }
    );
    expect(ok.tier).toBe("deep");
    expect(ok.hits).toHaveLength(1);
    expect(ok.hits[0]).toMatchObject({
      conversationId: "conv_kyoto_1",
      firstTurn: 4,
      id: "voice:conv_kyoto_1:4",
      kind: "transcript",
      lastTurn: 6,
      title: "Maya, Sam · Pendant",
    });
    expectWire("search_phone", ok);

    // Deleted turn ref inside firstTurn..lastTurn is excluded via shownVoiceHitsOf.
    const afterDelete = await searchPhone(
      { query: "kyoto", tier: "deep" },
      {
        deletions: emptyDeletions(["job_1:5"]),
        voiceSearch: async () => [sampleHit],
      }
    );
    expect(afterDelete.hits).toEqual([]);

    // Voice server error degrades gracefully with a notice.
    const failed = await searchPhone(
      { query: "kyoto", tier: "deep" },
      {
        deletions: emptyDeletions(),
        voiceSearch: async () => {
          throw new Error("voice server offline");
        },
      }
    );
    expect(failed.hits).toEqual([]);
    expect(failed.notices).toEqual([
      "Spoken transcripts are temporarily unavailable.",
    ]);
  });

  test("deep tier skips voice search when voice source is hidden", async () => {
    setSettings({ memory: { hiddenSources: ["voice"] } });

    let called = false;
    const reply = await searchPhone(
      { query: "kyoto", tier: "deep" },
      {
        deletions: emptyDeletions(),
        voiceSearch: async () => {
          called = true;
          return [];
        },
      }
    );
    expect(called).toBe(false);
    expect(reply.hits).toEqual([]);
    expect(reply.notices).toEqual(["Voice transcripts are hidden in Privacy."]);
  });
});
