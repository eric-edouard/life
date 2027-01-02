import { afterEach, expect, spyOn, test } from "bun:test";
import { rm } from "node:fs/promises";

import { writeJson } from "../../core/files";
import { promptNameOf } from "../../models/prompt-parts";
import { isOpenMatter } from "../matters/matter-events";
import { isOpenAndNotDormant } from "../matters/matter-steps";
import type { MatterView } from "../matters/matters";
import { nextStepNow } from "../matters/matters";
import type { People } from "../people/read-people";
import { inputsOf } from "../runs/run";
import {
  projectInputOf,
  projectSituations,
  projectTargetsOf,
} from "./project-situations";
import {
  projectSituationPath,
  projectStepRefsOf,
  readProjectSituationNow,
} from "./situation-parts";

const RULES = { isOpenMatter, isOpenAndNotDormant, nextStepNow };

const ID = "test-harbor";
const S1 = "obs_aaaaaaaaaaaa";
const S2 = "obs_bbbbbbbbbbbb";

afterEach(() => rm(projectSituationPath(ID), { force: true }));

const step = (ref: string, text = "Quote sent") => ({
  at: "2026-11-10T09:00:00Z",
  day: "2026-11-10",
  kind: "promise" as const,
  quote: "",
  ref,
  text,
});
const matter = (
  over: Partial<MatterView> & { projects?: string[] } = {}
): MatterView => ({
  areas: [],
  hasOwnOpenStep: false,
  id: "matter_000000000001",
  important: false,
  lifecycle: "open",
  name: "Boat repair",
  openSteps: [step(S1)],
  owedTo: [],
  projects: [ID],
  status: "moving",
  steps: [step(S1)],
  waitingOn: [],
  with: [],
  ...over,
});
type TruthProject = People["truth"]["projects"][number];
const project = (status: TruthProject["status"], notes = ""): TruthProject => ({
  area: "work",
  chats: [],
  deadlines: [{ date: "2026-12-01", what: "Haul-out" }],
  id: ID,
  name: "Harbor",
  notes,
  people: [],
  repos: [],
  schemaVersion: 1,
  status,
});
const people = (...projects: TruthProject[]) => ({
  nameOf: (r: string) => r,
  truth: { projects },
});

const store = (prompt = promptNameOf("memory-project-situation.v3")) =>
  writeJson(projectSituationPath(ID), {
    built: "2026-11-10T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: { engine: "claude", model: "m", prompt, run: "r" },
    parts: [
      { cites: [S1], markdown: "You sent the quote on 10 Nov." },
      { cites: [S2], markdown: "A step since re-grouped away." },
    ],
    schemaVersion: 2,
    shown: [],
    subject: ID,
  });

test("a reader shows only parts whose steps a matter of the project still holds", () => {
  store();
  expect(
    readProjectSituationNow(ID, new Set([S1])).map((p) => p.markdown)
  ).toEqual(["You sent the quote on 10 Nov."]);
  expect(readProjectSituationNow(ID, new Set())).toEqual([]);
});

test("a situation made by another prompt variant is hidden at once", () => {
  store("memory-project-situation.v0");
  expect(readProjectSituationNow(ID, new Set([S1, S2]))).toEqual([]);
});

test("a project's steps are those of the matters showing under it, dormant or not", () => {
  const truth = { projects: [project("active")] };
  const book = [
    matter(),
    matter({ status: "dormant", steps: [step(S2)] }),
    matter({ projects: ["other"], steps: [step("obs_cccccccccccc")] }),
  ];
  expect([...projectStepRefsOf(truth, book, ID)].toSorted()).toEqual([S1, S2]);
});

test("only a project underway with a running matter gets a situation", () => {
  const running = matter();
  const dormant = matter({ status: "dormant" });
  expect(
    projectTargetsOf([running], people(project("active")), [], RULES)
  ).toHaveLength(1);
  expect(
    projectTargetsOf([running], people(project("waiting")), [], RULES)
  ).toHaveLength(1);
  expect(
    projectTargetsOf([running], people(project("parked")), [], RULES)
  ).toEqual([]);
  expect(
    projectTargetsOf([running], people(project("done")), [], RULES)
  ).toEqual([]);
  expect(
    projectTargetsOf([dormant], people(project("active")), [], RULES)
  ).toEqual([]);
  expect(
    projectTargetsOf(
      [matter({ projects: ["other"] })],
      people(project("active")),
      [],
      RULES
    )
  ).toEqual([]);
});

const digestOf = (book: MatterView[], notes = "", name = "Harbor") => {
  const [t] = projectTargetsOf(
    book,
    people({ ...project("active", notes), name }),
    [],
    RULES
  );
  if (!t) {
    throw new Error("no target");
  }
  return inputsOf("p", projectInputOf(t, [], RULES));
};

