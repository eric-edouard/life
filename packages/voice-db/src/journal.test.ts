// Drizzle runs a migration only if its journal `when` is after the last one applied: two branches once both took
// index 38, and production would have skipped one silently. Every file is in the journal, `when` strictly rising.
import { expect, test } from "bun:test";
import { join } from "node:path";

import { MIGRATIONS } from "./index";
import { conversations, intelligenceRuns } from "./schema";

const journalProblems = (
  entries: { tag: string; when: number }[],
  files: string[]
) => ({
  absent: entries
    .filter((e) => !files.includes(`${e.tag}.sql`))
    .map((e) => e.tag),
  missing: files.filter(
    (file) => !entries.some((e) => `${e.tag}.sql` === file)
  ),
  unordered: entries
    .filter((e, i) => i > 0 && e.when <= (entries[i - 1]?.when ?? 0))
    .map((e) => e.tag),
});
const isJournalEntry = (
  value: unknown
): value is { tag: string; when: number } =>
  typeof value === "object" &&
  value !== null &&
  "tag" in value &&
  typeof value.tag === "string" &&
  "when" in value &&
  typeof value.when === "number";

test("the real journal validator rejects missing files and unordered timestamps", async () => {
  const raw: unknown = await Bun.file(
    join(MIGRATIONS, "meta/_journal.json")
  ).json();
  if (
    typeof raw !== "object" ||
    raw === null ||
    !("entries" in raw) ||
    !Array.isArray(raw.entries) ||
    !raw.entries.every(isJournalEntry)
  ) {
    throw new Error("Invalid drizzle journal");
  }
  const { entries } = raw;
  const files = [...new Bun.Glob("*.sql").scanSync(MIGRATIONS)];
  expect(journalProblems(entries, files)).toEqual({
    absent: [],
    missing: [],
    unordered: [],
  });
  expect(
    journalProblems(
      [
        { tag: "a", when: 2 },
        { tag: "b", when: 1 },
      ],
      ["a.sql", "extra.sql"]
    )
  ).toEqual({ absent: ["b"], missing: ["extra.sql"], unordered: ["b"] });
});

test("voice-a-polish-durable-custody: ordered status indexes preserve rows and writable connections sync their WAL", async () => {
  const { connect, migrateDb } = await import("./index");
  const db = connect(":memory:");
  try {
    migrateDb(db);
    db.$client.run(
      "insert into vocabulary(term,created_at) values ('fixture-term',1)"
    );
    migrateDb(db);
    expect(db.$client.query("select term from vocabulary").all()).toEqual([
      { term: "fixture-term" },
    ]);
    expect(db.$client.query("pragma synchronous").get()).toEqual({
      synchronous: 2,
    });
    const indexes = db.$client
      .query<{ name: string }, []>("pragma index_list(transcription_jobs)")
      .all()
      .map((r) => r.name);
    expect(indexes).toContain("transcription_jobs_completed");
    expect(indexes).toContain("transcription_jobs_failed_updated");
    expect(indexes).toContain("transcription_jobs_state_created");
  } finally {
    db.$client.close(true);
  }
});

// The migration of 22 Dec 2026: an archive no call ever read is not read now; one that was read is not cut.
test("voices are read from the update on only where no run was ever valid", async () => {
  const { connect, migrateDb } = await import("./index");
  const sql = await Bun.file(
    join(MIGRATIONS, "20261222170916_dusty_lizard.sql")
  ).text();
  const [, setStart = ""] = sql.split("--> statement-breakpoint");
  const startAfter = (states: ("failed" | "valid" | "waiting")[]) => {
    const db = connect(":memory:");
    try {
      migrateDb(db);
      const { $client } = db;
      $client.run(
        "insert into processing_switches(id,ai,open_app_after_minutes,transcription,updated_at) values (1,1,15,1,1)"
      );
      db.insert(conversations)
        .values({
          captureEndedAt: new Date(2),
          captureStartedAt: new Date(1),
          id: "c",
        })
        .run();
      for (const [i, state] of states.entries()) {
        db.insert(intelligenceRuns)
          .values({
            conversationId: "c",
            createdAt: new Date(i),
            model: "m",
            promptVersion: 12,
            provider: "claude-code",
            state,
            turns: [],
          })
          .run();
      }
      $client.run(setStart);
      return $client
        .query<{ at: number | null }, []>(
          "select voices_read_from as at from processing_switches"
        )
        .get()?.at;
    } finally {
      db.$client.close();
    }
  };
  expect(startAfter(["waiting", "valid"])).toBeNull();
  for (const never of [[], ["failed" as const, "waiting" as const]]) {
    expect(Math.abs(Number(startAfter(never)) - Date.now())).toBeLessThan(
      10_000
    );
  }
});
