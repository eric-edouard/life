import { expect, test } from "bun:test";

import type { ActivityNames, Line } from "./activity-words";
import { wordsOfLine } from "./activity-words";
import { withoutDetails } from "./overview-words";

// Life's log in plain words, over made-up lines.

const AT = "2026-12-22T10:00:00.000Z";
const CARD = "dec_0123456789ab";
const line = (kind: string, own: object = {}): Line => ({
  at: AT,
  kind,
  ...own,
});
const names = (own: Partial<ActivityNames> = {}): ActivityNames => ({
  cards: new Map(),
  computer: "Mac",
  hidden: [],
  titles: new Map([["matter_1", "Plan the lake weekend"]]),
  ...own,
});
const said = (l: Line, n = names()) => wordsOfLine(l, n)?.words;
const card = (own: object = {}) =>
  names({
    cards: new Map([
      [
        CARD,
        {
          isHisOwn: false,
          isMessage: false,
          question: "Which day suits the plumber?",
          ...own,
        },
      ],
    ]),
  });

test.each([
  [
    line("matter.written", { matter: "matter_1" }),
    "Updated: Plan the lake weekend",
  ],
  [line("matter.written", { matter: "matter_gone" }), "Updated a task"],
  [
    line("memory.units", { source: "whatsapp", units: ["unit_1"] }),
    "Saved a WhatsApp conversation",
  ],
  [
    line("memory.units", { source: "imessage", units: ["unit_1"] }),
    "Saved an iMessage conversation",
  ],
  [
    line("memory.units", { source: "gmail", units: ["a", "b"] }),
    "Saved 2 Gmail conversations",
  ],
  [
    line("memory.units", { source: "screen", units: ["a", "b"] }),
    "Saved your screen time",
  ],
  [
    line("memory.units", { source: "voice", units: ["a"] }),
    "Recorded a conversation",
  ],
  [
    line("run.end", { step: "memory.matter-observer" }),
    "Checked for things that need you",
  ],
  [
    line("agent-service.turn", {
      matter: "matter_1",
      ok: true,
      outcome: "waited",
      phase: "ended",
    }),
    "Worked on: Plan the lake weekend",
  ],
  [
    line("agent-service.turn", {
      ok: true,
      outcome: "replied",
      phase: "ended",
    }),
    "Answered you",
  ],
  [line("calendar.write"), "Updated your Life calendar"],
  [line("spoken.wake"), "Heard “Hey Life”"],
  [line("act", { act: "calendar event" }), "Added an event you approved"],
  [line("source.read", { count: 3, ok: true, source: "gmail" }), "Read Gmail"],
])("%j reads %s", (l, words) => {
  expect(said(l)).toBe(words);
});

test.each([
  line("run.end", { step: "watch.index" }),
  line("model.run", { level: "error", ok: false }),
  line("agent-service.turn", { phase: "begun" }),
  line("agent-service.turn", { outcome: "cut", phase: "ended" }),
  line("source.read", { count: 0, ok: true, source: "line" }),
  // The window's own reads never become its news.
  line("source.read", { level: "error", ok: false, what: "overview: google" }),
  line("memory.units", { source: "line", units: [] }),
  line("act", { act: "sent" }),
  line("a.kind.since.retired"),
])("%j is upkeep: said only when every line is asked for", (l) => {
  expect(said(l)).toBeUndefined();
  expect(wordsOfLine(l, names(), true)?.words).toBeTruthy();
});

test("a hidden source is not said, saved or read", () => {
  const hidden = names({ hidden: ["whatsapp"] });
  expect(
    said(
      line("memory.units", { source: "whatsapp", units: ["unit_1"] }),
      hidden
    )
  ).toBeUndefined();
  expect(
    said(
      line("source.read", { count: 2, ok: true, source: "whatsapp" }),
      hidden
    )
  ).toBeUndefined();
});

test("a card names its question and its person; one that may not be named says less", () => {
  const asked = line("requestForOwner.asked", { id: CARD });
  const answered = line("requestForOwner.answered", { id: CARD });
  const sent = line("draft.send", {
    id: `${CARD}.v2`,
    ok: true,
    outcome: "sent",
  });
  expect([asked, answered].map((l) => said(l, card()))).toEqual([
    "Asked you a question: Which day suits the plumber?",
    "You answered: Which day suits the plumber?",
  ]);
  const message = card({ isMessage: true, to: "Nadia Example" });
  expect([asked, sent].map((l) => said(l, message))).toEqual([
    "Asked you to approve a message to Nadia Example",
    "Sent a message you approved to Nadia Example",
  ]);
  expect([asked, answered, sent].map((l) => said(l))).toEqual([
    "Asked you a question",
    "You answered a question",
    "Sent a message you approved",
  ]);
  expect(said({ ...answered, undone: true }, card())).toBe(
    "You undid an answer"
  );
  // His own message is one act of his, not a question he was asked.
  const own = card({ isHisOwn: true, isMessage: true, to: "Nadia Example" });
  expect([asked, answered, sent].map((l) => said(l, own))).toEqual([
    undefined,
    undefined,
    "Sent your message to Nadia Example",
  ]);
});

