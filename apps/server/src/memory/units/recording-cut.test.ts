import { afterAll, beforeAll, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";

import { setSettings, settings } from "../../core/settings";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore } from "../../voice-server/voice-store";
import { cutOf } from "../corrections/deletions";
import { readFetch } from "../lookups/words";
import { openById } from "../reads/open-by-id";
import { CORRECTIONS } from "../store/memory-paths";
import { NOT_TIMED, WITHIN_REFUSED, wordsWithin } from "./recording-cut";

// A recording read cut to a call's exact span (life#875): nothing said before or after the call comes back.
// Made-up call and recording: 10:00:00 to 10:10:00, each turn its start, end, words and their timings.

const CALL = {
  at: "2026-10-14T10:00:00.000Z",
  until: "2026-10-14T10:10:00.000Z",
};
const TURNS: [string, string, string, number[][]?][] = [
  ["2026-10-14T09:59:30.000Z", "2026-10-14T09:59:40.000Z", "Room before"],
  [
    "2026-10-14T09:59:50.000Z",
    "2026-10-14T10:00:20.000Z",
    "Ringing hello",
    [
      [0, 5000, 7],
      [15_000, 25_000, 6],
    ],
  ],
  [
    "2026-10-14T10:05:00.000Z",
    "2026-10-14T10:05:10.000Z",
    "Call middle",
    [[0, 1000, 11]],
  ],
  [
    "2026-10-14T10:09:50.000Z",
    "2026-10-14T10:10:20.000Z",
    "Goodbye room after",
    [
      [0, 5000, 7],
      [21_000, 25_000, 5],
      [26_000, 30_000, 6],
    ],
  ],
  ["2026-10-14T10:09:58.000Z", "2026-10-14T10:10:05.000Z", "Untimed edge"],
  ["2026-10-14T10:10:30.000Z", "2026-10-14T10:10:40.000Z", "Room after"],
  // A legacy turn with no end stored: one word before hang-up, one after.
  [
    "2026-10-14T10:09:59.000Z",
    "",
    "Bye secret",
    [
      [0, 500, 3],
      [2000, 3000, 7],
    ],
  ],
  // A long turn into the call with no capture map: none of its words are read.
  ["2026-10-14T09:59:00.000Z", "2026-10-14T10:01:00.000Z", "Long room talk"],
];

const TIMED_TURNS = [
  {
    endAt: "2026-10-14T10:00:45.000Z",
    startAt: "2026-10-14T09:59:00.000Z",
    text: "Before welcome",
    words: [
      [0, 4000, 6],
      [65_000, 66_000, 8],
    ],
  },
  {
    endAt: "2026-10-14T10:00:01.000Z",
    startAt: "2026-10-14T09:59:40.000Z",
    text: "Hidden phrase",
    words: [],
  },
  {
    endAt: "2026-10-14T10:10:05.000Z",
    startAt: "2026-10-14T10:09:45.000Z",
    text: "Unplaced phrase",
    words: null,
  },
];
const timingRequests: boolean[] = [];
const server = voiceServer({
  "/transcription-jobs/job-call/transcript": () => ({
    turns: TURNS.map(([at, , text, words]) => ({
      captureTiming: words ? { at, text, words } : null,
      speakerId: null,
      text,
    })),
  }),
  "/transcription-jobs/job-edges/transcript": () => ({
    turns: [
      {
        captureTiming: {
          at: "2026-10-14T09:59:59.000Z",
          text: "early edge",
          words: [
            [0, 500, 6],
            [1000, 1000, 4],
          ],
        },
        speakerId: null,
        text: "early edge",
      },
      {
        captureTiming: {
          at: "2026-10-14T10:00:00.200Z",
          text: "inside room",
          words: [
            [0, 1000, 7],
            [1500, 1700, 4],
          ],
        },
        speakerId: null,
        text: "inside room",
      },
    ],
  }),
  "/transcription-jobs/job-legacy/transcript": () => ({
    turns: TURNS.map((turn) => ({ speakerId: null, text: turn[2] })),
  }),
  "/transcription-jobs/job-timed/transcript": (_, query) => {
    const timed = query.get("captureTiming") === "true";
    timingRequests.push(timed);
    return {
      turns: TIMED_TURNS.map(({ startAt, text, words }, index) => ({
        speakerId: null,
        text,
        ...(timed && {
          captureTiming: words && {
            at: startAt,
            text: index === 1 ? "" : text,
            words,
          },
        }),
      })),
    };
  },
});
afterAll(() => server.close());

