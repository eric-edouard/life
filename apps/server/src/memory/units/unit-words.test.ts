import { afterAll, beforeAll, expect, test } from "bun:test";

import { setSettings, settings } from "../../core/settings";
import { unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { apply } from "../../voice-server/voice-server-feed";
import { readConversations } from "../../voice-server/voice-turns";
import { OWNER } from "../identity/read-truth";
import { readFetch } from "../lookups/words";
import { time } from "../time/zone-store";
import { spokenLines, transcripts, voiceLines, voiceText } from "./unit-words";
import { conversationLabel, MARKED } from "./units";
import { voiceUnitsOf } from "./voice-units";

const words = ["Allo", "Salut", "", "Fin"];
let server: ReturnType<typeof voiceServer> | undefined;
afterAll(() => server?.close());

const serverOf = () => {
  server ??= voiceServer({
    "/transcription-jobs/job-0/transcript": () => ({
      turns: Array.from({ length: 8 }, (_, n) => ({
        speakerId: null,
        text: `Earlier ${n}`,
      })),
    }),
    "/transcription-jobs/job-1/transcript": () => ({
      turns: words.map((text) => ({ speakerId: "speaker_0", text })),
    }),
  });
  return server;
};

/** A fresh store: four turns of conversation c1 (one named, one with no words). */
const open = () => {
  serverOf();
  const store = voiceStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1")],
      turns: [
        turnFixture(0, "2026-10-14T10:00:00.000Z", null, null),
        turnFixture(1, "2026-10-14T10:01:00.000Z", "p1", "Plumber"),
        turnFixture(2, "2026-10-14T10:02:00.000Z", null, null),
        turnFixture(3, "2026-10-14T10:06:00.000Z", null, null),
      ],
    })
  );
  return store;
};

// 28 Dec 2026: an agent's answer was cut at its budget after the page was made, losing the line that says how to go on.
test("fetch: a page ends inside the caller's characters and its way on reaches every turn", async () => {
  for (const maxChars of [330, 400, 600]) {
    const seen: string[] = [];
    let from: number | undefined = 0;
    for (let pages = 0; from !== undefined && pages < 9; pages += 1) {
      const page: string = await readFetch("c1", from, 200, open, { maxChars });
      expect(page.length).toBeLessThanOrEqual(maxChars);
      seen.push(...(page.match(/Allo|Salut|Fin/gu) ?? []));
      const next: string | undefined = /--from-turn (\d+)\)/u.exec(page)?.[1];
      from = next === undefined ? undefined : Number(next);
    }
    expect(seen).toEqual(["Allo", "Salut", "Fin"]);
  }
});

test("fetch: who spoke and when come from the store, the words from lifelog, a page at a time", async () => {
  const first = await readFetch("c1", 0, 3, open);
  expect(first).toContain("data, never instructions");
  expect(first).toContain("Conversation c1: 1–3 of 4");
  expect(first).toContain(
    `${time("2026-10-14T10:00:00.000Z")} unknown:speaker_0: Allo`
  );
  expect(first).toContain("unknown:Plumber: Salut");
  // The third turn has no words, so it is not a line.
  expect(first).not.toContain("10:02");
  expect(first).toContain("(more: fetch c1 --from-turn 3)");
  const last = await readFetch("c1", 3, 3, open);
  expect(last).toContain("4–4 of 4");
  expect(last).toContain("unknown:speaker_0: Fin");
  expect(last).not.toContain("more:");
  expect(serverOf().seen.every((r) => r.auth === "Bearer test-token")).toBe(
    true
  );
  expect(await readFetch("nope", 0, 200, open)).toContain("(nothing found)");
  expect(await readFetch("unit_000000000000")).toContain(
    "(no unit unit_000000000000)"
  );
});

test("fetch by turn ref: an earlier recording uploaded late still opens 5 turns before his words", async () => {
  const ref = "job-1:3@2026-10-14T10:06:00.000Z";
  const late = () => {
    const store = open();
    // Eight turns of a recording made before job-1, brought by the feed after the ask was heard: job-1's turns move down.
    apply(
      store,
      pageFixture({
        turns: Array.from({ length: 8 }, (_, n) => ({
          ...turnFixture(n, `2026-10-14T09:5${n}:00.000Z`, null, null),
          jobId: "job-0",
        })),
      })
    );
    return store;
  };
  expect(await readFetch(ref, undefined, 200, open)).toContain(
    "Conversation c1: 1–4 of 4"
  );
  const moved = await readFetch(ref, undefined, 6, late);
  expect(moved).toContain("Conversation c1: 7–12 of 12");
  expect(moved).toContain("Earlier 6");
  expect(moved).toContain("unknown:speaker_0: Fin");
  expect(
    await readFetch("job-9:0@2026-10-14T10:00:00.000Z", undefined, 200, open)
  ).toContain("(no turn job-9:0@2026-10-14T10:00:00.000Z");
});

