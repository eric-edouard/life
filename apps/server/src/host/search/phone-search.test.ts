import { afterEach, describe, expect, test } from "bun:test";

import { setSettings } from "../../core/settings";
import type { Deletions } from "../../memory/corrections/deletions";
import { threadEntryRefOf } from "../../memory/refs/refs";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { searchPhone } from "./phone-search";

const emptyDeletions = (refs: string[] = []): Deletions => ({
  cuts: new Map(),
  hidden: new Map(),
  oldHashes: new Set(),
  refs: new Set(refs),
});

describe("searchPhone", () => {
  afterEach(() => {
    setSettings({ agentService: null, memory: null });
  });

  test("finds nothing in Life's answers, without failing, while agents are off", async () => {
    setSettings({ agentService: { off: true } });
    const reply = await searchPhone(
      { query: "kyoto", tier: "fast" },
      { deletions: emptyDeletions() }
    );
    expect(reply.hits).toEqual([]);
  });

  test("returns empty hits for blank queries without calling voice search", async () => {
    let called = false;
    const reply = await searchPhone(
      { query: "   ", tier: "deep" },
      {
        voiceSearch: () => {
          called = true;
          return Promise.resolve([]);
        },
      }
    );
    expect(called).toBe(false);
    expect(reply).toEqual({ hits: [], tier: "deep" });
  });

  test("fast tier searches typed and spoken Life turns newest-first, with when he asked and the words around the match, and excludes deleted turns", async () => {
    const rows = [
      {
        answer:
          "**Trains first.** They run all day and the last one leaves late in the evening from Kyoto station.\n\n```life:items\n[]\n```",
        asked_at: "2026-12-19T08:00:00+07:00",
        id: 10,
        refs: "[]",
        words: "Kyoto flights",
      },
      {
        answer: "Deleted Kyoto note",
        asked_at: "2026-12-20T08:00:00+07:00",
        id: 11,
        refs: "[]",
        words: "Kyoto deleted",
      },
      {
        answer: "Newest Kyoto answer",
        asked_at: "2026-12-21T08:00:00+07:00",
        id: 12,
        refs: "[]",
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
      at: "2026-12-21T08:00:00+07:00",
      id: "thread:12",
      kind: "life_turn",
      snippet: "Newest Kyoto answer",
      title: "Kyoto ryokan",
      turnId: 12,
    });
    expect(reply.hits[1]?.snippet).toBe("…in the evening from Kyoto station.");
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
      {
        deletions: emptyDeletions(),
        screenSearch: () =>
          Promise.resolve([
            {
              appName: "Safari",
              at: "2026-12-20T08:40:00+07:00",
              ref: "screen-words:42",
              snippet: "Kyoto to Osaka, early trains from 06:00",
              title: "Trains",
            },
          ]),
        voiceSearch: () => Promise.resolve([sampleHit]),
      }
    );
    expect(ok.tier).toBe("deep");
    expect(ok.hits.map((h) => h.kind)).toEqual(["transcript", "screen"]);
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
        voiceSearch: () => Promise.resolve([sampleHit]),
      }
    );
    expect(afterDelete.hits).toEqual([]);

    // Voice server error degrades gracefully with a notice.
    const failed = await searchPhone(
      { query: "kyoto", tier: "deep" },
      {
        deletions: emptyDeletions(),
        voiceSearch: () => Promise.reject(new Error("voice server offline")),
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
        voiceSearch: () => {
          called = true;
          return Promise.resolve([]);
        },
      }
    );
    expect(called).toBe(false);
    expect(reply.hits).toEqual([]);
    expect(reply.notices).toEqual(["Voice transcripts are hidden in Privacy."]);
  });

  test("fast and deep tiers surface screen hits with app, title, snippet, and screenRef", async () => {
    const sampleScreen = {
      appName: "Arc",
      at: "2026-11-10T14:22:00.000Z",
      ref: "screen-words:42",
      snippet: "Stripe webhook retry policy",
      title: "Stripe Docs",
    };
    const fast = await searchPhone(
      { query: "stripe", tier: "fast" },
      {
        deletions: emptyDeletions(),
        readThreadRows: () => [],
        screenSearch: () => Promise.resolve([sampleScreen]),
      }
    );
    expect(fast.hits).toEqual([
      {
        appName: "Arc",
        at: "2026-11-10T14:22:00.000Z",
        id: "screen-words:42",
        kind: "screen",
        screenRef: "screen-words:42",
        snippet: "Stripe webhook retry policy",
        title: "Arc · Stripe Docs",
      },
    ]);

    const deep = await searchPhone(
      { query: "payment retries", tier: "deep" },
      {
        deletions: emptyDeletions(),
        screenSearch: (_q, opts) =>
          Promise.resolve(opts?.semantic === true ? [sampleScreen] : []),
        voiceSearch: () => Promise.resolve([]),
      }
    );
    expect(deep.hits).toHaveLength(1);
    expect(deep.hits[0]?.kind).toBe("screen");
    expect(deep.hits[0]?.screenRef).toBe("screen-words:42");
  });
});