const open = (jobId = "job-call") => {
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c-call")],
      turns: TURNS.map(([startAt, endAt], n) => ({
        ...turnFixture(n, startAt, null, null, "c-call"),
        endAt: endAt || startAt,
        jobId,
      })),
    })
  );
  voiceDbOf(store).run("update turns set end_at = null where turn_index = 6");
  return store;
};

test("cut to a call: 30 s before and after left out, inside kept, a crossing turn kept to its timed words inside", async () => {
  const read = await readFetch("c-call", undefined, 200, open, CALL);
  expect(read).toContain(`cut to ${CALL.at} until ${CALL.until}: 1–6 of 6`);
  expect(read).toContain("Call middle");
  expect(read).not.toContain("Room before");
  expect(read).not.toContain("Room after");
  expect(read).toContain("unknown:speaker: hello");
  expect(read).not.toContain("Ringing");
  expect(read).toContain("unknown:speaker: Goodbye");
  expect(read).not.toContain("room after");
  // A turn with no end stored is clipped too: its word after hang-up is not read.
  expect(read).toContain("unknown:speaker: Bye");
  expect(read).not.toContain("secret");
  // Untimed turns are left out even when they overlap the interval.
  expect(read).not.toContain("Untimed");
  expect(read).toContain(NOT_TIMED);
  expect(read).not.toContain("Long");
  expect(read.split(NOT_TIMED)).toHaveLength(3);
});

test("an older Voice server's unfiltered text stays out even when the turn is wholly inside", async () => {
  const before = server.seen.length;
  const old = () => open("job-legacy");
  const read = await readFetch("c-call", undefined, 200, old, CALL);
  expect(read).not.toContain("Call middle");
  expect(read).not.toContain("hello");
  expect(read).toContain(NOT_TIMED);
  expect(server.seen.slice(before).map((r) => r.path)).toEqual([
    "/transcription-jobs/job-legacy/transcript",
  ]);
});

const openTimed = () => {
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c-timed")],
      turns: [
        ...TIMED_TURNS.map(({ startAt, endAt }, n) => ({
          // The cached first turn looks enclosed; its rebuilt capture map starts before the call.
          ...turnFixture(n, n === 0 ? CALL.at : startAt, null, null, "c-timed"),
          endAt,
          jobId: "job-timed",
        })),
        turnFixture(0, "2026-10-14T10:10:30.000Z", null, null, "c-timed"),
      ],
    })
  );
  return store;
};

test("a cut reads beyond the playback preview and gives hidden turns no fallback", async () => {
  const before = timingRequests.length;
  const cut = await readFetch("c-timed", undefined, 200, openTimed, CALL);
  expect(cut).toContain("unknown:speaker: welcome");
  expect(cut).not.toContain("Before");
  expect(cut).not.toContain("Hidden phrase");
  expect(cut).not.toContain("Unplaced phrase");
  expect(cut.split(NOT_TIMED)).toHaveLength(2);
  await readFetch("c-timed", undefined, 3, openTimed);
  const requestsBefore = server.seen.length;
  const broad = await readFetch("c-timed", undefined, 3, openTimed, {
    at: "2026-10-14T09:58:00.000Z",
    until: "2026-10-14T10:11:00.000Z",
  });
  expect(broad).toContain("Before welcome");
  expect(broad).not.toContain("Hidden phrase");
  expect(broad).not.toContain("Unplaced phrase");
  expect(broad).toContain(NOT_TIMED);
  expect(server.seen.slice(requestsBefore).map((r) => r.path)).toEqual([
    "/transcription-jobs/job-timed/transcript",
  ]);
  expect(timingRequests.slice(before)).toEqual([true, false, true]);
});

