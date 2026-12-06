import { expect, setSystemTime, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { appendJsonl } from "../core/files";
import { recordDelivered } from "../memory/decision-delivery";
import { requestDecision } from "../memory/decisions";
import { CORRECTIONS } from "../memory/memory-files";
import { Correction } from "../records/observation";
import { openDesk } from "./desk-store";
import { messageOf, steeredOf } from "./main-session-prompt";
import { react } from "./thread-entries";

// Made-up thread entries.

test("his reactions put since his ask before this one reach the next turn as data; older ones and Life's own don't", () => {
  const db = openDesk(
    join(mkdtempSync(join(tmpdir(), "life-prompt-")), "d.sqlite")
  );
  const entry = (
    words: string | null,
    at: string,
    answer: string,
    reactions: unknown[]
  ) =>
    db.run(
      "insert into thread_entry (asked_at, words, answer, reactions) values (?, ?, ?, ?)",
      [at, words, answer, JSON.stringify(reactions)]
    );
  entry("Old ask", "2026-12-01T08:00:00.000Z", "Old answer.", [
    { at: "2026-12-01T08:05:00.000Z", by: "owner", with: "😐" },
  ]);
  entry(
    "Previous ask",
    "2026-12-02T08:00:00.000Z",
    "The plumber comes Tuesday.",
    [
      { at: "2026-12-02T08:01:00.000Z", by: "life", with: "👍" },
      { at: "2026-12-02T09:00:00.000Z", by: "owner", with: "❤️" },
    ]
  );
  entry(null, "2026-12-02T10:00:00.000Z", "A late reply from an agent.", [
    { at: "2026-12-02T10:30:00.000Z", by: "owner", with: "👎" },
  ]);
  entry("This ask", "2026-12-03T08:00:00.000Z", "", []);
  const line = messageOf(db, { words: "This ask" }, 4)
    .split("\n")
    .find((l) => l.startsWith("His reactions"));
  expect(line).toContain('❤️ on entry 2 ("The plumber comes Tuesday.")');
  expect(line).toContain('👎 on entry 3 ("A late reply from an agent.")');
  expect(line).not.toContain("😐");
  expect(line).not.toContain("👍");
});

test("a reaction is one per person: a new one replaces it, null takes it off, Life's stays; a missing entry says so", () => {
  const db = openDesk(
    join(mkdtempSync(join(tmpdir(), "life-react-")), "d.sqlite")
  );
  db.run(
    "insert into thread_entry (asked_at, words, answer) values ('2026-12-03T08:00:00.000Z', 'Hi', 'Hello.')"
  );
  const marks = () =>
    (
      JSON.parse(
        db
          .query<{ reactions: string }, []>(
            "select reactions from thread_entry where id = 1"
          )
          .get()?.reactions ?? "[]"
      ) as { by: string; with: string }[]
    ).map((r) => `${r.by} ${r.with}`);
  expect(react(db, 1, "life", "👀")).toBe("changed");
  expect(react(db, 1, "owner", "❤️")).toBe("changed");
  expect(react(db, 1, "owner", "❤️")).toBe("unchanged");
  expect(react(db, 1, "owner", "👍")).toBe("changed");
  expect(marks()).toEqual(["life 👀", "owner 👍"]);
  expect(react(db, 1, "owner", null)).toBe("changed");
  expect(react(db, 1, "owner", null)).toBe("unchanged");
  expect(marks()).toEqual(["life 👀"]);
  expect(react(db, 99, "owner", null)).toBe("missing");
});

test("thread-card-above-ask: what Life posted since his last ask reaches his next one, the card just above his words last; none from before, none hidden from his thread", async () => {
  const db = openDesk(
    join(mkdtempSync(join(tmpdir(), "life-prompt-")), "d.sqlite")
  );
  const card = async (at: string, title: string, deliveredAt = at) => {
    setSystemTime(new Date(at));
    const { id } = await requestDecision("planner", {
      context: "A made-up nudge.",
      deadline: new Date(Date.parse(at) + 86_400_000).toISOString(),
      onSilence: "wait",
      options: [
        { id: "ok", label: "Nudge them" },
        { id: "wait", label: "Wait" },
      ],
      question: `${title}?`,
      title,
    });
    recordDelivered(
      id,
      { rules: ["test"], verdict: "deliver" },
      new Date(deliveredAt)
    );
    return id;
  };
  const entry = (
    words: string | null,
    at: string,
    answer: string,
    refs: string[] = []
  ) =>
    db.run(
      "insert into thread_entry (asked_at, words, answer, reactions, refs) values (?, ?, ?, '[]', ?)",
      [at, words, answer, JSON.stringify(refs)]
    );
  try {
    const old = await card(
      "2026-12-02T07:00:00.000Z",
      "Pay the made-up florist"
    );
    // Asked before his last ask, held by the gate, delivered after it: new to him.
    const held = await card(
      "2026-12-02T07:55:00.000Z",
      "Renew the test library card",
      "2026-12-02T08:20:00.000Z"
    );
    entry(
      "What else is on my list?",
      "2026-12-02T08:00:00.000Z",
      "Two things."
    );
    // Asked before the reply, held until after it: his thread shows it above the reply.
    const above = await card(
      "2026-12-02T08:05:00.000Z",
      "Water the test plants",
      "2026-12-02T08:35:00.000Z"
    );
    entry(null, "2026-12-02T08:30:00.000Z", "A late reply from an agent.");
    // A reply citing what he deleted is hidden from his thread, so from his next ask too.
    entry(null, "2026-12-02T08:40:00.000Z", "Quoting the gone note.", [
      "unit_test_gone",
    ]);
    db.run(
      "update thread_entry set reactions = ? where answer = 'Quoting the gone note.'",
      [
        JSON.stringify([
          { at: "2026-12-02T08:50:00.000Z", by: "owner", with: "👍" },
        ]),
      ]
    );
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-12-02T08:45:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["unit_test_gone"],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    const nudge = await card(
      "2026-12-02T09:00:00.000Z",
      "Get the test bakery to confirm"
    );
    entry("Remind me tomorrow", "2026-12-02T09:05:00.000Z", "");
    setSystemTime(new Date("2026-12-02T09:05:00.000Z"));
    const lines = messageOf(db, { words: "Remind me tomorrow" }, 4).split("\n");
    const posted = lines.find((l) => l.startsWith("Life posted")) ?? "";
    expect(posted).toContain(nudge);
    expect(posted).toContain("Get the test bakery to confirm");
    expect(posted).toContain("A late reply from an agent.");
    expect(posted).toContain(held);
    expect(posted).not.toContain(old);
    expect(posted).not.toContain("gone note");
    // In his thread's order: the held card above the reply, the nudge the last thing above his words.
    expect(posted).toContain(above);
    expect(posted.indexOf(above)).toBeLessThan(posted.indexOf("late reply"));
    expect(posted).toContain('"isJustAboveHisWords":true');
    expect(posted.indexOf('"isJustAboveHisWords":true')).toBeGreaterThan(
      posted.indexOf(nudge)
    );
    expect(posted.indexOf("late reply")).toBeLessThan(posted.indexOf(nudge));
    // Words he sends while a turn runs get the same, from their own entry.
    const steered = steeredOf(db, { words: "Remind me tomorrow" }, 4);
    expect(steered).toContain(posted);
    // His reaction on a reply his thread hides quotes nothing of it, asked or steered.
    for (const message of [lines.join("\n"), steered]) {
      expect(message).not.toContain("gone note");
    }
    expect(lines.indexOf(posted)).toBeLessThan(
      lines.findIndex((l) => l.startsWith("His words"))
    );
  } finally {
    setSystemTime();
  }
});

test("thread-card-above-ask: a held card that is the only new thing is not called the one right above his words", async () => {
  const db = openDesk(
    join(mkdtempSync(join(tmpdir(), "life-prompt-")), "d.sqlite")
  );
  try {
    setSystemTime(new Date("2026-12-03T07:55:00.000Z"));
    const { id } = await requestDecision("planner", {
      context: "A made-up nudge.",
      deadline: "2026-12-04T07:55:00.000Z",
      onSilence: "wait",
      options: [
        { id: "ok", label: "Nudge them" },
        { id: "wait", label: "Wait" },
      ],
      question: "Call the test dentist?",
      title: "Call the test dentist",
    });
    recordDelivered(
      id,
      { rules: ["test"], verdict: "deliver" },
      new Date("2026-12-03T08:20:00.000Z")
    );
    for (const [words, at] of [
      ["Anything new?", "2026-12-03T08:00:00.000Z"],
      ["Remind me later", "2026-12-03T09:00:00.000Z"],
    ]) {
      db.run(
        "insert into thread_entry (asked_at, words, answer, reactions) values (?, ?, '', '[]')",
        [at ?? "", words ?? ""]
      );
    }
    setSystemTime(new Date("2026-12-03T09:00:00.000Z"));
    const posted =
      messageOf(db, { words: "Remind me later" }, 2)
        .split("\n")
        .find((l) => l.startsWith("Life posted")) ?? "";
    expect(posted).toContain(id);
    expect(posted).not.toContain('"isJustAboveHisWords":true');
  } finally {
    setSystemTime();
  }
});
