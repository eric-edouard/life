import { afterEach, expect, test } from "bun:test";
import { readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { writeJson } from "../../core/files";
import { LIFE_CODE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import { setSettings, settings } from "../../core/settings";
import { MAY_KEEP, promptNameOf, promptText } from "../../models/prompt-parts";
import type { Episode } from "../../records/episode";
import { deletionsNow } from "../corrections/corrections";
import { shownKeyOf } from "../corrections/deletions";
import { hiddenIdsOf } from "../corrections/status-folds";
import { OWNER } from "../identity/read-truth";
import { inputsOf } from "../runs/run";
import { situationPath } from "../store/memory-paths";
import {
  situationBlock,
  situationPartsOf,
  withKeptParts,
} from "./situation-parts";
import { readSituationNow } from "./situation-reads";
import {
  backingRefsOf,
  wordsReadByRefOf,
  inNoEpisode,
  looseFactsOf,
  ownerWordOn,
  pageWithLooseFacts,
  situationEpisodesOf,
  situationInputOf,
  targetsOf,
  withoutDeletedWords,
} from "./situations";

const MARKERS = /<!-- \/?part(:\w+)? -->/g;
const MAY_KEEP_PART = /<!-- part:mayKeep -->.*?<!-- \/part -->/;
const RELATIONSHIP_WORDS = /jealous|couple|Between us|get along|close: true/;
const REF = "person:test-ana";
const A = "ep_aaaaaaaaaaaa";
const B = "ep_bbbbbbbbbbbb";

afterEach(async () => {
  await rm(situationPath(REF), { force: true });
});

test("a reader shows only parts whose episodes are still live; the page and injected extra refs always stand", () => {
  const was = settings().personal;
  setSettings({ personal: { histories: { from: "2024-01" } } });
  try {
    writeJson(situationPath(REF), {
      built: "2026-11-05T00:00:00.000Z",
      inputs: "0123456789abcdef",
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: promptNameOf("memory-situation.v6"),
        run: "r",
      },
      parts: [
        { cites: [A], markdown: "Ana stays at your flat since 20 Mar." },
        { cites: [B], markdown: "An episode since re-read away." },
        { cites: [REF, `${REF}/story`], markdown: "Friends since 2019." },
      ],
      schemaVersion: 2,
      shown: [],
      subject: REF,
    });
    const withAna = { id: A, people: [{ ref: REF }] };
    const same = (r: string) => r;
    const withStory = (ref: string) => [`${ref}/story`];
    expect(
      situationBlock(
        "Situation",
        readSituationNow(REF, [withAna], same, withStory)
      )
    ).toEqual([
      'Situation (Life\'s reading, written to Test as "you"):',
      `Ana stays at your flat since 20 Mar. [${A}]`,
      `Friends since 2019. [${REF}, ${REF}/story]`,
      "",
    ]);
    // An episode still standing but no longer with her: her part on it goes.
    expect(
      readSituationNow(REF, [{ id: A, people: [] }], same, withStory).map(
        (p) => p.markdown
      )
    ).toEqual(["Friends since 2019."]);
    // Her story gone: the part citing it goes too.
    expect(readSituationNow(REF, [], same, () => [])).toEqual([]);
  } finally {
    setSettings({ personal: was ?? null });
  }
});

test("his own situation may cite any standing episode: his episodes leave him out of their people", () => {
  writeJson(situationPath(OWNER), {
    built: "2026-11-05T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: {
      engine: "claude",
      model: "m",
      prompt: promptNameOf("memory-owner-situation.v2"),
      run: "r",
    },
    parts: [{ cites: [A], markdown: "He moves flats in March." }],
    schemaVersion: 2,
    shown: [],
    subject: OWNER,
  });
  expect(
    readSituationNow(
      OWNER,
      [{ id: A, people: [] }],
      (r) => r,
      () => []
    ).map((p) => p.markdown)
  ).toEqual(["He moves flats in March."]);
});

const ep = (n: number, day: string, who: string, importance = 2): Episode => ({
  copies: [],
  day,
  end: null,
  id: `ep_${String(n).padStart(12, "a")}`,
  importance,
  madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
  people: [{ ref: who, role: "with" }],
  place: null,
  schemaVersion: 1,
  start: day,
  title: `Title ${n}`,
  units: [],
  what: `What ${n}.`,
  within: null,
});

