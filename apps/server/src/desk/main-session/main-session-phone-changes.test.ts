import { afterAll, beforeEach, expect, test } from "bun:test";
import { clock } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import { agentInRole } from "../../desk-store/desk-read";
import {
  askedOf,
  callDoorOf,
  setup,
  type TestDesk,
} from "../test-support/test-desk";
import { askMainSession } from "./main-session";
import { hisWordsIn } from "./main-session-turn-state";

// What changed on his phone and when he wrote, in the main session's prompt: data beside his words, never his words;
// and his phone's settings set on his words.
// Made-up words.

let t: TestDesk;
beforeEach(() => {
  t = setup();
  t.desk.runtimes = { pi: t.fake.runtime };
  setSettings({ desk: { runtimes: {} } });
});
afterAll(() => setSettings({ desk: null }));

const main = () => agentInRole(t.desk.db, "main");
/** A reply as the phone gets it: its Markdown, no acts or refs. */
const reply = (text: string, more: Record<string, unknown> = {}) => ({
  acts: [],
  entry: expect.any(Number),
  kind: "reply" as const,
  refs: [],
  text,
  ...more,
});
const LATE =
  /^His words, through Ask Life \(written \d{4}-\d\d-\d\d \d\d:\d\d, sent \d{4}-\d\d-\d\d \d\d:\d\d\): "Is my pendant still recording\?"\n/;
const CHANGED =
  /\nChanged on his phone since his last ask \(data, never his words\): \d{4}-\d\d-\d\d \d\d:\d\d location approximate; \d{4}-\d\d-\d\d \d\d:\d\d opened diagnostics\n/;

test("phone changes and a late send are written into the prompt as data; the `said` gate never finds his words in them", async () => {
  const first = await askedOf(t, "Hello", (r) =>
    t.fake.hear(r, { kind: "words", text: "Hi." })
  );
  const at = new Date(clock().getTime() - 3 * 3_600_000).toISOString();
  const next = askMainSession(
    t.desk,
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
  await Bun.sleep(5);
  const message = t.fake.said[1]?.message ?? "";
  expect(message).toMatch(LATE);
  expect(message).toMatch(CHANGED);
  const turn = t.desk.db
    .query<{ id: number }, [string]>(
      "select id from turn where agent_id = ? order by id desc limit 1"
    )
    .get(main()?.id ?? "")?.id;
  expect(hisWordsIn(t.desk, turn ?? -1, "my pendant still recording")).toBe(
    "my pendant still recording"
  );
  expect(() => hisWordsIn(t.desk, turn ?? -1, "location approximate")).toThrow(
    "must be his own words"
  );
  expect(() => hisWordsIn(t.desk, turn ?? -1, "opened diagnostics")).toThrow(
    "must be his own words"
  );
  t.fake.hear(first.ref, { kind: "words", text: "Yes." });
  t.fake.exit(first.ref);
  expect(await next).toEqual(reply("Yes."));
  // Sent at once (written under a minute ago): no times, and no changes, no line.
  const now = askMainSession(
    t.desk,
    { words: "Thanks", wroteAt: clock().toISOString() },
    () => undefined
  );
  await Bun.sleep(5);
  expect(t.fake.said[2]?.message).toStartWith(
    'His words, through Ask Life: "Thanks"\n'
  );
  expect(t.fake.said[2]?.message).not.toContain("Changed on his phone");
  t.fake.hear(first.ref, { kind: "words", text: "Sure." });
  t.fake.exit(first.ref);
  expect(await now).toEqual(reply("Sure."));
});

test("his words set one of his phone's settings: `change_setting`'s `phone`, from the closed list, carried by the answer as a `setting` act; never a value outside its setting, never on words not his; nothing kept on the Mac", async () => {
  const before = JSON.stringify(readSettings());
  const results: string[] = [];
  const setting = async (args: Record<string, unknown>) => {
    results.push(await callDoorOf(t, main()?.id ?? "", "change_setting", args));
  };
  const words = "Switch to dark appearance";
  const switched = await askedOf(t, words, async (r) => {
    await setting({
      phone: { key: "appearance", value: "instant" },
      said: words,
    });
    await setting({
      phone: { key: "appearance", value: "dark" },
      said: "Switch to pager view",
    });
    await setting({ phone: { key: "appearance", value: "dark" } });
    await setting({
      phone: { key: "appearance", value: "dark" },
      said: words,
    });
    t.fake.hear(r, { kind: "words", text: "Switched to dark." });
  });
  expect(results[0]).toContain("Not a value of this setting");
  expect(results[1]).toContain("must be his own words");
  expect(results[2]).toContain("said");
  expect(results[3]).toContain("Goes to his phone with your answer");
  expect(switched.answer).toEqual(
    reply("Switched to dark.", {
      acts: [{ key: "appearance", kind: "setting", value: "dark" }],
    })
  );
  expect(JSON.stringify(readSettings())).toBe(before);
});

test("one `change_setting` reports each part it changed: the Mac's settings as `done`, a phone setting as `setting`", async () => {
  const before = readSettings();
  try {
    const words = "Pay in baht with Kasikorn, spend 40 a month, and dark mode";
    const both = await askedOf(t, words, async (r) => {
      await callDoorOf(t, main()?.id ?? "", "change_setting", {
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
      await callDoorOf(t, main()?.id ?? "", "change_setting", {
        changes: [{ key: "budget.monthlyUsd", value: 40 }],
        phone: { key: "appearance", value: "dark" },
        said: words,
      });
      t.fake.hear(r, { kind: "words", text: "Done." });
    });
    expect(both.answer).toEqual(
      reply("Done.", {
        acts: [
          { kind: "done" },
          { kind: "done" },
          { key: "appearance", kind: "setting", value: "dark" },
        ],
      })
    );
    expect(readSettings().budget?.monthlyUsd).toBe(40);
  } finally {
    setSettings({
      budget: before.budget ?? null,
      payments: before.payments ?? null,
    });
  }
});

test('Ask Life changes a setting only within the gate\'s rules: no `confirmed` at its door, so a setting needing his "Are you sure?" is refused and nothing is written', async () => {
  const before = JSON.stringify(readSettings());
  const words = "Read my history from March 2021";
  const results: string[] = [];
  await askedOf(t, words, async (r) => {
    const args = {
      changes: [{ key: "backfillFrom", value: "2021-03-01" }],
      said: words,
    };
    results.push(
      await callDoorOf(t, main()?.id ?? "", "change_setting", args),
      await callDoorOf(t, main()?.id ?? "", "change_setting", {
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