test("the digest moves with the matters' words and the entry, never with a status that follows the clock", () => {
  const base = digestOf([matter()]);
  expect(digestOf([matter({ status: "stuck" })])).toBe(base);
  expect(digestOf([matter({ steps: [step(S1), step(S2, "Paid")] })])).not.toBe(
    base
  );
  expect(digestOf([matter()], "Owner note")).not.toBe(base);
});

test("a sibling matter going dormant, or a renamed project, matter or person, changes no digest", () => {
  const sibling = matter({ name: "Paint", steps: [step(S2, "Paint bought")] });
  const base = digestOf([matter(), sibling]);
  const dormant = { ...sibling, status: "dormant" } as MatterView;
  expect(digestOf([matter(), dormant])).toBe(base);
  expect(digestOf([matter(), sibling], "", "Harbour")).toBe(base);
  expect(digestOf([{ ...matter(), name: "Hull repair" }, sibling])).toBe(base);
  // The step's person is a ref in the digest, a name only in the call.
  const withAnna = matter({
    openSteps: [{ ...step(S1), with: "person:anna" }],
  });
  expect(
    JSON.stringify(projectInputOf(targetOf(withAnna), [], RULES))
  ).toContain("person:anna");
});

const targetOf = (m: MatterView) => {
  const [t] = projectTargetsOf([m], people(project("active")), [], RULES);
  if (!t) {
    throw new Error("no target");
  }
  return t;
};

test("a matter too large for one call keeps its project's situation: its steps are bounded", () => {
  const openSteps = Array.from({ length: 500 }, (_, i) =>
    step(`obs_${String(i).padStart(12, "0")}`, "x".repeat(400))
  );
  const big = matter({
    openSteps,
    steps: openSteps,
  });
  const t = targetOf(big);
  expect(t.matters).toHaveLength(1);
  expect(JSON.stringify(projectInputOf(t, [], RULES)).length).toBeLessThan(
    30_000
  );
});

test("a matter open only for being recent is not shown: its closing with the clock regenerates nothing", () => {
  const sibling = matter({ name: "Paint", steps: [step(S2, "Painted")] });
  const recent = { ...sibling, openSteps: [] } as MatterView;
  const base = digestOf([matter(), recent]);
  expect(digestOf([matter(), { ...recent, lifecycle: "closed" }])).toBe(base);
  expect(digestOf([matter()])).toBe(base);
});

test("the size a matter is packed at is what the call renders: names and statuses too", () => {
  const books = Array.from({ length: 200 }, (_, i) =>
    matter({
      name: "N".repeat(100),
      openSteps: [step(`obs_${String(i).padStart(12, "0")}`, "x".repeat(150))],
      status: "moving",
    })
  );
  const [t] = projectTargetsOf(books, people(project("active")), [], RULES);
  const rendered = JSON.stringify(
    t
      ? projectInputOf(t, [], RULES).matters.map((m, i) => ({
          ...m,
          name: t.matters[i]?.name,
          status: t.matters[i]?.status,
        }))
      : []
  );
  expect(t?.matters.length).toBeGreaterThan(0);
  expect(t?.matters.length).toBeLessThan(200);
  expect(rendered.length).toBeLessThan(40_000);
});

test("an open request shows as his pending decision, not the draft next step", () => {
  const m = matter({
    nextStep: {
      at: "2026-11-10T09:00:00Z",
      by: "life",
      kind: "do",
      text: "Send the quote",
    },
  });
  const requestsForOwner = [{ question: "Approve the quote?", subject: S1 }];
  expect(
    JSON.stringify(
      projectInputOf(
        {
          ...targetOf(m),
          matters: [m],
        },
        requestsForOwner,
        RULES
      )
    )
  ).toContain("Approve the quote?");
  expect(nextStepNow(m, [])?.text).toBe("Send the quote");
});

test("a night with nothing changed asks once: a built situation is not asked again", async () => {
  const models = await import("../../models/llm");
  const book = matter({ steps: [step(S1)] });
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    parts: [{ cites: [S1], markdown: "You sent the quote." }],
  });
  const p: Pick<People, "nameOf" | "truth"> = {
    nameOf: (r: string) => r,
    truth: {
      areas: [],
      chats: [],
      me: { text: "" },
      organizations: [],
      people: [],
      projects: [{ ...project("active"), notes: "", repos: [] }],
    },
  };
  try {
    const night = {
      book: () => Promise.resolve([book]),
      requestsForOwner: () => [],
      ...RULES,
    };
    await projectSituations(p, night);
    await projectSituations(p, night);
    expect(ask).toHaveBeenCalledTimes(1);
  } finally {
    ask.mockRestore();
  }
});