test("a situation's digest is its subject's episodes ending at their newest: the clock changes nothing, a new episode of theirs does", () => {
  const ana = "person:ana";
  const digest = (list: Episode[]) =>
    inputsOf(
      "p",
      situationInputOf(
        situationEpisodesOf(list, (m) => m.people[0]?.ref === ana),
        (ref) => ref
      )
    );
  const all = [
    ep(1, "2026-08-01", ana),
    ep(2, "2026-10-20", ana),
    ep(3, "2026-10-25", ana),
    ep(4, "2026-11-10", "person:bo"),
  ];
  const before = digest(all);
  // The window of 30 days ends at her newest episode: the August one is out of it, and stays out as days pass.
  expect(
    situationEpisodesOf(all, (m) => m.people[0]?.ref === ana).map((m) => m.day)
  ).toEqual(["2026-10-20", "2026-10-25"]);
  // Today moving changes nothing: the digest never holds the clock.
  // An episode of someone else changes nothing.
  expect(digest([...all, ep(6, "2026-11-12", "person:bo")])).toBe(before);
  // A new episode of hers does, however small: where he sleeps or what was paid is often said in passing.
  expect(digest([...all, ep(5, "2026-11-01", ana, 1)])).not.toBe(before);
  expect(digest([...all, ep(7, "2026-11-12", ana)])).not.toBe(before);
});

test("each episode of the last ten days comes with its facts, an older one without; a fact is no cite", () => {
  const list = [
    ep(1, "2026-10-20", "person:ana"),
    ep(2, "2026-11-10", "person:ana"),
  ];
  const fact = {
    at: "2026-11-10 09:00",
    by: "Ana",
    id: "obs_1",
    text: "Paid.",
  };
  const { episodes } = situationInputOf(
    list,
    (r) => r,
    "",
    [],
    new Map(list.map((m) => [m.id, [fact]]))
  );
  expect(episodes.map((m) => m.facts)).toEqual([
    undefined,
    [{ at: fact.at, by: "Ana", text: "Paid." }],
  ]);
});

test("a fact is among what a situation was shown only while the call sees it: a newer episode moves an older one past the window", () => {
  const old = ep(1, "2026-11-01", "person:ana");
  const facts = new Map([
    [
      old.id,
      [{ at: "2026-11-01 09:00", by: "Ana", id: "obs_1", text: "Paid." }],
    ],
  ]);
  expect(backingRefsOf([old], facts)).toEqual([...old.units, "obs_1"]);
  const newer = ep(2, "2026-11-20", "person:ana");
  expect(backingRefsOf([old, newer], facts)).toEqual([
    ...old.units,
    ...newer.units,
  ]);
});

test("each source has its own reading: only what is told anew, or loses a fact, reads differently", () => {
  const m = ep(1, "2026-11-01", "person:ana");
  const other = ep(2, "2026-11-01", "person:ana");
  const paid = {
    at: "2026-11-01 09:00",
    by: "Ana",
    id: "obs_1",
    text: "Paid.",
  };
  const readingsOf = (
    first = m,
    facts = new Map([[m.id, [paid]]]),
    text = "Ana moves on Friday."
  ) =>
    wordsReadByRefOf(
      { ref: "person:me", text },
      situationInputOf([first, other], (ref) => ref, text, [], facts).episodes
    );
  const before = readingsOf();
  const changedIn = (after: ReturnType<typeof readingsOf>) =>
    [...before.keys()].filter(
      (ref) => String(after.get(ref)) !== String(before.get(ref))
    );
  expect(changedIn(readingsOf({ ...m }))).toEqual([]);
  expect(changedIn(readingsOf({ ...m, what: "They called." }))).toEqual([m.id]);
  expect(changedIn(readingsOf(m, new Map()))).toEqual([m.id]);
  expect(
    changedIn(readingsOf(m, new Map([[m.id, [paid]]]), "Ana moved."))
  ).toEqual(["person:me"]);
  // A line added to the page leaves the readings of its other lines.
  expect(
    readingsOf(m, undefined, "Ana moves on Friday.\nAna called.").get(
      "person:me"
    )
  ).toEqual([...(before.get("person:me") ?? []), expect.any(String)]);
  // Two episodes told in the same words never share a reading: swapped wordings are still seen to have changed.
  const twins = [
    ...wordsReadByRefOf(
      { ref: "person:me", text: "" },
      situationInputOf([m, { ...m, id: other.id }], (ref) => ref).episodes
    ).values(),
  ].flat();
  expect(new Set(twins).size).toBe(3);
});