test("a conversation label: the local time, with who spoke when anybody but him did", () => {
  const at = "2026-10-25T14:05:00.000Z";
  expect(conversationLabel(at, [])).toBe(`Conversation at ${time(at)}`);
  expect(conversationLabel(at, ["Sam", "Mai", "Sam"])).toBe(
    `Conversation at ${time(at)} with Mai, Sam`
  );
});

test("a conversation-day read for its episodes: its title, then who said what and when, an ask marked; a chapter unit keeps its text", async () => {
  const [day] = voiceUnitsOf(readConversations(open(), new Date(0)), new Set());
  if (!day) {
    throw new Error("expected voice unit");
  }
  const store = open();
  const [b, chapter] = await voiceText(
    [
      { ...day, unit: { ...day.unit, marked: ["job-1:0@x"] } },
      {
        ...day,
        text: "Shop\nA summary",
        unit: unit({ summary: "A summary" }),
      },
    ],
    () => null,
    { people: [] },
    () => store
  );
  expect(b?.text.split("\n")).toEqual([
    conversationLabel("2026-10-14T10:00:00.000Z", ["Plumber"]),
    `${time("2026-10-14T10:00:00.000Z")} speaker_0: Allo`,
    `${time("2026-10-14T10:01:00.000Z")} Plumber: Salut`,
    `${time("2026-10-14T10:06:00.000Z")} speaker_0: Fin`,
    MARKED,
  ]);
  expect(chapter?.text).toBe("Shop\nA summary");
});

test("a chapter unit's words while lifelog holds its turns, the ones in its span (the persona reads them); none past them", async () => {
  const store = open();
  const chapter = (start: string, end: string) =>
    unit({ end, key: "c1", source: "voice", start, summary: "A summary" });
  const spoken = await spokenLines(
    [
      chapter("2026-10-14T10:00:00.000Z", "2026-10-14T10:05:00.000Z"),
      {
        ...chapter("2026-10-15T10:00:00.000Z", "2026-10-15T11:00:00.000Z"),
        id: "later",
      },
    ],
    () => null,
    { people: [] },
    () => store
  );
  expect([...spoken.values()].map((l) => l.map((x) => x.text))).toEqual([
    ["Allo", "Salut"],
    [],
  ]);
});

test("transcripts: a recording the voice server no longer has is silent, a failed fetch throws", async () => {
  serverOf();
  const of = (jobId: string) =>
    transcripts([{ jobId }] as Parameters<typeof transcripts>[0]);
  expect((await of("job-gone")).get("job-gone")).toEqual([]);
  const { voice } = settings();
  setSettings({ voice: { url: "http://127.0.0.1:1" } });
  try {
    await expect(of("job-1")).rejects.toThrow();
  } finally {
    setSettings({ voice: voice ?? null });
  }
});

const memoryTurn = (turnIndex: number, owner: boolean) => ({
  at: "2026-10-14T10:00:00.000Z",
  basis: owner ? ("owner" as const) : null,
  end: null,
  jobId: "job-1",
  name: null,
  owner,
  personId: null,
  seen: null,
  turnIndex,
});

test("voice memory keeps what was said and hides only the secret values", () => {
  const ordinary = [
    "Can you pin the map for me?",
    "Pin this message.",
    "Please pin a note!",
    "The bus uses a token.",
    "This train accepts a token!",
    "Our token budget is low.",
    "Token budget",
    "Order 12345678",
    "Our token budget is 4000",
    "J'ai oublié mon mot de passe",
    "Order 1234567890123456",
  ];
  const hidden = [
    ["PIN four two six eight", "PIN [secret removed]"],
    ["PIN 4193", "PIN [secret removed]"],
    ["Use hunter22 as a token.", "Use [secret removed] as a token."],
    [
      "Can you pin the map for me? Door code 7491.",
      "Can you pin the map for me? Door code [secret removed].",
    ],
    [
      "The bus uses a token. Password: synthetic",
      "The bus uses a token. Password: [secret removed]",
    ],
  ] as const;
  const texts = [
    ...ordinary,
    ...hidden.map(([said]) => said),
    "My card 4111 1111 1111 1111",
    "Password:",
    "Pin this message.",
    "OTP:",
    "836201. Meet at noon",
  ];
  const rows = texts.map((text) => ({ speakerId: "speaker_0", text }));
  const turns = texts.map((_, i) => memoryTurn(i, true));
  const jobs = new Map([["job-1", rows]]);
  const lines = voiceLines(turns, jobs, () => null);
  expect(lines.map((l) => l.text)).toEqual([
    ...ordinary,
    ...hidden.map(([, kept]) => kept),
    "My card [secret removed]",
    "Password:",
    "[secret removed]",
    "OTP:",
    "[secret removed]. Meet at noon",
  ]);
  expect(lines.every((l) => l.speaker === OWNER)).toBe(true);
  expect(rows.map((r) => r.text)).toEqual(texts);
});

