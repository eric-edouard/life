import { describe, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { Imported } from "../../records/imported";
import { readAssistant } from "../../sources/assistants/assistants";
import { exportsDir } from "../../sources/assistants/assistants-exports";
import * as corrections from "../corrections/corrections";
import { NO_DELETIONS } from "../corrections/deletions";
import { IMPORTED } from "../store/memory-paths";
import { dayStart, localDate } from "../time/zone-store";
import { dayUnitId } from "../units/unit-ids";
import { readFetch } from "./words";

test("fetch gives an imported conversation back whole, dropped ones too, both sides verbatim, a page at a time", async () => {
  const dir = exportsDir("claude");
  rmSync(dir, { force: true, recursive: true });
  mkdirSync(dir, { recursive: true });
  const turn = (i: number, sender: string, text: string) => ({
    created_at: `2026-03-02T09:0${i}:00.000Z`,
    sender,
    text,
    uuid: `t${i}`,
  });
  writeFileSync(
    join(dir, "conversations.json"),
    JSON.stringify([
      {
        chat_messages: [turn(0, "human", "Meet at the cabin")],
        name: "Door code: 8271",
        updated_at: "2026-03-02T10:00:00.000Z",
        uuid: "w2",
      },
      {
        chat_messages: [
          turn(0, "human", "Fix this:\n```\nls\n```"),
          turn(1, "assistant", "Run it twice.\nThen check."),
          turn(2, "human", "x".repeat(60_000)),
          turn(3, "assistant", "Done."),
        ],
        name: "A shell bug",
        updated_at: "2026-03-02T10:00:00.000Z",
        uuid: "w1",
      },
    ])
  );
  appendJsonl(IMPORTED, Imported, [
    {
      at: "2026-03-03T00:00:00.000Z",
      conversation: "claude:w1",
      keep: false,
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: "import-keep.v1",
        run: "r",
      },
      schemaVersion: 1,
      why: "Only code.",
    },
  ]);
  const hidden = await readFetch("claude:w2", 0, 2);
  expect(hidden).toContain("Meet at the cabin");
  expect(hidden).not.toContain("8271");
  const first = await readFetch("claude:w1", 0, 2);
  expect(first).toContain(
    'Conversation with Claude: "A shell bug" (claude:w1), not kept: Only code.: 1–2 of 4'
  );
  // Both sides, verbatim; newlines kept with continuation lines indented.
  expect(first).toContain("Fix this:\n  ```\n  ls\n  ```");
  expect(first).toContain("Claude: Run it twice.\n  Then check.");
  expect(first).toContain("(more: fetch claude:w1 --from-turn 2)");
  // A page stops before a line that would pass the character bound, and says where to go on.
  const stopped = await readFetch("claude:w1", 0, 200);
  expect(stopped).toContain(": 1–2 of 4");
  expect(stopped).toContain("(more: fetch claude:w1 --from-turn 2)");
  // The long message stands alone on its page, clipped and said so; the next page goes on after it.
  const long = await readFetch("claude:w1", 2, 200);
  expect(long).toContain("3–3 of 4");
  expect(long).toContain("(clipped: ");
  expect(long).toContain("(more: fetch claude:w1 --from-turn 3)");
  expect(await readFetch("claude:w1", 3, 200)).toContain("Claude: Done.");
  expect(await readFetch("claude:nope")).toContain(
    "(no conversation claude:nope)"
  );
});

describe("imported-day-deleted", () => {
  const turn = (at: string, sender: string, text: string) => ({
    created_at: at,
    sender,
    text,
    uuid: text,
  });
  /** The whole conversation as `fetch` gives it once he deleted the days these instants fall on. */
  const shownWithout = async (
    turns: ReturnType<typeof turn>[],
    deletedAt: string[]
  ) => {
    const dir = exportsDir("claude");
    rmSync(dir, { force: true, recursive: true });
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, "conversations.json"),
      JSON.stringify([
        {
          chat_messages: turns,
          name: "A made-up title",
          updated_at: "2026-03-06T13:00:00.000Z",
          uuid: "w2",
        },
      ])
    );
    const days = new Set(deletedAt.map((at) => localDate(at)));
    const refs = readAssistant("claude")(new Date(0))
      .filter((e) => days.has(localDate(e.at)))
      .map((e) => dayUnitId(e));
    const gone = spyOn(corrections, "deletionsNow").mockReturnValue({
      ...NO_DELETIONS,
      refs: new Set(refs),
    });
    try {
      return await readFetch("claude:w2", 0, 10);
    } finally {
      gone.mockRestore();
    }
  };
  const asked = "2026-03-02T12:00:00.000Z";
  const day = [
    turn(asked, "human", "A made-up secret"),
    turn("2026-03-02T12:01:00.000Z", "assistant", "Your secret, again"),
  ];

  test("both sides of the day go, the other days stay", async () => {
    const all = [
      ...day,
      turn("2026-03-05T12:00:00.000Z", "human", "A bread recipe"),
    ];
    expect(await shownWithout(all, [])).toContain("A made-up secret");
    const shown = await shownWithout(all, [asked]);
    expect(shown).not.toContain("secret");
    expect(shown).toContain("A bread recipe");
  });

  test("a reply after midnight goes with the words it answers", async () => {
    const midnight = new Date(dayStart("2026-03-03")).getTime();
    const late = new Date(midnight - 10_000).toISOString();
    const shown = await shownWithout(
      [
        turn(late, "human", "A made-up secret"),
        // An empty turn of his (a tool's result) between them asks nothing.
        turn(new Date(midnight + 5000).toISOString(), "human", ""),
        turn(
          new Date(midnight + 15_000).toISOString(),
          "assistant",
          "Your secret, again"
        ),
        turn("2026-03-05T12:00:00.000Z", "human", "A bread recipe"),
      ],
      [late]
    );
    expect(shown).not.toContain("secret");
    expect(shown).toContain("A bread recipe");
  });

  test("with every day deleted, its title goes too", async () => {
    const shown = await shownWithout(day, [asked]);
    expect(shown).toContain("(no conversation claude:w2)");
    expect(shown).not.toContain("A made-up title");
  });
});
