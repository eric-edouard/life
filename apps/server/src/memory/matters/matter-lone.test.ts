import { expect, test } from "bun:test";
import { Matter } from "../../records/matter-version";
import type { Observation } from "../../records/observation";
import { NO_DELETIONS } from "../deletions";
import { OWNER } from "../read-truth";
import { isMatterMoveHidden, shouldInterrupt } from "./matter-delivery";
import { loneStepMattersOf } from "./matter-lone";
import { type MatterRecords, ownerStepsOf } from "./matter-steps";
import { dueAtOf } from "./matter-sweep";
import { matterBookOf } from "./matters";

const obs = (n: number, over: Partial<Observation>) =>
  ({
    area: "home",
    at: "2026-11-02T09:00:00.000Z",
    date: "2026-11-02",
    id: `obs_${String(n).padStart(12, "0")}`,
    importance: 2,
    quote: "I'll send you the forms by Friday",
    source: { channel: "whatsapp", ref: `m${n}` },
    speaker: OWNER,
    subjects: [OWNER, "person:p-one", "project:house", "project:inf_guess"],
    text: "Send the forms to P-one",
    type: "promise",
    unit: `unit_${String(n).padStart(12, "0")}`,
    when: "2026-11-06",
    ...over,
  }) as Observation;

const recordsOf = (observations: Observation[]): MatterRecords => ({
  directions: [],
  episodeOf: new Map(),
  icons: [],
  important: [],
  isMailer: () => false,
  ledger: [],
  observations,
  projects: [],
  refOf: (r) => r,
  retired: new Map(),
  todoItems: [],
});

const hash = () => "1111111111111111";

// look-2-lone-step-never-read: a promise of his that no matter held asked him for weeks, though his reply that it was
// done sat in Life: no model ever read it again. Each lone step he owes becomes a one-step matter the sweep
// reads, its card unchanged and no arrival woken for it.
test("look-2-lone-step-never-read: a lone step he owes joins the store, once, as its card shows", () => {
  const promise = obs(1, {});
  const voice = obs(2, {
    source: { channel: "voice", ref: "job7:4@2026-11-02T09:00:00.000Z" },
    text: "Call the plumber",
    type: "to_do",
    when: null,
  });
  const wait = obs(3, { importance: 3, type: "waiting_on_someone" });
  const all = [promise, voice, wait];
  const rec = recordsOf(all);
  const book = ownerStepsOf(rec, new Set(), "2026-12-05");
  expect(book).toHaveLength(3);

  const seeded = loneStepMattersOf(book, all, NO_DELETIONS, hash);
  expect(seeded.map((x) => x.steps)).toEqual([
    [{ due: "2026-11-06", kind: "promise", ref: promise.id }],
    [{ kind: "to_do", ref: voice.id }],
  ]);
  // As stored: every seeded line passes the record's schema (a project ref no slug takes is left out).
  for (const x of seeded) {
    expect(Matter.parse(x)).toEqual(x);
  }
  const [m, v] = seeded;
  expect(m?.sources[0]?.sourceRef).toBe("msg:whatsapp|m1");
  expect(v?.sources[0]?.sourceRef).toBe("job7:4@2026-11-02T09:00:00.000Z");
  expect(m?.people).toEqual(["person:p-one"]);
  expect(m?.projects).toEqual(["house"]);
  expect(m?.at).toBe(promise.at);
  // Its card as today, no wake, and due for a look now (said a month ago).
  const now = new Date("2026-12-05T05:00:00.000Z");
  if (!m) {
    throw new Error("no seeded matter");
  }
  expect(isMatterMoveHidden(m, now)).toBe(false);
  expect(shouldInterrupt(m, now)).toBe(false);
  expect(dueAtOf(m)).toBeLessThanOrEqual(now.getTime());

  // Held now: no lone view of it, nothing seeded again.
  const held = new Set(
    matterBookOf(seeded, rec, "2026-12-05").flatMap((matter) =>
      matter.steps.map((x) => x.ref)
    )
  );
  const again = ownerStepsOf(rec, held, "2026-12-05");
  expect(again.map((x) => x.steps[0]?.ref)).toEqual([wait.id]);
  expect(loneStepMattersOf(again, all, NO_DELETIONS, hash)).toEqual([]);

  // A seeded matter he deleted is never made again.
  const deleted = {
    ...NO_DELETIONS,
    refs: new Set(seeded.map((x) => x.id)),
  };
  expect(loneStepMattersOf(book, all, deleted, hash)).toEqual([]);
});

// conditional-promise-no-matter: "if the printer arrives, I'll print the posters" became a step he owed on his
// cards; nothing is owed until its condition happens.
test("conditional-promise-no-matter: a conditional promise of his is no lone step", () => {
  const promise = obs(1, {});
  const conditional = obs(2, {
    modality: "conditional",
    quote: "If the printer arrives, I'll print the posters",
    text: "Print the posters for P-one",
    when: null,
  });
  const all = [promise, conditional];
  const book = ownerStepsOf(recordsOf(all), new Set(), "2026-12-05");
  expect(
    loneStepMattersOf(book, all, NO_DELETIONS, hash).map((m) => m.steps[0]?.ref)
  ).toEqual([promise.id]);
});