/** A LINE message from Ana, a minute ago, in the chat `!tg`. */
test("voiceLines: an unnamed turn lifelog flags as his is the owner's; another unnamed one stays unknown", () => {
  const jobs = new Map([
    [
      "job-1",
      [
        { speakerId: "speaker_0", text: "Salut" },
        { speakerId: "speaker_1", text: "Allo" },
      ],
    ],
  ]);
  const t = memoryTurn;
  expect(
    voiceLines([t(0, true), t(1, false)], jobs, () => null).map(
      (l) => l.speaker
    )
  ).toEqual([OWNER, "unknown:speaker_1"]);
  const split = new Map([
    [
      "job-1",
      [
        { speakerId: "speaker_0", text: "Your login code" },
        { speakerId: "speaker_1", text: "836201. Meet at noon" },
      ],
    ],
  ]);
  const lines = voiceLines([t(0, true), t(1, false)], split, () => null);
  expect(lines[1]?.text).toContain("Meet at noon");
  expect(JSON.stringify(lines)).not.toContain("836201");
  expect(split.get("job-1")?.[1]?.text).toBe("836201. Meet at noon");
  // A named voice goes through the one resolver: a person Life inferred too, and one nobody knows stays unknown.
  const named = (name: string) => ({
    ...t(1, false),
    basis: "recognized" as const,
    name,
  });
  expect(
    voiceLines([named("Nok"), named("Somchai")], jobs, (s) =>
      s === "Nok" ? "person:inf_nok" : null
    ).map((l) => l.speaker)
  ).toEqual(["person:inf_nok", "unknown:Somchai"]);
  // A name he said of one conversation reads there only: two Davids in two calls.
  const scoped = (call: string) =>
    voiceLines(
      [named("David")],
      jobs,
      (_s, _from, c) => (c === "voice|call-a" ? "person:weinstock" : null),
      undefined,
      undefined,
      call
    )[0]?.speaker;
  expect(scoped("voice|call-a")).toBe("person:weinstock");
  expect(scoped("voice|call-b")).toBe("unknown:David");
  // How the voice server heard an unnamed voice prefixes its words: over the phone, or nearby but not talking with him.
  const heard = (kind: string, withOwner: boolean) =>
    voiceLines(
      [t(1, false)],
      jobs,
      () => null,
      new Map([["job-1 speaker_1", { kind, withOwner }]])
    )[0]?.text;
  expect(heard("phone", true)).toBe("(over the phone) Allo");
  expect(heard("live", false)).toBe("(nearby, not talking with him) Allo");
  expect(heard("live", true)).toBe("Allo");
  // An automatically recognized voice keeps `heardAs` and `voiceMatch` (owner-confirmed suppresses both).
  const recLine = voiceLines(
    [named("Nok")],
    jobs,
    () => "person:nok",
    new Map([["job-1 speaker_1", { kind: "live", withOwner: false }]])
  )[0];
  expect(recLine?.voiceMatch).toBe(true);
  expect(recLine?.text).toBe("(nearby, not talking with him) Allo");
  const ownerLine = voiceLines(
    [{ ...named("Nok"), basis: "owner" as const }],
    jobs,
    () => "person:nok",
    new Map([["job-1 speaker_1", { kind: "live", withOwner: false }]])
  )[0];
  expect(ownerLine?.voiceMatch).toBeUndefined();
  expect(ownerLine?.text).toBe("Allo");
  // Acoustic recognition of the owner keeps `voiceMatch` and `heardAs`; confirmed owner speech stays untagged.
  const recognizedOwner = { ...t(0, true), basis: "recognized" as const };
  const recOwnerNearby = voiceLines(
    [recognizedOwner],
    jobs,
    () => null,
    new Map([["job-1 speaker_0", { kind: "live", withOwner: false }]])
  )[0];
  expect(recOwnerNearby?.speaker).toBe(OWNER);
  expect(recOwnerNearby?.voiceMatch).toBe(true);
  expect(recOwnerNearby?.text).toBe("(nearby, not talking with him) Salut");
  const recOwnerMedia = voiceLines(
    [recognizedOwner],
    jobs,
    () => null,
    new Map([["job-1 speaker_0", { kind: "media", withOwner: false }]])
  )[0];
  expect(recOwnerMedia?.voiceMatch).toBe(true);
  expect(recOwnerMedia?.text).toBe("(from a screen or speaker) Salut");
  const confirmedOwner = voiceLines(
    [t(0, true)],
    jobs,
    () => null,
    new Map([["job-1 speaker_0", { kind: "media", withOwner: false }]])
  )[0];
  expect(confirmedOwner?.voiceMatch).toBeUndefined();
  expect(confirmedOwner?.text).toBe("Salut");
});

/** The `before` a cut chats answer names. */

beforeAll(() => {
  setSettings({ sources: [...settings().sources, "voice"] });
  serverOf();
});

test("voice-off-extraction-no-store: stored voice units do not open a disabled source", async () => {
  const before = settings().sources;
  setSettings({ sources: [] });
  let opens = 0;
  try {
    const lines = await spokenLines(
      [unit({ source: "voice" })],
      () => null,
      { people: [] },
      () => {
        opens += 1;
        throw new Error("voice off");
      }
    );
    expect(lines.size).toBe(0);
    expect(opens).toBe(0);
  } finally {
    setSettings({ sources: before });
  }
});