test("a fact in no episode reaches the page it is about, rebuilds it, and may be cited as that page", () => {
  const settled = {
    at: "2026-11-12 17:19",
    by: "Maps alerts",
    hiddenOn: [],
    id: "obs_1",
    refs: ["person:maps-alerts", "person:ana"],
    text: "The bakery's full name is back since 12 Nov 2026, case 48213.",
    unit: "unit_1",
  };
  const loose = [
    settled,
    { ...settled, id: "obs_2", ownerSays: "wrong: it was Ben", refs: [] },
  ];
  expect(looseFactsOf(OWNER, loose)).toHaveLength(2);
  expect(looseFactsOf("person:ana", loose)).toEqual([settled]);
  expect(looseFactsOf("person:bo", loose)).toEqual([]);
  const text = pageWithLooseFacts("# Ana", looseFactsOf(OWNER, loose));
  expect(text).toStartWith("# Ana\n## Facts of these days");
  expect(text).toContain(`- ${settled.at}, Maps alerts: ${settled.text}\n`);
  expect(text).toEndWith("(corrected: wrong: it was Ben)");
  expect(pageWithLooseFacts("# Ana", [])).toBe("# Ana");
  const list = [ep(1, "2026-11-10", "person:ana")];
  const digest = (page: string) =>
    inputsOf(
      "p",
      situationInputOf(list, (r) => r, page)
    );
  expect(digest(text)).not.toBe(digest("# Ana"));
  // Its figures are held by the page it came with.
  const part = {
    cites: [OWNER],
    markdown: "The name is back since 12 Nov (case 48213).",
  };
  expect(
    situationPartsOf({ parts: [part] }, new Set([OWNER]), {
      page: { ref: OWNER, text },
    })
  ).toEqual([part]);
});

test("a line kept by number comes back word for word with its own cites, checked like any part; a wrong number is no part", () => {
  const input = {
    episodes: [
      { id: A, what: "Your train leaves at 14:36, booking 48213." },
      { id: B, what: "You paid Pat." },
    ],
  };
  const train = {
    cites: [A],
    markdown: "- Your train leaves at 14:36, booking 48213.",
  };
  const stale = { cites: [B], markdown: "- You owe Pat EUR 720." };
  const fresh = { cites: [B], markdown: "- You paid Pat." };
  const partsOf = (parts: unknown[], shown = [A, B]) =>
    situationPartsOf(
      withKeptParts({ parts }, [train, stale]),
      new Set(shown),
      input
    );
  expect(partsOf([{ keep: 1 }, fresh])).toEqual([train, fresh]);
  // Never on cites the reply gives, nor a number of none.
  expect(partsOf([{ cites: [B], keep: 1 }, fresh])).toEqual([fresh]);
  for (const keep of [0, 3, -1, 1.5]) {
    expect(partsOf([{ keep }, fresh])).toEqual([fresh]);
  }
  // A figure the evidence no longer holds, or a cite gone since, takes the line with it.
  expect(partsOf([{ keep: 2 }, fresh])).toEqual([fresh]);
  expect(partsOf([{ keep: 1 }, fresh], [B])).toEqual([fresh]);
});

test("a fact he took off a page, or whose episode he hid or deleted, does not come back as a loose one", () => {
  const fact = {
    at: "2026-11-12 17:19",
    by: "Ana",
    hiddenOn: [] as string[],
    id: "obs_1",
    refs: ["person:ana"],
    text: "Dinner was moved.",
    unit: "unit_1",
  };
  const off = { ...fact, hiddenOn: ["person:ana"] };
  expect(looseFactsOf("person:ana", [off])).toEqual([]);
  expect(looseFactsOf(OWNER, [off])).toEqual([off]);

  const dinner = { id: "ep_00000000d1ea", units: ["unit_1"] };
  const none = new Set<string>();
  expect(inNoEpisode([fact], none, [], none)).toEqual([fact]);
  expect(inNoEpisode([fact], new Set(["unit_1"]), [dinner], none)).toEqual([]);
  // The day's readers leave a hidden or deleted episode out, so its unit looks like one of none.
  for (const kind of ["wrong", "not-important", "deleted"] as const) {
    const hidden = hiddenIdsOf([
      {
        at: "2026-11-13T09:00:00.000Z",
        schemaVersion: 1,
        ...(kind === "deleted"
          ? {
              cuts: [],
              kind,
              oldHashes: [],
              refs: [dinner.id],
              said: "that goes",
              shown: [],
              withSources: false,
            }
          : { kind, observations: [dinner.id] }),
      },
    ]);
    expect(inNoEpisode([fact], none, [dinner], hidden)).toEqual([]);
  }
});