test("cut to a call: a turn ref opens at the span's first turn, and a page on keeps the span", async () => {
  const first = await readFetch(
    "job-call:2@2026-10-14T10:05:00.000Z",
    undefined,
    1,
    open,
    CALL
  );
  expect(first).toContain("1–1 of 6");
  expect(first).toContain(NOT_TIMED);
  expect(first).toContain(
    `(more: fetch c-call --at ${CALL.at} --until ${CALL.until} --from-turn 1)`
  );
  // Page two through fetch's entry, from a caught-up store.
  const live = openStore();
  voiceDbOf(live).run("update feed_state set refolding = 0 where id = 1");
  apply(
    live,
    pageFixture({
      conversations: [conversation("c-call-live")],
      turns: TURNS.map(([startAt, endAt], n) => ({
        ...turnFixture(n, startAt, null, null, "c-call-live"),
        endAt: endAt || startAt,
        jobId: "job-call",
      })),
    })
  );
  live.close();
  const second = await openById(
    "c-call-live",
    1,
    1,
    () => Promise.resolve(""),
    undefined,
    CALL
  );
  expect(second).toContain("2–2 of 6");
  expect(second).toContain("hello");
});

test("only a recording takes a span", async () => {
  const refused = await Promise.all(
    ["msg:whatsapp|x", "person:test-ana/now"].map((id) =>
      openById(
        id,
        undefined,
        undefined,
        () => Promise.resolve(""),
        undefined,
        CALL
      )
    )
  );
  for (const r of refused) {
    expect(r).toContain(WITHIN_REFUSED);
  }
  expect(await readFetch("claude:abc", undefined, 200, open, CALL)).toContain(
    WITHIN_REFUSED
  );
});

test("a clip's words wholly inside a span, as spelled; an open side holds all; none without timings", () => {
  const timed = {
    at: CALL.at,
    text: "one two edge three",
    words: [
      [0, 1000, 3],
      [59_000, 61_000, 4],
      [60_000, 60_000, 5],
      [61_000, 62_000, 6],
    ],
  };
  const span = { at: CALL.at, until: "2026-10-14T10:01:00.000Z" };
  expect(wordsWithin(timed, span)).toBe("one");
  expect(wordsWithin(timed, { until: span.until })).toBe("one");
  expect(wordsWithin(timed, { at: "2026-10-14T10:00:59.000Z" })).toBe(
    "two edge three"
  );
  expect(wordsWithin({ ...timed, at: null }, span)).toBe("");
  expect(wordsWithin(null, span)).toBe("");
});

