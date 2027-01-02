import { afterAll, beforeEach, describe, expect, test } from "bun:test";

import { agentInRole } from "../../agent-service-reads/agent-service-read";
import { questionAskKeyOf } from "../../agent-service-reads/open-questions";
import { clock } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import {
  instructionsNow,
  readInForce,
} from "../../memory/matters/instructions";
import type { TestAgentService } from "../test-support/test-agent-service";
import {
  askedOf,
  callAgentToolOf,
  flush,
  seeding,
  setup,
} from "../test-support/test-agent-service";
import { askLife } from "./main-session";
import {
  hisQuotedEntryOf,
  hisWordsEntryOf,
  hisWordsIn,
  isSpokenWords,
} from "./main-session-turn-state";

// What changed on his phone and when he wrote, in the main session's prompt: data beside his words, never his words;
// and his phone's settings set on his words.
// Made-up words.

let t: TestAgentService;
beforeEach(() => {
  t = setup();
  t.agentService.runtimes = { pi: t.fake.runtime };
  setSettings({
    agentService: { defaultSelection: { instanceId: "pi", model: "default" } },
  });
});
afterAll(() => setSettings({ agentService: null }));

const main = () => agentInRole(t.agentService.db, "main");
/** A reply as the phone gets it: its Markdown, no acts or refs. */
const reply = (text: string, more: Record<string, unknown> = {}) => ({
  acts: [],
  entry: expect.any(Number) as unknown,
  kind: "reply" as const,
  refs: [],
  text,
  ...more,
});
const LATE =
  /\nHis words, through Ask Life \(written \d{4}-\d\d-\d\d \d\d:\d\d, sent \d{4}-\d\d-\d\d \d\d:\d\d\): "Is my pendant still recording\?"$/;
const CHANGED =
  /\{"at":"\d{4}-\d\d-\d\d \d\d:\d\d","changedOnPhone":"location approximate"\}\n\{"at":"\d{4}-\d\d-\d\d \d\d:\d\d","changedOnPhone":"opened diagnostics"\}\n/;

describe("earlier owner words", () => {
  test("a failed ask can supply evidence again, never its title, a deleted ask or typed authority", async () => {
    const { db } = t.agentService;
    const words = "Use violet for charts";
    const title = "A label from the screen";
    const previous = Number(
      seeding(db).run(
        "insert into thread_entry (asked_at, words, screen, turn_id, error) values (?, ?, ?, 1, 'failed')",
        [
          clock().toISOString(),
          `About ${title}: ${words}`,
          JSON.stringify({ title }),
        ]
      ).lastInsertRowid
    );
    await askedOf(t, "Hello", async (r) => {
      const turn = db
        .query<{ id: number }, []>("select id from turn where ended_at is null")
        .get()?.id;
      expect(hisWordsEntryOf(t.agentService, turn, words)).toBe(previous);
      expect(isSpokenWords(t.agentService, turn, words)).toBe(true);
      const quote = (said: string): string =>
        hisWordsIn(t.agentService, turn, said, "quote");
      expect(quote("use violet for charts")).toBe(words);
      expect(() => quote(title)).toThrow("quote the owner");
      const result = await callAgentToolOf(
        t,
        main()?.id ?? "",
        "apply_owner_instruction",
        { scope: "all", said: words, text: "Default chart colour is violet." }
      );
      expect(result).toContain(words);
      seeding(db).run("update thread_entry set deleted_at = ? where id = ?", [
        clock().toISOString(),
        previous,
      ]);
      expect(() => quote(words)).toThrow("quote the owner");
      t.fake.hear(r, { kind: "words", text: "Saved." });
    });
  });
});

