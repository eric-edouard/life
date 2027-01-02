import { afterEach, describe, expect, test } from "bun:test";

import { setSettings } from "../../core/settings";
import type { Deletions } from "../../memory/corrections/deletions";
import {
  hiddenSubjectsOf,
  isPersonHidden,
  isRefHidden,
} from "../../memory/reads/hidden-visibility";
import { threadEntryRefOf } from "../../memory/refs/refs";
import { voiceUnitId } from "../../memory/units/unit-ids";
import { expectWire } from "../../test-data/connector/wire-fixture";
import { searchPhone } from "./phone-search";
import type { PhoneSearchVisibility } from "./phone-search";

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
      exact: true,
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
        voiceSearch: () => Promise.resolve([sampleHit]),
      }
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
        voiceSearch: () => Promise.resolve([sampleHit]),
      }
    );
    expect(afterDelete.hits).toEqual([]);

    // Deleted conversation-day voice unit is also excluded via shownVoiceHitsOf.
    const afterUnitDelete = await searchPhone(
      { query: "kyoto", tier: "deep" },
      {
        deletions: emptyDeletions([voiceUnitId("conv_kyoto_1", "2026-12-20")]),
        voiceSearch: () => Promise.resolve([sampleHit]),
      }
    );
    expect(afterUnitDelete.hits).toEqual([]);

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

  test("fast tier brings matters and projects first; memory and meaning bring mail, notes and photos, and say when they could not look", async () => {
    const fast = await searchPhone(
      { query: "harbour", tier: "fast" },
      {
        deletions: emptyDeletions(),
        nameSearch: () =>
          Promise.resolve([
            {
              at: "2026-12-20T09:00:00.000Z",
              id: "matter_aaaaaaaaaaa1",
              isClosed: true,
              kind: "matter",
              snippet: "Pay the harbour deposit",
              title: "Harbour deposit",
            },
          ]),
        readThreadRows: () => [],
        screenSearch: () => Promise.resolve([]),
      }
    );
    expect(fast.hits).toEqual([
      {
        at: "2026-12-20T09:00:00.000Z",
        id: "matter_aaaaaaaaaaa1",
        isClosed: true,
        kind: "matter",
        snippet: "Pay the harbour deposit",
        title: "Harbour deposit",
      },
    ]);
    const asked: unknown[] = [];
    const mail = {
      at: "2026-12-20T09:15:00.000Z",
      id: "msg:mail|m1",
      group: "mail|flat",
      kind: "mail" as const,
      personRef: "person:sam",
      snippet: "…whole of it today. The lease ends on Friday.",
      title: "The flat",
      who: "Sam Ode",
    };
    const memory = await searchPhone(
      { limit: 4, query: "lease", tier: "memory" },
      {
        memorySearch: (a) => {
          asked.push(a);
          return Promise.resolve({ hits: [mail] });
        },
      }
    );
    expect(asked).toEqual([{ byMeaning: false, limit: 4, query: "lease" }]);
    expect(memory).toEqual({
      hits: [
        {
          at: mail.at,
          group: mail.group,
          id: mail.id,
          kind: "mail",
          personRef: "person:sam",
          snippet: "…whole of it today. The lease ends on Friday.",
          title: "The flat",
          who: "Sam Ode",
        },
      ],
      tier: "memory",
    });
    expectWire("search_phone_memory", memory);
    const down = await searchPhone(
      { query: "lease", tier: "meaning" },
      {
        memorySearch: () =>
          Promise.resolve({ hits: [], isMeaningDown: true as const }),
      }
    );
    expect(down.notices).toEqual([
      "Searching by meaning is temporarily unavailable.",
    ]);
    const failed = await searchPhone(
      { query: "lease", tier: "memory" },
      { memorySearch: () => Promise.reject(new Error("worker stopped")) }
    );
    expect(failed).toEqual({
      hits: [],
      notices: ["Mail, notes and photos are temporarily unavailable."],
      tier: "memory",
    });
  });

  test("a misspelt word finds, in each kind that holds none, what holds it as his memory spells it, and says so", async () => {
    const asked: [string, string][] = [];
    const hitOf = (kind: "matter" | "project", title: string) => ({
      at: "",
      id: title,
      kind,
      snippet: "",
      title,
    });
    const deps = {
      deletions: emptyDeletions(),
      memorySearch: ({ query }: { query: string }) => {
        asked.push(["memory", query]);
        return Promise.resolve({ hits: [] });
      },
      nameSearch: (query: string) =>
        Promise.resolve(
          query === "leese"
            ? [hitOf("project", "Leese and Co")]
            : [hitOf("matter", "The lease"), hitOf("project", "Lease papers")]
        ),
      readThreadRows: () => [
        {
          answer: "The lease ends in May.",
          asked_at: "2031-01-02T08:00:00+07:00",
          id: 5,
          refs: "[]",
          words: "When does it end?",
        },
      ],
      respell: (query: string) =>
        Promise.resolve(query === "leese" ? "lease" : undefined),
      screenSearch: () => Promise.resolve([]),
      voiceSearch: (query: string) => {
        asked.push(["voice", query]);
        const said = (id: string, text: string) => ({
          capturedFrom: "2031-01-02T08:00:00+07:00",
          conversationId: id,
          exact: text.includes(query),
          firstTurn: 1,
          jobId: id,
          lastTurn: 1,
          speakers: ["Sam"],
          text,
        });
        return Promise.resolve(
          query === "leese"
            ? [said("near", "Rent and such."), said("exact", "Call Mr Leese.")]
            : [said("meant", "The lease."), said("exact", "Call Mr Leese.")]
        );
      },
    };
    const fast = await searchPhone({ query: "leese", tier: "fast" }, deps);
    expect(fast.spelled).toBe("lease");
    expect(fast.hits.map((h) => h.title)).toEqual([
      "Leese and Co",
      "The lease",
      "When does it end?",
    ]);
    const typed = await searchPhone({ query: "lease", tier: "fast" }, deps);
    expect(typed.spelled).toBeUndefined();
    await searchPhone({ query: "leese", tier: "memory" }, deps);
    await searchPhone({ query: "leese", tier: "meaning" }, deps);
    // Said just as he typed it comes first, then what he meant.
    const deep = await searchPhone({ query: "leese", tier: "deep" }, deps);
    expect(deep.hits.map((h) => h.conversationId)).toEqual(["exact", "meant"]);
    // By meaning, only the words he meant are asked for.
    expect(asked).toEqual([
      ["memory", "leese"],
      ["memory", "lease"],
      ["memory", "lease"],
      ["voice", "leese"],
      ["voice", "lease"],
    ]);
    // Not looked through for what he meant: said, never "Nothing found".
    const missed = await searchPhone(
      { query: "leese", tier: "memory" },
      {
        ...deps,
        memorySearch: ({ query }) =>
          query === "leese"
            ? Promise.resolve({ hits: [] })
            : Promise.reject(new Error("worker stopped")),
      }
    );
    expect(missed.notices).toEqual([
      "Mail, notes and photos are temporarily unavailable.",
    ]);
  });

  test("filters Life turns and transcripts referencing hidden people, chats, or matters", async () => {
    const marks = {
      chats: { "chat:whatsapp|secret": { hiddenInLife: true as const } },
      matters: { matter_hidden: { hiddenInLife: true as const } },
      people: { "person:maya": { hiddenInLife: true as const } },
    };
    const hidden = hiddenSubjectsOf(marks);
    const canon = (r: string) => r;
    const visibility: PhoneSearchVisibility = {
      hidden,
      isMatterIdHidden: (id) => hidden.matters.has(id ?? ""),
      isPersonHidden: (ref) => isPersonHidden(hidden, canon, ref),
      isRefHidden: (ref) => isRefHidden(hidden, canon, ref),
      people: {
        resolve: (name) =>
          name.toLowerCase() === "maya" ? "person:maya" : null,
      },
    };

    const fast = await searchPhone(
      { query: "kyoto", tier: "fast" },
      {
        deletions: emptyDeletions(),
        readThreadRows: () => [
          {
            answer: "Hidden person Kyoto plan",
            asked_at: "2026-12-21T08:00:00+07:00",
            id: 1,
            refs: JSON.stringify(["person:maya"]),
            words: "Kyoto with Maya",
          },
          {
            answer: "Hidden chat Kyoto plan",
            asked_at: "2026-12-21T08:05:00+07:00",
            id: 2,
            refs: JSON.stringify(["chat:whatsapp|secret"]),
            words: "Kyoto chat",
          },
          {
            answer: "Hidden matter Kyoto plan",
            asked_at: "2026-12-21T08:10:00+07:00",
            id: 3,
            refs: JSON.stringify(["matter_hidden"]),
            words: "Kyoto matter",
          },
          {
            answer: "Visible Kyoto plan",
            asked_at: "2026-12-21T08:15:00+07:00",
            id: 4,
            refs: JSON.stringify(["person:sam"]),
            words: "Kyoto with Sam",
          },
        ],
        screenSearch: () => Promise.resolve([]),
        visibility,
      }
    );
    expect(fast.hits.map((h) => h.turnId)).toEqual([4]);

    const deep = await searchPhone(
      { query: "kyoto", tier: "deep" },
      {
        deletions: emptyDeletions(),
        screenSearch: () => Promise.resolve([]),
        visibility,
        voiceSearch: () =>
          Promise.resolve([
            {
              capturedFrom: "2026-12-20T09:15:00+07:00",
              conversationId: "conv_hidden_speaker",
              exact: true,
              firstTurn: 1,
              jobId: "job_1",
              lastTurn: 2,
              speakers: ["Maya", "Sam"],
              text: "Kyoto secret with Maya.",
            },
            {
              capturedFrom: "2026-12-20T10:15:00+07:00",
              conversationId: "conv_visible",
              exact: true,
              firstTurn: 3,
              jobId: "job_2",
              lastTurn: 4,
              speakers: ["Sam"],
              text: "Kyoto public with Sam.",
            },
          ]),
      }
    );
    expect(deep.hits.map((h) => h.conversationId)).toEqual(["conv_visible"]);
  });

  test("skips screen search and emits a privacy notice when screen source is hidden", async () => {
    setSettings({ memory: { hiddenSources: ["screen"] } });
    let screenCalled = false;
    const fast = await searchPhone(
      { query: "stripe", tier: "fast" },
      {
        deletions: emptyDeletions(),
        readThreadRows: () => [],
        screenSearch: () => {
          screenCalled = true;
          return Promise.resolve([]);
        },
      }
    );
    expect(screenCalled).toBe(false);
    expect(fast.hits).toEqual([]);
    expect(fast.notices).toEqual(["Screen words are hidden in Privacy."]);

    const deep = await searchPhone(
      { query: "stripe", tier: "deep" },
      {
        deletions: emptyDeletions(),
        screenSearch: () => {
          screenCalled = true;
          return Promise.resolve([]);
        },
        voiceSearch: () => Promise.resolve([]),
      }
    );
    expect(screenCalled).toBe(false);
    expect(deep.hits).toEqual([]);
    expect(deep.notices).toEqual(["Screen words are hidden in Privacy."]);
  });

  test("degrades gracefully with a notice when screen search fails on fast or deep tier", async () => {
    const fast = await searchPhone(
      { query: "stripe", tier: "fast" },
      {
        deletions: emptyDeletions(),
        readThreadRows: () => [],
        screenSearch: () => Promise.reject(new Error("index locked")),
      }
    );
    expect(fast.hits).toEqual([]);
    expect(fast.notices).toEqual([
      "Remembered screen search is temporarily unavailable.",
    ]);

    const deep = await searchPhone(
      { query: "stripe", tier: "deep" },
      {
        deletions: emptyDeletions(),
        screenSearch: () => Promise.reject(new Error("embedder offline")),
        voiceSearch: () => Promise.resolve([]),
      }
    );
    expect(deep.hits).toEqual([]);
    expect(deep.notices).toEqual([
      "Remembered screen search is temporarily unavailable.",
    ]);
  });
});