test("one fact deleted alone takes its episode's own words, never the other facts read from it, however old", () => {
  const madeBy = {
    engine: "claude" as const,
    model: "m",
    prompt: "p",
    run: "2026-11-11T05-00-00.000Z",
  };
  const [old, bare, untouched] = [
    { ...ep(1, "2026-10-20", "person:ana"), madeBy },
    { ...ep(2, "2026-10-21", "person:ana"), madeBy },
    { ...ep(3, "2026-11-10", "person:ana"), madeBy },
  ] as const;
  const at = "2099-01-01T00:00:00.000Z";
  const deleted = {
    ...deletionsNow(),
    hidden: new Map([old, bare].map((m) => [shownKeyOf.episode(m.id), at])),
  };
  const fact = { at: "2026-10-20 09:00", by: "Ana", id: "obs_1", text: "Off." };
  const facts = new Map([[old.id, [fact]]]);
  const left = withoutDeletedWords([old, bare, untouched], facts, deleted);
  expect(left.map((m) => m.id)).toEqual([old.id, untouched.id]);
  const { episodes } = situationInputOf(left, (r) => r, "", [], facts);
  expect(episodes[0]).toEqual({
    day: old.start ?? old.day,
    facts: [{ at: fact.at, by: "Ana", text: "Off." }],
    id: old.id,
    people: old.people.map((p) => p.ref),
    place: null,
  });
  expect(episodes[1]).toHaveProperty("title", untouched.title);
});

test("a fact he corrected comes with his word; a superseded, deleted or unimportant one is not shown", () => {
  const word = (state: Parameters<typeof ownerWordOn>[1]) =>
    ownerWordOn("obs_1", state);
  const at = "2026-11-10T09:00:00.000Z";
  const hiddenOn: string[] = [];
  const retired = {
    hiddenOn,
    page: "",
    state: "retired",
    validTo: "",
  } as const;
  expect(word({ hiddenOn, state: "active" })).toEqual({});
  expect(
    word({ at, correction: "wrong", note: "it was Ben", state: "hidden" })
  ).toEqual({ ownerSays: "wrong: it was Ben" });
  expect(word({ at, by: "obs_1", ...retired, why: "sold" })).toEqual({
    ownerSays: "no longer true: sold",
  });
  expect(word({ at, by: "obs_2", ...retired, why: "newer" })).toBeNull();
  expect(word({ state: "deleted" })).toBeNull();
  expect(
    word({ at, correction: "not-important", note: null, state: "hidden" })
  ).toBeNull();
});

test("everyone with a page or an organization keeps a situation, however old their newest episode; one with none gets no call", () => {
  const all = [
    ep(1, "2026-11-10", "person:client"),
    ep(2, "2026-08-01", "person:old"),
  ];
  // He has one too, once, however many times the pages name him.
  const { kept, targets } = targetsOf(
    ["person:client", "person:old", "person:nobody", "person:me"],
    all,
    (r) => r
  );
  expect(kept).toEqual([
    "person:me",
    "person:client",
    "person:old",
    "person:nobody",
  ]);
  expect(targets.map((t) => t.ref)).toEqual([
    "person:me",
    "person:client",
    "person:old",
  ]);
});

test("the digest follows the page and, only while given, the persona; the persona's backing is no part of it", () => {
  const eps = [ep(1, "2026-11-10", "person:ana")];
  const of = (page: string, persona: { text: string; backing?: string }[]) =>
    inputsOf(
      "p",
      situationInputOf(
        eps,
        (r) => r,
        page,
        persona.map((l) => ({
          backing: l.backing ?? "solid",
          facet: "traits",
          text: l.text,
        }))
      )
    );
  expect(of("a", [])).not.toBe(of("b", []));
  expect(of("a", [])).not.toBe(of("a", [{ text: "x" }]));
  expect(of("a", [{ text: "x" }])).toBe(
    of("a", [{ backing: "old", text: "x" }])
  );
});