test("his tap on one of Life's questions is an ask in words Life wrote: it says what he picked, and approves no deletion", async () => {
  let quotedEntry: number | undefined;
  const consent = (words: string, key?: string, said = words) => {
    let heard = "";
    return askedOf(
      t,
      words,
      (r) => {
        const turn = t.agentService.db
          .query<{ id: number }, []>(
            "select id from turn where ended_at is null"
          )
          .get()?.id;
        expect(hisWordsIn(t.agentService, turn, words)).toBe(words);
        quotedEntry = hisQuotedEntryOf(t.agentService, turn, said);
        try {
          heard = hisWordsIn(t.agentService, turn, said, "consent");
        } catch (error) {
          heard = String(error);
        }
        t.fake.hear(r, { kind: "words", text: "Done." });
      },
      key
    ).then(() => heard);
  };
  expect(await consent("Delete it", questionAskKeyOf(1))).toContain(
    "he only tapped these words"
  );
  // Nor one ask later, when his next words are about something else (#4999's review), on a retried tap's key too.
  const retried = "00000000-0000-4000-8000-f0123456789a";
  await consent("Yes, delete the photos", retried);
  for (const tapped of ["Delete it", "Yes, delete the photos"]) {
    expect(await consent("What is the weather?", undefined, tapped)).toContain(
      "he only tapped these words"
    );
    expect(quotedEntry).toBeUndefined();
  }
  expect(await consent("Yes, remove them")).toBe("Yes, remove them");
  // What he asked in his own words stands, one ask later as well.
  expect(await consent("Thanks", undefined, "remove them")).toBe("remove them");
  expect(quotedEntry).toBeNumber();
});

describe("preferences in Ask Life", () => {
  test("a later ask can amend a preference without repeating the original words", async () => {
    const first = "Keep your answers short.";
    const exception = "Actually, explain strategy in detail.";
    const combined = "Be concise except when discussing strategy.";
    type Save = (
      said: string,
      text: string,
      replaces?: string
    ) => ReturnType<typeof askedOf>;
    const save: Save = (
      said: string,
      text: string,
      replaces?: string
    ): ReturnType<typeof askedOf> =>
      askedOf(t, said, async (r) => {
        const result = await callAgentToolOf(
          t,
          main()?.id ?? "",
          "apply_owner_instruction",
          {
            said,
            scope: "everything",
            text,
            replaces,
          }
        );
        expect(result).toContain(text);
        t.fake.hear(r, { kind: "words", text: "Saved." });
      });
    await save(first, first);
    const original = instructionsNow().find((i) => i.text === first);
    expect(original).toBeDefined();
    expect(readInForce("main")).toContain(original?.id ?? "missing");
    await save(exception, combined, original?.id);
    expect(readInForce("main")).toContain(combined);
    expect(readInForce("main")).not.toContain(first);
    expect(readInForce("main")).not.toContain(exception);
  });
});

