import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { dirname } from "node:path";

import { readPromptSuggestion } from "../../agent-service-reads/prompt-suggestion-read";
import { quietLineOf } from "../../agent-service-reads/thread-reads";
import { appendJsonl } from "../../core/jsonl";
import {
  AGENT_SERVICE_PROMPT_SUGGESTION,
  AGENT_SERVICE_STORE,
} from "../../core/paths";
import { writePrivate } from "../../core/secret";
import { setSettings } from "../../core/settings";
import { deleteFromMemoryAndTodoItems } from "../../host/acts/deletion-door";
import { deletionThreadReads } from "../../host/life-thread/life-thread";
import { readCorrections } from "../../memory/corrections/corrections";
import { appendOwnerInstruction } from "../../memory/matters/apply-instruction";
import {
  INSTRUCTIONS,
  instructionsNow,
} from "../../memory/matters/instructions";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { Correction } from "../../records/correction";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import { apply } from "../../voice-server/voice-server-feed";
import { openStore, WATCH } from "../../voice-server/voice-store";
import { turnRef } from "../../voice-server/voice-turns";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  askedOf,
  on,
  seeding,
  setup,
  setupWorker,
} from "../test-support/test-agent-service";
import { applyThreadDeletions, askAssignment } from "./main-questions";
import { blankDeletedThreadEntries } from "./thread-deletions";

// His deletion reaches the Life thread's entries, agents' quiet lines and his instructions (v4.1, bundle J): the preview lists them, the
// record names them, the agent service blanks the entries on its tick and an answer never writes back onto one. Made-up words.

const AT = "2026-10-14T09:00:00.000Z";
const JOB = "job-1";
const TURN = turnRef(JOB, 0, AT);

beforeEach(() => {
  setSettings({
    agentService: {
      defaultSelection: { instanceId: "claude", model: "default" },
    },
    sources: ["voice"],
  });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
});
afterEach(() => {
  setSettings({ agentService: null, sources: [] });
  rmSync(dirname(AGENT_SERVICE_STORE), { force: true, recursive: true });
  rmSync(CORRECTIONS, { force: true });
  rmSync(INSTRUCTIONS, { force: true });
  rmSync(WATCH, { force: true, recursive: true });
});

/** A record naming `refs`, as the agent tool server writes it. */
const deleted = (refs: string[]) =>
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: new Date().toISOString(),
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs,
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);

