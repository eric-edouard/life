import { beforeEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
  ATTENTION_MATTERS,
  findAttentionMatter,
} from "../memory/attention-store";
import { reactToEntry } from "./main-session";
import { attentionMatterOf, setup } from "./test-desk";
import { answerEntry, openEntry } from "./thread-entries";

// His reactions on Life's thread entries (#2011): one per entry, and a rating mark is his feedback on the matters cited.

let t = setup();
beforeEach(() => {
  t = setup();
});

test("his reaction is one per entry: a new one replaces it, the same again removes it; a rating mark on an entry citing a matter is his feedback on it", () => {
  const id = "matter_0123456789ab";
  mkdirSync(dirname(ATTENTION_MATTERS), { recursive: true });
  writeFileSync(
    ATTENTION_MATTERS,
    `${JSON.stringify(attentionMatterOf(id, []))}\n`
  );
  try {
    const entry = openEntry(t.desk.db, { words: "What's due?" });
    answerEntry(t.desk.db, entry, { refs: [id], text: "The plumber." });
    const marks = () =>
      (
        JSON.parse(
          t.desk.db
            .query<{ reactions: string }, [number]>(
              "select reactions from thread_entry where id = ?"
            )
            .get(entry)?.reactions ?? "[]"
        ) as { by: string; with: string }[]
      ).map((x) => `${x.by} ${x.with}`);
    expect(reactToEntry(t.desk, entry, "👍")).toBeUndefined();
    expect(findAttentionMatter(id)?.feedback).toBe("useful");
    expect(reactToEntry(t.desk, entry, "👎")).toBeUndefined();
    expect(marks()).toEqual(["owner 👎"]);
    expect(findAttentionMatter(id)?.feedback).toBe("not_useful");
    // The same again takes it off; what he said stays said.
    expect(reactToEntry(t.desk, entry, "👎")).toBeUndefined();
    expect(marks()).toEqual([]);
    expect(findAttentionMatter(id)?.feedback).toBe("not_useful");
    expect(reactToEntry(t.desk, 999, "👍")).toBe("No entry 999 to react to.");
  } finally {
    rmSync(ATTENTION_MATTERS, { force: true });
  }
});