test.each([
  ["gog: keyring: locked", "The Mac’s keychain was busy"],
  [
    "sync.db is not readable: Life needs Full Disk Access",
    "Life needs Full Disk Access",
  ],
  ["the read timed out after 30000 ms", "It took too long"],
  ["Google API error: 500", "Google didn’t answer"],
  ["connect ECONNREFUSED 127.0.0.1:1", "Another part of Life wasn’t running"],
  [
    "/Users/someone/x: nadia@example.com +33 6 00 00 00 00 broke",
    "Open it for the details",
  ],
  [undefined, "Open it for the details"],
])("the error %p is said as %p, never in its own words", (error, detail) => {
  const l = line("source.read", {
    error,
    level: "error",
    ok: false,
    source: "gmail",
  });
  expect(wordsOfLine(l, names())).toMatchObject({
    detail,
    isFailure: true,
    words: "Couldn’t read Gmail",
  });
});

test("a send is said by its outcome: only one that surely didn't go couldn't be sent", () => {
  const send = (outcome: string) =>
    wordsOfLine(line("draft.send", { id: CARD, ok: false, outcome }), names());
  expect(
    ["not sent", "may have gone", "deleted-unrecorded"].map((o) => [
      send(o)?.words,
      send(o)?.isFailure,
    ])
  ).toEqual([
    ["Couldn’t send a message you approved", true],
    ["A message may have been sent. Check the chat.", true],
    ["Deleted a message you had sent", false],
  ]);
});

test("Google signing Life out is not Google failing to answer", () => {
  expect(
    wordsOfLine(
      line("source.read", {
        error: 'oauth2: "invalid_grant" "Token has been expired or revoked."',
        ok: false,
        source: "gmail",
      }),
      names()
    )?.detail
  ).toBe("Google signed Life out");
});

test("a failed run says what it was trying; one not known is a background job", () => {
  const failed = (step: string) =>
    said(line("run.error", { error: "x", level: "error", step }));
  expect(
    [
      "watch.arrivals",
      "archive.gmail",
      "memory.nightly",
      "email.report",
      "watch.poller",
    ].map(failed)
  ).toEqual([
    "Couldn’t check new messages",
    "Couldn’t read Gmail",
    "Couldn’t finish the nightly review",
    "Couldn’t send you an email",
    "Couldn’t finish a background job",
  ]);
});

test("on Windows it is a PC", () => {
  const pc = names({ computer: "PC" });
  expect(said(line("offline"), pc)).toBe("This PC was offline");
  expect(
    wordsOfLine(line("run.error", { error: "keychain", level: "error" }), pc)
      ?.detail
  ).toBe("The PC’s keychain was busy");
});

test("a title or question never brings an address, a number, a path or an id with it", () => {
  expect(
    [
      "Call +33 6 00 00 00 00 back",
      "Write to nadia@example.com",
      "Read /Users/someone/Desktop/plan.pdf",
      "Merge unit_aaaaaaaaaaa1 now",
      "Ask person:nadia-example about it",
      "Book the 2026-12-24 train at 10:15 for 2 people",
      "Pick A/B and/or C",
      "Find the missing order #200012345",
    ].map(withoutDetails)
  ).toEqual([
    "Call a number back",
    "Write to an address",
    "Read a file",
    "Merge … now",
    "Ask … about it",
    "Book the 2026-12-24 train at 10:15 for 2 people",
    "Pick A/B and/or C",
    "Find the missing order #200012345",
  ]);
});

test("the full log names each piece of upkeep, and the other views leave it out", () => {
  const upkeep: [Line, string][] = [
    [line("run.end", { step: "watch.index" }), "Job done: update search"],
    [line("run.end", { step: "archive.open-app" }), "Job done: open app"],
    [
      line("run.start", { step: "memory.extract" }),
      "Job started: save new facts",
    ],
    [
      line("run.entered", { entered: "episodes", step: "memory.day" }),
      "Next step: summarize what happened",
    ],
    [
      line("model.run", { prompt: "memory-extract.v11" }),
      "Used AI to save new facts",
    ],
    [line("model.run", { prompt: "something-new.v1" }), "Used AI"],
    [
      line("model.run", { ok: false, prompt: "memory-extract.v11" }),
      "Didn’t work: Used AI to save new facts",
    ],
    [
      line("mcp.call", { reader: { kind: "app" }, tool: "read_chat_list" }),
      "Your phone or an app asked: read chat list",
    ],
    [
      line("mcp.call", { reader: { kind: "agent" }, tool: "search" }),
      "An agent asked: search",
    ],
    [
      line("mcp.call", { reader: { kind: "app" }, tool: "events/poll" }),
      "Your phone or an app checked for news",
    ],
    [
      line("mcp.call", { reader: { kind: "app" }, tool: "ask_life" }),
      "Your phone or an app asked Life a question",
    ],
    [line("source.read", { ok: true, source: "gmail" }), "Checked Gmail"],
    [
      line("agent-service.turn", { phase: "begun" }),
      "An agent started working",
    ],
  ];
  for (const [raw, words] of upkeep) {
    expect(wordsOfLine(raw, names(), true)?.words).toBe(words);
    expect(wordsOfLine(raw, names())).toBeUndefined();
  }
});