test("phone changes and a late send are written into the prompt as data; the `said` gate never finds his words in them", async () => {
  const first = await askedOf(t, "Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const at = new Date(clock().getTime() - 3 * 3_600_000).toISOString();
  const next = askLife(
    t.agentService,
    {
      phoneChanges: [
        { at, key: "location", value: "approximate" },
        { at, key: "opened", value: "diagnostics" },
      ],
      words: "Is my pendant still recording?",
      wroteAt: at,
    },
    () => undefined
  );
  await flush();
  const message = t.fake.said[1]?.message ?? "";
  expect(message).toMatch(LATE);
  expect(message).toMatch(CHANGED);
  const turn = t.agentService.db
    .query<{ id: number }, [string]>(
      "select id from turn where agent_id = ? order by id desc limit 1"
    )
    .get(main()?.id ?? "")?.id;
  expect(
    hisWordsIn(t.agentService, turn ?? -1, "my pendant still recording")
  ).toBe("my pendant still recording");
  // A paraphrase records the actual words, never the model’s wording.
  expect(hisWordsIn(t.agentService, turn ?? -1, "Save my preference")).toBe(
    "Is my pendant still recording?"
  );
  expect(() => hisWordsIn(t.agentService, undefined, "off-turn")).toThrow(
    "acts only on a turn of his words"
  );
  t.fake.hear(first.ref, { kind: "words", text: "Yes." });
  t.fake.exit(first.ref);
  expect((await next) as unknown).toEqual(reply("Yes."));
  // Sent at once (written under a minute ago): no times, and no changes, no line.
  const now = askLife(
    t.agentService,
    { words: "Thanks", wroteAt: clock().toISOString() },
    () => undefined
  );
  await flush();
  expect(t.fake.said[2]?.message).toEndWith(
    '\nHis words, through Ask Life: "Thanks"'
  );
  expect(t.fake.said[2]?.message).not.toContain("changedOnPhone");
  t.fake.hear(first.ref, { kind: "words", text: "Sure." });
  t.fake.exit(first.ref);
  expect((await now) as unknown).toEqual(reply("Sure."));
});

test("his words set one of his phone's own settings: a `phone.*` change, carried by the answer as a `setting` act his phone re-reads on; never on words not his", async () => {
  const before = readSettings();
  const results: string[] = [];
  const setting = async (args: Record<string, unknown>) => {
    results.push(
      await callAgentToolOf(t, main()?.id ?? "", "change_setting", args)
    );
  };
  const words = "Switch to dark appearance";
  try {
    const switched = await askedOf(t, words, async (r) => {
      await setting({
        changes: [{ key: "phone.appearance", value: "sideways" }],
        said: words,
      });
      await setting({
        changes: [{ key: "phone.appearance", value: "dark" }],
        said: "Switch to dark mode",
      });
      t.fake.hear(r, { kind: "words", text: "Switched to dark." });
    });
    expect(results[0]).toContain("Not done");
    expect(results[1]).not.toContain("Not done");
    expect(switched.answer as unknown).toEqual(
      reply("Switched to dark.", {
        acts: [{ kind: "done", what: "Changed Theme" }, { kind: "setting" }],
      })
    );
    expect(readSettings().phone?.appearance).toBe("dark");
  } finally {
    setSettings({ phone: before.phone ?? null });
  }
});

test("one `change_setting` reports each change as `done`, and one of his phone's own also as `setting`", async () => {
  const before = readSettings();
  try {
    const words = "Pay in baht with Kasikorn, spend 40 a month, and dark mode";
    const both = await askedOf(t, words, async (r) => {
      await callAgentToolOf(t, main()?.id ?? "", "change_setting", {
        changes: [
          {
            key: "payments.payWith",
            value: [
              {
                app: { name: "K PLUS", url: "https://kplus.example/pay" },
                currency: "THB",
              },
            ],
          },
        ],
        said: words,
      });
      await callAgentToolOf(t, main()?.id ?? "", "change_setting", {
        changes: [
          { key: "budget.monthlyUsd", value: 40 },
          { key: "phone.appearance", value: "dark" },
        ],
        said: words,
      });
      t.fake.hear(r, { kind: "words", text: "Done." });
    });
    expect(both.answer as unknown).toEqual(
      reply("Done.", {
        acts: [
          { kind: "done", what: "Changed Pay with" },
          { kind: "done", what: "Changed Monthly limit, Theme" },
          { kind: "setting" },
        ],
      })
    );
    expect(readSettings().budget?.monthlyUsd).toBe(40);
  } finally {
    setSettings({
      budget: before.budget ?? null,
      payments: before.payments ?? null,
      phone: before.phone ?? null,
    });
  }
});

test('Ask Life changes a setting only within the gate\'s rules: no `confirmed` at its agent tool server, so a setting needing his "Are you sure?" is refused and nothing is written', async () => {
  const before = JSON.stringify(readSettings());
  const words = "Read my history from March 2021";
  const results: string[] = [];
  await askedOf(t, words, async (r) => {
    const args = {
      changes: [{ key: "backfillFrom", value: "2021-03-01" }],
      said: words,
    };
    results.push(
      await callAgentToolOf(t, main()?.id ?? "", "change_setting", args),
      await callAgentToolOf(t, main()?.id ?? "", "change_setting", {
        ...args,
        confirmed: true,
      })
    );
    t.fake.hear(r, { kind: "words", text: "Change it in Settings." });
  });
  expect(results[0]).toContain("needs his");
  expect(results[1]).toContain('"isError":true');
  expect(JSON.stringify(readSettings())).toBe(before);
});

test("a setting set to the value it already has, or a design reset at its defaults, changes nothing and leaves no receipt", async () => {
  const before = readSettings();
  try {
    const words = "Spend 40 a month, and reset the design";
    const { answer } = await askedOf(t, words, async (r) => {
      const set = {
        changes: [{ key: "budget.monthlyUsd", value: 40 }],
        said: words,
      };
      await callAgentToolOf(t, main()?.id ?? "", "change_setting", set);
      await callAgentToolOf(t, main()?.id ?? "", "change_setting", set);
      await callAgentToolOf(t, main()?.id ?? "", "change_design", {
        change: { kind: "resetAll" },
        said: words,
      });
      t.fake.hear(r, { kind: "words", text: "Done." });
    });
    expect(answer.kind === "reply" && answer.acts).toEqual([
      { kind: "done", what: "Changed Monthly limit" },
    ]);
  } finally {
    setSettings({ budget: before.budget ?? null });
  }
});
