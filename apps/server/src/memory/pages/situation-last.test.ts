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
const PART = { cites: [A], markdown: "- You sleep at Dana's since 3 Nov." };
const BUILT = "2026-11-06T09:00:00.000Z";
const TODAY = "2026-11-06";

const was = settings().personal;
afterEach(async () => {
  setSettings({ personal: was ?? null });
  await rm(situationPath(OWNER), { force: true });
});

const store = (prompt = promptNameOf(OWNER_SITUATION_PROMPT)) =>
  writeJson(situationPath(OWNER), {
    built: BUILT,
    inputs: "0123456789abcdef",
    madeBy: { engine: "claude", model: "m", prompt, run: "r" },
    parts: [PART],
    schemaVersion: 2,
    shown: [OWNER, A, FACT, mayKeepRefOf()],
    subject: OWNER,
  });

const now = (
  over: {
    corrections?: Correction[];
    mayKeep?: string;
    shown?: string[];
    today?: string;
  } = {}
) =>
  lastPartsOf(
    new Set(over.shown ?? [OWNER, A, FACT, mayKeepRefOf(over.mayKeep)]),
    {
      corrections: over.corrections ?? [],
      mayKeep: over.mayKeep,
      today: over.today ?? TODAY,
    }
  );

const said = (c: object, at = "2026-11-06T10:00:00.000Z") => [
  Correction.parse({ at, schemaVersion: 1, ...c }),
];

test("the page built earlier the same day is shown, his older corrections and all", () => {
  store();
  expect(now()).toEqual([PART]);
  expect(
    now({
      corrections: said(
        { kind: "outdated", observations: [FACT] },
        "2026-11-05T10:00:00.000Z"
      ),
    })
  ).toEqual([PART]);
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

test("no last page once a ref it was shown is gone: superseded or read again", () => {
  store();
  expect(now({ shown: [OWNER, A, mayKeepRefOf()] })).toEqual([]);
});

test("no last page once his words on what Life may keep change", () => {
  store();
  expect(now({ shown: [OWNER, A, FACT, mayKeepRefOf("No health.")] })).toEqual(
    []
  );
});

test("no last page once an add-on is switched off", () => {
  setSettings({ personal: { aboutMe: {}, personas: {}, relationships: {} } });
  store();
  expect(now()).toEqual([PART]);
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