test("only owner apps retain masked exact links on respelling, without forwarding match metadata", async () => {
  const hit = {
    capturedFrom: null,
    conversationId: "c-masked",
    jobId: "j-masked",
    firstTurn: 1,
    lastTurn: 2,
    speakers: ["Mira"],
    text: "[secret removed]\nMira: Meet at noon.",
    exact: true,
  };
  const deps = {
    deletions: emptyDeletions(),
    respell: () => Promise.resolve("lease"),
    voiceSearch: (query: string) =>
      Promise.resolve(query === "leese" ? [hit] : []),
    screenSearch: () => Promise.resolve([]),
  };
  const options = { query: "leese", tier: "deep" as const };
  const owner = { ...deps, ownerApp: true };
  const result = await searchPhone(options, owner);
  expect(result.hits).toHaveLength(1);
  expect(result.hits[0]).toMatchObject({
    conversationId: "c-masked",
    firstTurn: 1,
    lastTurn: 2,
    title: "Mira · Pendant",
  });
  expect(result.hits[0]?.snippet).toContain("[secret removed]");
  expect(result.hits[0]).not.toHaveProperty("exact");
  expect((await searchPhone(options, deps)).hits).toEqual([]);
  expect(
    (
      await searchPhone(options, {
        ...deps,
        respell: () => Promise.resolve(undefined),
      })
    ).hits
  ).toEqual([]);
  expect(
    (await searchPhone({ ...options, query: "other" }, owner)).hits
  ).toEqual([]);
  hit.exact = false;
  expect((await searchPhone(options, owner)).hits).toEqual([]);
  hit.exact = true;
  const shared = {
    ...deps,
    respell: () => Promise.resolve(undefined),
    voiceSearch: () => Promise.resolve([hit]),
  };
  expect(
    (await searchPhone({ ...options, query: "Mira" }, shared)).hits
  ).toHaveLength(1);
  expect(
    (await searchPhone({ ...options, query: "removed" }, shared)).hits
  ).toEqual([]);
  expect(
    (
      await searchPhone(options, {
        ...owner,
        deletions: emptyDeletions([hit.conversationId]),
      })
    ).hits
  ).toEqual([]);
});

test("voice hidden while deep search is in flight leaves no link", async () => {
  try {
    const reply = await searchPhone(
      { query: "noon", tier: "deep" },
      {
        ownerApp: true,
        screenSearch: () => Promise.resolve([]),
        respell: () => Promise.resolve(undefined),
        voiceSearch: () => {
          setSettings({ memory: { hiddenSources: ["voice"] } });
          return Promise.resolve([
            {
              capturedFrom: null,
              conversationId: "c-noon",
              exact: true,
              jobId: "j-noon",
              firstTurn: 0,
              lastTurn: 0,
              speakers: [],
              text: "meet at noon",
            },
          ]);
        },
      }
    );
    expect(reply.hits).toEqual([]);
  } finally {
    setSettings({ memory: null });
  }
});