test("a situation is shown only while it was made by the variant the add-ons choose now", () => {
  const was = settings().personal;
  const stored = (prompt: string) =>
    writeJson(situationPath(REF), {
      built: "2026-11-05T00:00:00.000Z",
      inputs: "0123456789abcdef",
      madeBy: { engine: "claude", model: "m", prompt, run: "r" },
      parts: [
        { cites: [A], markdown: "The builder owes a quote since 3 Nov." },
      ],
      schemaVersion: 2,
      shown: [],
      subject: REF,
    });
  try {
    setSettings({ personal: { aboutMe: {}, personas: {}, relationships: {} } });
    stored("memory-situation.v6");
    expect(
      readSituationNow(
        REF,
        [{ id: A, people: [{ ref: REF }] }],
        (r) => r,
        () => []
      )
    ).toHaveLength(1);
    setSettings({ personal: null });
    // Switched off: the stored one hides at once; one made under that variant shows.
    expect(
      readSituationNow(
        REF,
        [{ id: A, people: [{ ref: REF }] }],
        (r) => r,
        () => []
      )
    ).toEqual([]);
    stored(promptNameOf("memory-situation.v6"));
    expect(promptNameOf("memory-situation.v6")).toBe(
      "memory-situation.v6-without-aboutMe-personas-relationships"
    );
    expect(
      readSituationNow(
        REF,
        [{ id: A, people: [{ ref: REF }] }],
        (r) => r,
        () => []
      )
    ).toHaveLength(1);
  } finally {
    setSettings({ personal: was ?? null });
  }
});

test("with every part on the situation prompt is its file bar the markers; with relationships off no relationship text is shown", () => {
  const was = settings().personal;
  const file = readFileSync(
    join(LIFE_CODE_DIR, "prompts", "memory-situation.v6.md"),
    "utf8"
  );
  try {
    setSettings({ personal: { aboutMe: {}, personas: {}, relationships: {} } });
    const all = promptText("memory-situation.v6");
    expect(all).toEndWith(
      file
        .replace(MAY_KEEP_PART, "")
        .replace(MARKERS, "")
        .replaceAll("{{owner}}", "Test")
        .replaceAll("{{language}}", "English")
    );
    setSettings({ personal: { aboutMe: {}, personas: {} } });
    const without = promptText("memory-situation.v6");
    expect(without).not.toMatch(RELATIONSHIP_WORDS);
    expect(without).toContain("Where things stand now");
    expect(promptNameOf("memory-situation.v6")).toBe(
      "memory-situation.v6-without-relationships"
    );
  } finally {
    setSettings({ personal: was ?? null });
  }
});

test("a reader shows the situation made under the variant now: with his words on what Life may keep, only the one stamped -with-mayKeep", () => {
  const me = join(OWNER_DATA_DIR, "truth", "me.md");
  const was = readFileSync(me, "utf8");
  const madeUnder = (mayKeep: boolean) => {
    writeJson(situationPath(REF), {
      built: "2026-11-05T00:00:00.000Z",
      inputs: "0123456789abcdef",
      madeBy: {
        engine: "claude",
        model: "m",
        prompt: promptNameOf("memory-situation.v6", mayKeep ? [MAY_KEEP] : []),
        run: "r",
      },
      parts: [{ cites: [A], markdown: "Ana stays at his flat since 20 Mar." }],
      schemaVersion: 2,
      shown: [],
      subject: REF,
    });
    return readSituationNow(
      REF,
      [{ id: A, people: [{ ref: REF }] }],
      (r) => r,
      () => []
    ).length;
  };
  try {
    expect([madeUnder(false), madeUnder(true)]).toEqual([1, 0]);
    writeFileSync(
      me,
      `${was}\n## What Life may keep\nNothing about my health.\n`
    );
    expect([madeUnder(false), madeUnder(true)]).toEqual([0, 1]);
  } finally {
    writeFileSync(me, was);
  }
});
