import { expect, test } from "bun:test";
import { MatterUpsert } from "../../records/matter-version";
import { projectsShownOf } from "../../records/truth";
import { MAX_READS, observeMatter } from "./matter-observer";
import type { ObserverReaders } from "./matter-observer-readers";
import { applyUpsert } from "./matter-state";

// Identity in one observer run: which ids it may act on (shown, indexed, looked up) and how a key finds its matter.

const NOW = new Date("2026-12-02T10:00:00Z");

const makeMatter = (
  key: string,
  overrides: Partial<Parameters<typeof MatterUpsert.parse>[0]> = {}
) => {
  const res = applyUpsert(
    undefined,
    MatterUpsert.parse({
      delivery: "offer",
      evidence: "strong",
      goal: `Handle ${key}`,
      impact: "high",
      matterKey: key,
      people: ["person:p-one"],
      sources: [
        {
          at: "2026-12-01T09:00:00Z",
          channel: "gmail",
          quote: "Please handle this invoice",
          sourceRef: `msg:gmail|${key}`,
        },
      ],
      title: `Matter ${key}`,
      ...overrides,
    }),
    { at: "2026-12-01T10:00:00Z", policyHash: "0123456789abcdef" }
  );
  if (!res.ok) {
    throw new Error(`failed to create matter ${key}: ${res.reason}`);
  }
  return res.matter;
};

const fakeReaders = (): ObserverReaders => {
  const ok = <R>(request: R, payload: unknown = "") =>
    Promise.resolve({ fresh: {}, payload, request, status: "ok" as const });
  return {
    appointments: () => ok({ kind: "appointments" as const }, []),
    openSteps: async () => new Map(),
    payments: (req) => ok(req, []),
    projects: async () => [],
    search: (req) => ok(req),
    source: () => Promise.resolve(undefined),
    unit: (req) => ok(req),
  };
};

test("an upsert naming an id the run was never shown is refused, never made into a new matter", async () => {
  const res = await observeMatter(
    {
      items: [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "gmail",
          people: [],
          sourceRef: "msg:gmail|inv-9",
          text: "Please pay invoice 9.",
        },
      ],
      matters: [],
    },
    {
      ask: () =>
        Promise.resolve({
          upserts: [
            {
              evidence: "strong",
              goal: "Pay invoice 9",
              id: "matter_0123456789ab",
              impact: "high",
              matterKey: "invoice-9",
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  quote: "Please pay invoice 9.",
                  sourceRef: "msg:gmail|inv-9",
                },
              ],
              title: "Pay invoice 9",
            },
          ],
        }),
      now: NOW,
      readers: fakeReaders(),
    }
  );
  expect(res.applied).toEqual([]);
  expect(res.rejected).toEqual([
    { id: "matter_0123456789ab", kind: "upsert", reason: "unknown_id" },
  ]);
});

test("an open matter the call was not shown is listed in openIndex and updatable by its id; a closed one is not", async () => {
  const open = makeMatter("power-co-invoice", { people: ["person:p-two"] });
  const closed = {
    ...makeMatter("old-invoice"),
    closedAt: "2026-12-01T12:00:00Z",
    state: "done" as const,
  };
  let shown: unknown;
  const upsertOf = (id: string, key: string) => ({
    evidence: "strong",
    goal: "Pay it",
    id,
    impact: "medium",
    matterKey: key,
    sources: [
      {
        at: "2026-12-02T09:00:00Z",
        quote: "We received your payment.",
        sourceRef: "msg:gmail|receipt",
      },
    ],
    title: "Invoice",
    wait: {
      events: [{ person: "person:p-one" }],
      expects: "Confirmation from the other party",
    },
  });
  const res = await observeMatter(
    {
      items: [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "gmail",
          people: [],
          sourceRef: "msg:gmail|receipt",
          text: "We received your payment.",
        },
      ],
      lookup: [open, closed],
      matters: [],
    },
    {
      ask: (input) => {
        shown = (input as { openIndex: unknown }).openIndex;
        return Promise.resolve({
          upserts: [
            upsertOf(open.id, open.matterKey),
            upsertOf(closed.id, closed.matterKey),
          ],
        });
      },
      now: NOW,
      readers: fakeReaders(),
    }
  );
  expect(shown).toEqual([
    { id: open.id, matterKey: open.matterKey, title: open.title },
  ]);
  expect(res.applied.map((m) => m.id)).toEqual([open.id]);
  expect(res.rejected).toEqual([
    { id: closed.id, kind: "upsert", reason: "unknown_id" },
  ]);
});

test("a key the call was not shown still finds its closed matter in the store, so the reopen guard holds (the sweep's colliding key)", async () => {
  const closed = {
    ...makeMatter("parcel-refund"),
    closedAt: "2026-12-01T12:00:00Z",
    state: "done" as const,
  };
  const res = await observeMatter(
    { items: [], lookup: [closed], matters: [] },
    {
      ask: () =>
        Promise.resolve({
          upserts: [
            {
              evidence: "strong",
              goal: "Handle parcel-refund",
              impact: "high",
              matterKey: "parcel-refund",
              sources: [
                {
                  at: "2026-12-01T09:00:00Z",
                  channel: "gmail",
                  quote: "Please handle this invoice",
                  sourceRef: "msg:gmail|parcel-refund",
                },
              ],
              title: "Matter parcel-refund",
            },
          ],
        }),
      now: NOW,
      readers: fakeReaders(),
    }
  );
  expect(res.applied).toEqual([]);
  expect(res.rejected.map((r) => r.reason)).toEqual(["reopen_blocked"]);
});