test("the agent tool server: the preview lists the entries and instructions holding the words; a new match invalidates confirmation; the record names them; the agent service's tick blanks the entries", async () => {
  const server = voiceServer({
    [`/transcription-jobs/${JOB}/transcript`]: () => ({
      turns: [
        { speakerId: "speaker_0", text: "Bring the blue drawings tomorrow." },
      ],
    }),
  });
  const store = openStore();
  apply(
    store,
    pageFixture({
      conversations: [conversation("c1", { endAt: AT, startAt: AT })],
      turns: [turnFixture(0, AT, null, null)],
    })
  );
  voiceDbOf(store).run("update feed_state set refolding = 0 where id = 1");
  store.close();
  const agentService = openAgentServiceStore(AGENT_SERVICE_STORE);
  try {
    const entry = (words: string, answer: string, refs: string[] = []) =>
      seeding(agentService).run(
        "insert into thread_entry (asked_at, words, answer, refs, screen) values (?, ?, ?, ?, '{}')",
        [AT, words, answer, JSON.stringify(refs)]
      );
    entry("What should I bring?", "The blue drawings, tomorrow.");
    entry("What did we say?", "You agreed on a time.", [TURN]);
    entry("Any news?", "Nothing new today.");
    // An agent's quiet line quoting the words (its `doing`), and one that does not.
    const quiet = (id: string, doing: string, rev = "r1") =>
      seeding(agentService).run(
        "insert or replace into quiet_line (assignment_id, doing, eta, at, rev) values (?, ?, null, ?, ?)",
        [id, doing, AT, rev]
      );
    quiet("asg_quoting", "Fetching the blue drawings");
    quiet("asg_other", "Fetching the blue drawings");
    const quoting = appendOwnerInstruction({
      said: "Never ask me about the blue drawings again",
      scope: "all",
      text: "Never ask about the blue drawings.",
    });
    // The words only in what Life understood of it.
    const reading = appendOwnerInstruction({
      said: "Not about that anymore",
      scope: "all",
      text: "Stop asking about that.",
      understood: "Life never asks you about the blue drawings.",
    });
    const other = appendOwnerInstruction({
      said: "Keep it short",
      scope: "all",
      text: "Keep answers short.",
    });

    const ask = {
      cuts: [{ quote: "blue drawings", ref: TURN }],
      refs: [],
      said: "that goes",
    };
    // The agent service off: its copies are found all the same.
    setSettings({ agentService: null });
    const preview = await deleteFromMemoryAndTodoItems(
      ask,
      deletionThreadReads
    );
    if (!("confirm" in preview)) {
      throw new Error("expected preview");
    }
    expect(preview.copies).toEqual([{ id: "thread:2", kind: "thread entry" }]);
    expect(preview.retained.map((c) => c.id).sort()).toEqual(
      [
        "quiet:asg_other@r1",
        "thread:1",
        "quiet:asg_quoting@r1",
        quoting.id,
        reading.id,
      ].sort()
    );
    // A new word match changes the preview. Neither wording nor a stale confirmation selects it.
    entry("Delete the blue drawings", "This would delete the blue drawings.");
    const changed = await deleteFromMemoryAndTodoItems(
      {
        ...ask,
        confirm: preview.confirm,
      },
      deletionThreadReads
    );
    if (!("confirm" in changed)) {
      throw new Error("expected a fresh preview");
    }
    expect(changed.confirm).not.toBe(preview.confirm);
    const refs = [
      "thread:1",
      "thread:4",
      "quiet:asg_quoting@r1",
      quoting.id,
      reading.id,
    ];
    const chosen = await deleteFromMemoryAndTodoItems(
      {
        ...ask,
        refs,
        confirm: changed.confirm,
      },
      deletionThreadReads
    );
    if (!("confirm" in chosen)) {
      throw new Error("expected selection preview");
    }
    expect(chosen.retained).toEqual([
      { id: "quiet:asg_other@r1", kind: "quiet line" },
    ]);
    const swapped = await deleteFromMemoryAndTodoItems(
      {
        ...ask,
        refs: refs.map((r) =>
          r === "quiet:asg_quoting@r1" ? "quiet:asg_other@r1" : r
        ),
        confirm: chosen.confirm,
      },
      deletionThreadReads
    );
    expect("confirm" in swapped).toBe(true);
    await expect(
      deleteFromMemoryAndTodoItems(
        {
          ...ask,
          cuts: [],
          refs: ["quiet:asg_quoting@r1"],
        },
        deletionThreadReads
      )
    ).rejects.toThrow("matching copies");
    await expect(
      deleteFromMemoryAndTodoItems(
        {
          ...ask,
          refs: [turnRef(JOB, 0, "2026-10-15T09:00:00.000Z")],
        },
        deletionThreadReads
      )
    ).rejects.toThrow("both");

    const done = await deleteFromMemoryAndTodoItems(
      {
        ...ask,
        refs,
        confirm: chosen.confirm,
      },
      deletionThreadReads
    );
    expect("reindexed" in done).toBe(true);
    const line = readCorrections().at(-1);
    expect(line?.kind === "deleted" && line.refs).toEqual([
      ...refs,
      "thread:2",
    ]);
    // The quiet line is hidden at read at once, then deleted by the tick.
    expect(quietLineOf(agentService, "asg_quoting")).toBeUndefined();
    expect(quietLineOf(agentService, "asg_other")?.doing).toBe(
      "Fetching the blue drawings"
    );
    // The instruction quoting them is gone at read, its file never rewritten.
    expect(instructionsNow().map((i) => i.id)).toEqual([other.id]);

    // The tick blanks them in place, once; the unrelated one stands.
    expect(blankDeletedThreadEntries(agentService)).toBe(3);
    expect(blankDeletedThreadEntries(agentService)).toBe(0);
    expect(
      agentService.query("select assignment_id from quiet_line").all()
    ).toEqual([{ assignment_id: "asg_other" }]);
    // A later line on the same work is another line: it shows, and the tick leaves it.
    quiet("asg_quoting", "Sorting the drawings", "r2");
    expect(quietLineOf(agentService, "asg_quoting")?.doing).toBe(
      "Sorting the drawings"
    );
    blankDeletedThreadEntries(agentService);
    expect(quietLineOf(agentService, "asg_quoting")?.doing).toBe(
      "Sorting the drawings"
    );
    expect(
      agentService
        .query(
          "select id, words, answer, screen, deleted_at is not null as gone from thread_entry order by id"
        )
        .all()
    ).toEqual([
      { answer: "", gone: 1, id: 1, screen: null, words: "" },
      { answer: "", gone: 1, id: 2, screen: null, words: "" },
      {
        answer: "Nothing new today.",
        gone: 0,
        id: 3,
        screen: "{}",
        words: "Any news?",
      },
      { answer: "", gone: 1, id: 4, screen: null, words: "" },
    ]);
  } finally {
    agentService.close();
    server.close();
  }
});

test("an answer arriving after its entry was deleted writes nothing onto it", async () => {
  const t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
  const { answer } = await askedOf(
    t,
    "Forget what I said about the key",
    (r) => {
      // His deletion, during the turn, names the entry of this very ask.
      deleted(["thread:1"]);
      t.fake.hear(r, {
        kind: "words",
        text: "Done: the spare key is forgotten.",
      });
    }
  );
  expect(answer).toMatchObject({ kind: "reply" });
  expect(
    t.agentService.db
      .query(
        "select words, answer, deleted_at is not null as gone from thread_entry"
      )
      .all()
  ).toEqual([{ answer: "", gone: 1, words: "" }]);
});

