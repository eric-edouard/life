import { afterEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";

import { writeJson } from "../../core/files";
import { setSettings, settings } from "../../core/settings";
import { promptNameOf } from "../../models/prompt-parts";
import { Correction } from "../../records/correction";
import { OWNER } from "../identity/read-truth";
import { situationPath } from "../store/memory-paths";
import { OWNER_SITUATION_PROMPT } from "./situation-parts";
import { lastPartsOf, mayKeepRefOf } from "./situations";

// When the owner's page is shown its own last version (`lastPartsOf`): each case on its own. Made-up lines.

const A = "ep_aaaaaaaaaaaa";
const FACT = "obs_aaaaaaaaaaaa";
const B = "ep_bbbbbbbbbbbb";
const PART = { cites: [A], markdown: "- You sleep at Dana's since 3 Nov." };
const LINKED = {
  cites: [A],
  markdown: `- [Dana](life:${B}) cooks on Friday.`,
};
const ON_PAGE = { cites: [OWNER], markdown: "- You like early trains." };
const PARTS = [PART, LINKED, ON_PAGE];
const READ = {
  [A]: ["read:aaaaaaaaaaaaaaaa"],
  [B]: ["read:bbbbbbbbbbbbbbbb"],
  [OWNER]: ["page-line:0000000000000000", "page-line:1111111111111111"],
};
const BUILT = "2026-11-06T09:00:00.000Z";
const TODAY = "2026-11-06";

const was = settings().personal;
afterEach(async () => {
  setSettings({ personal: was ?? null });
  await rm(situationPath(OWNER), { force: true });
});

const store = (
  prompt = promptNameOf(OWNER_SITUATION_PROMPT),
  readings = Object.values(READ).flat()
) =>
  writeJson(situationPath(OWNER), {
    built: BUILT,
    inputs: "0123456789abcdef",
    madeBy: { engine: "claude", model: "m", prompt, run: "r" },
    parts: PARTS,
    schemaVersion: 2,
    shown: [OWNER, A, B, FACT, mayKeepRefOf(), ...readings],
    subject: OWNER,
  });

const now = (
  over: {
    corrections?: Correction[];
    mayKeep?: string;
    read?: Record<string, string[]>;
    today?: string;
  } = {}
) =>
  lastPartsOf(new Map(Object.entries(over.read ?? READ)), {
    corrections: over.corrections ?? [],
    mayKeep: over.mayKeep,
    today: over.today ?? TODAY,
  });

const said = (c: object, at = "2026-11-06T10:00:00.000Z") => [
  Correction.parse({ at, schemaVersion: 1, ...c }),
];

test("the page built earlier the same day is shown, his older corrections and all", () => {
  store();
  expect(now()).toEqual(PARTS);
  expect(
    now({
      corrections: said(
        { kind: "outdated", observations: [FACT] },
        "2026-11-05T10:00:00.000Z"
      ),
    })
  ).toEqual(PARTS);
});

test.each([
  ["not important", { kind: "not-important", observations: [FACT] }],
  ["outdated", { kind: "outdated", observations: [FACT] }],
  [
    "who someone is",
    {
      kind: "not-at-organization",
      organization: "person:b",
      person: "person:a",
    },
  ],
  [
    "a deletion",
    { kind: "deleted", refs: [FACT], said: "0", withSources: false },
  ],
])("no last page after a newer correction: %s", (_what, correction) => {
  store();
  expect(now({ corrections: said(correction) })).toEqual([]);
});

test("a source told anew or gone takes the lines resting on it or linking to it, and no other", () => {
  store();
  expect(now({ read: { ...READ, [B]: ["read:cccccccccccccccc"] } })).toEqual([
    PART,
    ON_PAGE,
  ]);
  expect(now({ read: { [A]: READ[A], [B]: READ[B] } })).toEqual([PART, LINKED]);
  expect(now({ read: { ...READ, [A]: ["read:cccccccccccccccc"] } })).toEqual([
    ON_PAGE,
  ]);
});

test("a new source leaves every earlier line", () => {
  store();
  expect(
    now({ read: { ...READ, ep_cccccccccccc: ["read:cccccccccccccccc"] } })
  ).toEqual(PARTS);
});

test("a line added to his page leaves every earlier line; one gone or told anew takes those resting on the page", () => {
  store();
  const [first = "", second = ""] = READ[OWNER];
  const added = "page-line:2222222222222222";
  const withPage = (...page: string[]) =>
    now({ read: { ...READ, [OWNER]: page } });
  expect(withPage(added, second, first)).toEqual(PARTS);
  expect(withPage(first)).toEqual([PART, LINKED]);
  expect(withPage(first, added)).toEqual([PART, LINKED]);
});

test("no line resting on his page from a version that kept no page lines", () => {
  store(undefined, [READ[A], READ[B]].flat());
  expect(now()).toEqual([PART, LINKED]);
});

test("no last page once his words on what Life may keep change", () => {
  store();
  expect(now({ mayKeep: "No health." })).toEqual([]);
});

test("no last page once an add-on is switched off", () => {
  setSettings({ personal: { aboutMe: {}, personas: {}, relationships: {} } });
  store();
  expect(now()).toEqual(PARTS);
  setSettings({ personal: null });
  expect(now()).toEqual([]);
});

test("no last page on a new day", () => {
  store();
  expect(now({ today: "2026-11-07" })).toEqual([]);
});

test("no last page from an older prompt", () => {
  store("memory-situation.v6");
  expect(now()).toEqual([]);
});
