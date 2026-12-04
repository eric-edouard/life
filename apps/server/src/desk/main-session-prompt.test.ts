import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDesk } from "./desk-store";
import { messageOf } from "./main-session-prompt";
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