test("a matter read finds any matter by words or person and lets the run update it; reads stop at MAX_READS", async () => {
  const hidden = makeMatter("dentist-bill", { people: ["person:p-two"] });
  const other = makeMatter("garden-hose");
  const reads: number[] = [];
  const res = await observeMatter(
    {
      items: [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "gmail",
          people: [],
          sourceRef: "msg:gmail|dentist-2",
          text: "Reminder: the dentist bill is due Friday.",
        },
      ],
      lookup: [hidden, other],
      matters: [],
    },
    {
      ask: (payload, round) => {
        const p = payload as { reads: unknown[]; readsRemaining: number };
        reads.push(p.readsRemaining);
        if (round === 1) {
          return Promise.resolve({
            need: [
              { kind: "matter", query: "Dentist bill" },
              ...Array.from({ length: MAX_READS + 3 }, () => ({
                kind: "appointments",
              })),
            ],
          });
        }
        return Promise.resolve({
          upserts: [
            {
              evidence: "strong",
              goal: "Pay the dentist bill by Friday",
              id: hidden.id,
              impact: "high",
              matterKey: hidden.matterKey,
              sources: [
                {
                  at: "2026-12-02T09:00:00Z",
                  quote: "the dentist bill is due Friday",
                  sourceRef: "msg:gmail|dentist-2",
                },
              ],
              title: "Pay the dentist bill",
              wait: {
                events: [{ person: "person:p-one" }],
                expects: "Confirmation from the other party",
              },
            },
          ],
        });
      },
      now: NOW,
      readers: fakeReaders(),
    }
  );
  expect(reads).toEqual([MAX_READS, 0]);
  expect(res.rejected).toEqual([]);
  expect(res.applied.map((m) => [m.id, m.rev])).toEqual([[hidden.id, 2]]);
});

// observer-cites-a-unit: a new matter citing a unit the run opened, as a card link and as its primary, is stored on the
// unit's line its quote is in, that line its primary.
test("a unit the run opened, cited and named primary, is stored as its line", async () => {
  const U = "unit_000000000077";
  const LINE = "msg:gmail|forms-7";
  let rounds = 0;
  const readers = fakeReaders();
  readers.unit = (request) =>
    Promise.resolve({
      fresh: { [LINE]: { text: "Posted the signed forms by EMS today" } },
      payload: "",
      request,
      status: "ok",
    });
  const res = await observeMatter(
    {
      items: [
        {
          at: "2026-12-02T09:00:00Z",
          channel: "gmail",
          people: [],
          sourceRef: "msg:gmail|reminder-7",
          text: "Did the forms go out?",
        },
      ],
      matters: [],
    },
    {
      ask: () => {
        rounds += 1;
        return Promise.resolve(
          rounds === 1
            ? { need: [{ kind: "unit", unitId: U }] }
            : {
                upserts: [
                  {
                    evidence: "strong",
                    goal: "Confirm the forms arrived",
                    impact: "medium",
                    matterKey: "signed-forms",
                    primary: `life:${U}`,
                    sources: [
                      {
                        at: "2026-12-02T09:00:00Z",
                        quote: "Did the forms go out?",
                        sourceRef: "msg:gmail|reminder-7",
                      },
                      {
                        at: "2026-12-01T09:00:00Z",
                        quote: "Posted the signed forms by EMS",
                        sourceRef: `life:${U}`,
                      },
                    ],
                    title: "Signed forms",
                    wait: {
                      events: [{ person: "person:p-one" }],
                      expects: "Confirmation from the other party",
                    },
                  },
                ],
              }
        );
      },
      now: NOW,
      readers,
    }
  );
  expect(res.rejected).toEqual([]);
  const [matter] = res.applied;
  expect(matter?.sources.map((s) => s.sourceRef)).toEqual([
    "msg:gmail|reminder-7",
    LINE,
  ]);
  expect(matter?.primarySource).toBe(LINE);
});

// ending-asked-on-own-line: a held matter is judged on all it was asked to do, what closed it, and whether he was asked;
// its project comes with it, as he wrote it in truth/, never Life's reading of it (prompts audit R4).
test("case observer-reads-project-entry: the observer sees a held matter's steps, closing refs and ask, and its project's own entry", async () => {
  const matter = {
    ...makeMatter("held"),
    closedAt: "2026-12-01T11:00:00.000Z",
    closedBy: "life" as const,
    closingRefs: ["msg:whatsapp|later"],
    projects: ["test-app", "quiet"],
    state: "ending_unconfirmed" as const,
    steps: [
      {
        ending: "ending_unconfirmed" as const,
        kind: "to_do" as const,
        ref: "obs_000000000001",
      },
    ],
  };
  let payload: unknown;
  await observeMatter(
    { items: [], lookup: [matter], matters: [matter] },
    {
      ask: (p) => {
        payload = p;
        return Promise.resolve({});
      },
      now: NOW,
      readers: {
        ...fakeReaders(),
        projects: async (ids) =>
          projectsShownOf(
            [
              {
                area: "work",
                chats: [],
                deadlines: [],
                goal: "Ship the beta",
                id: "test-app",
                name: "Test app",
                people: [],
                repos: [],
                schemaVersion: 1,
                status: "active",
              },
            ],
            ids
          ),
      },
    }
  );
  const shown = payload as {
    matters: { closingRefs: string[]; endingAskedAt: null; steps: unknown }[];
    projects: unknown;
  };
  expect(shown.matters[0]?.steps).toEqual(matter.steps);
  expect(shown.matters[0]?.closingRefs).toEqual(["msg:whatsapp|later"]);
  expect(shown.matters[0]?.endingAskedAt).toBeNull();
  expect(shown.projects).toEqual([
    {
      deadlines: [],
      goal: "Ship the beta",
      id: "test-app",
      name: "Test app",
      status: "active",
    },
  ]);
});