test("agent-service-deleted-question-waiter: his deletion of the ask a question came from resolves the main session's wait at once", async () => {
  const { agent, agentService } = setupWorker();
  const asked = askAssignment(
    agentService,
    on(agentService, agent).id,
    "Where are we with the plumber?",
    7
  );
  if ("error" in asked) {
    throw new Error(asked.error);
  }
  deleted(["thread:7"]);
  applyThreadDeletions(agentService.db);
  expect(await asked.reply).toBeNull();
});

test("delete-one-thread-ask: thread:<id> previews his ask by its words, writes it alone, and the tick blanks it and its files' names", async () => {
  const agentService = openAgentServiceStore(AGENT_SERVICE_STORE);
  try {
    const entry = (words: string) =>
      seeding(agentService).run(
        "insert into thread_entry (asked_at, words, answer, refs) values (?, ?, 'Noted.', '[]')",
        [AT, words]
      );
    entry("Remind me about the green folder");
    entry("Any news?");
    seeding(agentService).run(
      "insert into thread_entry_file (entry_id, position, file_id, name, type) values (1, 0, 'file_a', 'folder-scan.pdf', 'application/pdf')"
    );
    const ask = { refs: ["thread:1"], said: "delete that ask" };
    const preview = await deleteFromMemoryAndTodoItems(
      ask,
      deletionThreadReads
    );
    if (!("askAgain" in preview)) {
      throw new Error("expected a preview");
    }
    expect(preview).toMatchObject({
      copies: [],
      days: [],
      reaches: { cards: [], facts: [], matters: [], units: [] },
      refs: [
        {
          id: "thread:1",
          kind: "thread entry",
          line: "Remind me about the green folder",
        },
      ],
    });
    await deleteFromMemoryAndTodoItems(
      { ...ask, confirm: preview.confirm },
      deletionThreadReads
    );
    const line = readCorrections().at(-1);
    expect(line?.kind === "deleted" && line.refs).toEqual(["thread:1"]);
    expect(blankDeletedThreadEntries(agentService)).toBe(1);
    expect(
      agentService
        .query("select words from thread_entry order by id")
        .all()
        .map((r) => (r as { words: string }).words)
    ).toEqual(["", "Any news?"]);
    expect(
      agentService.query("select name from thread_entry_file").all()
    ).toEqual([{ name: "" }]);
    // Gone already, or never there: refused.
    await expect(
      deleteFromMemoryAndTodoItems(ask, deletionThreadReads)
    ).rejects.toThrow("no thread entry thread:1");
    await expect(
      deleteFromMemoryAndTodoItems(
        { refs: ["thread:9"], said: "x" },
        deletionThreadReads
      )
    ).rejects.toThrow("no thread entry");
  } finally {
    agentService.close();
  }
});

test("historical-deletions-keep-fresh-suggestion: unrelated prompt suggestion survives later ticks, while a deleted entry's suggestion is removed", () => {
  const agentService = openAgentServiceStore(AGENT_SERVICE_STORE);
  try {
    rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
    seeding(agentService).run(
      "insert into thread_entry (id, asked_at, words, answer, refs) values (1, ?, 'Old ask', 'Old answer.', '[]')",
      [AT]
    );
    seeding(agentService).run(
      "insert into thread_entry (id, asked_at, words, answer, refs) values (2, ?, 'New ask', 'New answer.', '[]')",
      [AT]
    );
    deleted(["thread:1"]);
    // First tick blanks entry 1.
    expect(blankDeletedThreadEntries(agentService)).toBe(1);
    // Later, entry 2 gets a fresh prompt suggestion; subsequent ticks still see historical thread:1 in deletionsNow().
    writePrivate(
      AGENT_SERVICE_PROMPT_SUGGESTION,
      JSON.stringify({ entry: 2, text: "Follow up on new ask" })
    );
    expect(blankDeletedThreadEntries(agentService)).toBe(0);
    expect(readPromptSuggestion()).toEqual({
      entry: 2,
      text: "Follow up on new ask",
    });
    // A suggestion belonging to deleted entry 1 is removed even when entry 1 was already blanked.
    writePrivate(
      AGENT_SERVICE_PROMPT_SUGGESTION,
      JSON.stringify({ entry: 1, text: "Follow up on deleted ask" })
    );
    expect(blankDeletedThreadEntries(agentService)).toBe(0);
    expect(readPromptSuggestion()).toBeNull();
  } finally {
    rmSync(AGENT_SERVICE_PROMPT_SUGGESTION, { force: true });
    agentService.close();
  }
});