test("capture timing never restores deleted words", async () => {
  const correction = {
    at: "2026-11-24T09:00:00.000Z",
    cuts: [
      cutOf("job-call:1", "Ringing hello", 8, 13),
      cutOf("job-timed:0", "Before welcome", 7, 14),
    ],
    kind: "deleted",
    refs: ["job-timed:2"],
    said: "that goes",
    schemaVersion: 1,
    withSources: false,
  };
  try {
    writeFileSync(CORRECTIONS, `${JSON.stringify(correction)}\n`, {
      flag: "a",
    });
    const read = await readFetch("c-call", undefined, 200, open, CALL);
    // The saved deletion is measured against the original turn, so the cut never projects the word again.
    expect(read).not.toContain("hello");
    expect(read).not.toContain("Ringing");
    // The turns wholly inside the call are read as they were.
    expect(read).toContain("Call middle");
    expect(read).toContain("Goodbye");
    const timed = await readFetch("c-timed", undefined, 3, openTimed, CALL);
    expect(timed).not.toContain("welcome");
    expect(timed).not.toContain(NOT_TIMED);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("fetch keeps an instantaneous word at from and excludes a room word past a fractional hangup", async () => {
  const openEdges = () => {
    const store = voiceStore();
    apply(
      store,
      pageFixture({
        conversations: [conversation("c-edges")],
        turns: [
          {
            ...turnFixture(
              0,
              "2026-10-14T09:59:59.000Z",
              null,
              null,
              "c-edges"
            ),
            endAt: "2026-10-14T10:00:00.000Z",
            jobId: "job-edges",
          },
          {
            ...turnFixture(
              1,
              "2026-10-14T10:00:00.200Z",
              null,
              null,
              "c-edges"
            ),
            endAt: "2026-10-14T10:00:01.900Z",
            jobId: "job-edges",
          },
        ],
      })
    );
    return store;
  };
  // 1.6-second call: instantaneous word at 10:00:00.000Z is kept, room word at 1.7–1.9s is excluded.
  const cut = await readFetch("c-edges", undefined, 200, openEdges, {
    at: "2026-10-14T10:00:00.000Z",
    until: "2026-10-14T10:00:01.600Z",
  });
  expect(cut).toContain("unknown:speaker: edge");
  expect(cut).not.toContain("early");
  expect(cut).toContain("unknown:speaker: inside");
  expect(cut).not.toContain("room");
});

beforeAll(() => setSettings({ sources: [...settings().sources, "voice"] }));

const instant = (n: number) =>
  new Date(Date.parse(CALL.at) + n * 1000).toISOString();

// One recording per turn so a page cannot inherit context from the same transcript by accident.
function lookupScene(texts: (string | null)[], during?: (i: number) => void) {
  const local = voiceServer(
    Object.fromEntries(
      texts.map((text, i) => [
        `/transcription-jobs/proof-${i}/transcript`,
        () => {
          during?.(i);
          if (text === null) return null;
          const words = text
            .split(/(?= )/u)
            .map((word, n) => [n * 200, n * 200 + 100, word.length]);
          return {
            turns: [
              {
                speakerId: null,
                text,
                captureTiming: text.startsWith("untimed")
                  ? null
                  : { at: instant(i), text, words },
              },
            ],
          };
        },
      ])
    )
  );
  const read = () => {
    const store = voiceStore();
    apply(
      store,
      pageFixture({
        conversations: [conversation("c-proof")],
        turns: texts.map((_, i) => ({
          ...turnFixture(0, instant(i), null, null, "c-proof"),
          jobId: `proof-${i}`,
          endAt: instant(i + 0.95),
        })),
      })
    );
    return store;
  };
  return { ...local, read };
}

test("fetch masks before paging and clipping without returning the lead or shifting source refs", async () => {
  const s = lookupScene([
    "Earlier login code",
    "836201. Meet at noon",
    "Password:",
    "syntheticviolet",
    "OTP: 915721. Coffee",
    "🌿 Meet tomorrow.",
  ]);
  try {
    const refs: string[] = [];
    const page = await readFetch("c-proof", 1, 1, s.read, {
      spokenEvidence: (_, ids) => {
        refs.push(...ids);
        return new Map();
      },
    });
    expect(refs).toEqual([`proof-1:0@${instant(1)}`]);
    expect(page).toContain("2–2 of 6");
    expect(page).toContain("--from-turn 2");
    const timed = await readFetch("c-proof", 0, 1, s.read, {
      at: instant(1),
      until: instant(2),
    });
    for (const result of [page, timed]) {
      expect(result).not.toContain("836201");
      expect(result).not.toContain("Earlier");
      expect(result).toContain("Meet at noon");
    }
    const password = await readFetch("c-proof", 3, 1, s.read);
    expect(password).not.toContain("syntheticviolet");
    expect(password).toContain("[secret removed]");
    const clip = await readFetch("c-proof", 0, 1, s.read, {
      at: instant(4.15),
      until: instant(5),
    });
    expect(clip).not.toContain("915721");
    expect(clip).toContain("[line removed");
    const benign = await readFetch("c-proof", 0, 1, s.read, {
      at: instant(5.15),
      until: instant(6),
    });
    expect(benign).toContain("Meet tomorrow.");
    expect(benign).not.toContain("🌿");
  } finally {
    s.close();
  }
});

test("fetch bounds prior jobs and carries prompts through silence and untimed turns", async () => {
  for (const gap of [4, 5]) {
    const s = lookupScene([
      "Password:",
      ...Array.from({ length: gap }, () => " "),
      "untimed",
      "violetsecret",
      "Meet tomorrow",
    ]);
    try {
      const page = await readFetch("c-proof", gap + 1, 1, s.read);
      expect(page).not.toContain("untimed");
      expect(s.seen.length).toBe(6);
      const before = s.seen.length;
      const clip = await readFetch("c-proof", 0, 3, s.read, {
        at: instant(gap + 1),
      });
      expect(s.seen.length - before).toBe(8);
      expect(clip).toContain(NOT_TIMED);
      expect(clip).not.toContain("violetsecret");
      expect(clip).toContain("Meet tomorrow");
    } finally {
      s.close();
    }
  }
});

test("fetch rechecks visibility and cuts after loading earlier context", async () => {
  const sources = settings().sources;
  let hide = false;
  const s = lookupScene(["prior words", "visible removed"], (i) => {
    if (i !== 0) return;
    if (hide) setSettings({ sources: [] });
    else
      writeFileSync(
        CORRECTIONS,
        `${JSON.stringify({
          at: instant(0),
          cuts: [cutOf("proof-1:0", "visible removed", 8, 15)],
          kind: "deleted",
          refs: ["proof-0:0"],
          said: "that goes",
          schemaVersion: 1,
          withSources: false,
        })}\n`,
        { flag: "a" }
      );
  });
  try {
    const page = await readFetch("c-proof", 1, 1, s.read);
    expect(page).toContain("visible");
    expect(page).not.toContain("removed");
    expect(page).not.toContain("prior words");
    hide = true;
    expect(await readFetch("c-proof", 1, 1, s.read)).not.toContain("visible");
  } finally {
    s.close();
    setSettings({ sources });
    rmSync(CORRECTIONS, { force: true });
  }
});

test("timed fetch protects values after untimed and partially cut prompts", async () => {
  const prompt = "Aside Password:";
  const s = lookupScene([
    "untimed login code",
    "836201. Meet at noon. 4111111111111111",
    prompt,
    "syntheticviolet. 4111111111111111",
    "Meet tomorrow",
  ]);
  try {
    writeFileSync(
      CORRECTIONS,
      `${JSON.stringify({
        at: instant(0),
        cuts: [cutOf("proof-2:0", prompt, 0, 5)],
        kind: "deleted",
        refs: [],
        said: "that goes",
        schemaVersion: 1,
        withSources: false,
      })}\n`,
      { flag: "a" }
    );
    const code = await readFetch("c-proof", 0, 1, s.read, { at: instant(1) });
    const password = await readFetch("c-proof", 0, 2, s.read, {
      at: instant(3),
    });
    const together = await readFetch("c-proof", 0, 5, s.read, {
      at: instant(0),
    });
    for (const result of [password, together]) {
      expect(result).not.toContain("syntheticviolet");
      expect(result).not.toContain("Aside");
      expect(result).not.toContain("4111111111111111");
      expect(result).toContain("Meet tomorrow");
    }
    for (const result of [code, together]) {
      expect(result).not.toContain("836201");
      expect(result).not.toContain("untimed login");
      expect(result).toContain("Meet at noon");
    }
  } finally {
    s.close();
    rmSync(CORRECTIONS, { force: true });
  }
});

test("blank, missing and fully cut pages advance to later speech without showing omitted turns", async () => {
  const text = "Forgotten words";
  const s = lookupScene(["", null, text, "Meet by the river", ""]);
  try {
    writeFileSync(
      CORRECTIONS,
      `${JSON.stringify({ at: instant(0), cuts: [cutOf("proof-2:0", text, 0, text.length)], kind: "deleted", refs: [], said: "that goes", schemaVersion: 1, withSources: false })}\n`,
      { flag: "a" }
    );
    for (let i = 0; i < 3; i++) {
      const page = await readFetch("c-proof", i, 1, s.read);
      expect(page).toContain(`--from-turn ${i + 1})`);
      expect(page).not.toContain(text);
      expect(page).not.toContain("river");
    }
    const next = await readFetch("c-proof", 3, 1, s.read);
    expect(next).toContain("Meet by the river");
    expect(next).not.toContain(text);
    expect(next).toContain("--from-turn 4");
    const last = await readFetch("c-proof", 4, 1, s.read);
    expect(last).toContain("no words");
    expect(last).not.toContain("--from-turn");
  } finally {
    s.close();
    rmSync(CORRECTIONS, { force: true });
  }
});
