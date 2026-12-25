import { afterEach, describe, expect, test } from "bun:test";

import { setSettings } from "../../core/settings";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { turnRef } from "../../voice-server/voice-turns";
import { searchPhone } from "./phone-search";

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

  test("deep tier maps voice hits, excludes deleted turns, and degrades gracefully on voice error", async () => {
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
      { deletedRefs: new Set(), voiceSearch: async () => [sampleHit] }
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

    // Deleted turn ref is excluded.
    const afterDelete = await searchPhone(
      { query: "kyoto", tier: "deep" },
      {
        deletedRefs: new Set([turnRef("conv_kyoto_1", 4)]),
        voiceSearch: async () => [sampleHit],
      }
    );
    expect(afterDelete.hits).toEqual([]);

    // Voice server error degrades gracefully with a notice.
    const failed = await searchPhone(
      { query: "kyoto", tier: "deep" },
      {
        deletedRefs: new Set(),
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
