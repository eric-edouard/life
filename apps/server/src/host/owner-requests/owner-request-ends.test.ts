import { afterAll, afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import { DAY } from "../../core/clock";
import { readCorrections } from "../../memory/corrections/corrections";
import type { InboxRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { submitOwnerRequest } from "../../memory/needs-owner/submit-owner-request";
import { readSubmittedRequestVersion } from "../../memory/needs-owner/submitted-request-version-reads";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import { readAll } from "../../memory/owner-requests/submitted-request-state";
import { agentQuestionsNow } from "../../memory/owner-requests/submitted-requests";
import { CORRECTIONS } from "../../memory/store/memory-paths";
import { answerWithResult } from "./answer-result";

// His answer to a request's `ends` option, with its proof (`answerWithResult`). Made-up matters and steps throughout.

let listed: ReturnType<typeof spyOn>;
// `closingOf` reads the book with his owner steps: it reads each test's `readMatterBook` spy, and `ownerSteps`.
let bookAndSteps: ReturnType<typeof spyOn>;
let ownerSteps: never[] = [];
// The made-up steps a card links open nothing here: whether its links open is `find-refs.test.ts`'s.
let refs: ReturnType<typeof spyOn>;
beforeEach(async () => {
  ownerSteps = [];
  const matters = await import("../../memory/matters/matters");
  bookAndSteps = spyOn(matters, "readMatterBookAndRecords").mockImplementation(
    async (...a) =>
      ({
        book: await matters.readMatterBook(...a),
        ownerSteps,
      }) as never
  );
  refs = spyOn(
    await import("../../memory/lookups/find-refs"),
    "readRequestRefsProblem"
  ).mockResolvedValue(undefined);
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
  listed = spyOn(
    await import("../../memory/needs-owner/owner-request-model"),
    "readRequestsForOwner"
  ).mockImplementation(
    async () =>
      await Promise.all(
        agentQuestionsNow()
          .filter((d) => d.state === "open")
          .map(
            async (d) =>
              ({
                about: [],
                cardVersion: await versionNow(d.id),
                deadline: d.deadline,
                group: "agent question",
                matter: null,
                pushId: "",
                ref: d.id,
              }) as unknown as InboxRequestForOwner
          )
      )
  );
});
afterEach(() => {
  listed.mockRestore();
  refs.mockRestore();
  bookAndSteps.mockRestore();
});
afterAll(() => {
  rmSync(OWNER_REQUESTS, { force: true });
  rmSync(CORRECTIONS, { force: true });
});

/** Runs a call and keeps every step it reports. */
const call = (ref: string, options: string[]) => {
  const steps: Record<string, unknown>[] = [];
  // The version his app read: the card's own, its matter's closing steps included.
  const result = versionNow(ref).then((cardVersion) =>
    answerWithResult(
      ref,
      { cardVersion, options },
      {
        reader: { clientId: "test", kind: "app" as const },
        report: (s) => steps.push(s),
      }
    )
  );
  return { result, steps };
};

/** Card `ref`'s version as his app reads it now. */
const versionNow = async (ref: string) => {
  const stored = readAll().get(ref);
  return stored
    ? await readSubmittedRequestVersion(stored)
    : "0000000000000000";
};

// 20 Nov 2026: "Done" on an agent's card ended nothing in Life. His pick of an `ends` option closes the matter by his
// word: its to-do items ticked, its observations outdated, with Life's words naming the card.
test("an `ends` option: the plan counts the ticks, the matter closes by his word, the asker hears it ended", async () => {
  const matter = {
    id: "matter_aaaaaaaaaaaa",
    lifecycle: "open",
    steps: [
      { kind: "to_do", ref: "obs_000000000001" },
      { kind: "todo_item", ref: "entry_000000000001" },
    ],
  };
  const book = spyOn(
    await import("../../memory/matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([matter] as never);
  const tick = spyOn(
    await import("../acts/change-todo-item"),
    "changeMatterTodoItems"
  ).mockImplementation((keys, _said, _kind, onClosed) => {
    onClosed?.(1, keys.length, keys[0] ?? "");
    return Promise.resolve([]);
  });
  try {
    const { id } = await submitOwnerRequest("planner", {
      context:
        "Each step is done: [step 1](life:obs_000000000001) [step 2](life:entry_000000000001).",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { ends: "matter", id: "done", label: "Done" },
        { id: "later", label: "Not yet" },
      ],
      question: "Is the boiler mended?",
      subject: "matter_aaaaaaaaaaaa",
      title: "Mend the boiler",
    });
    const { result, steps } = call(id, ["done"]);
    const r = await result;
    expect(steps.map((s) => s.plan ?? s.step)).toEqual([
      ["recorded", "todo_items_ticked", "ended"],
      "recorded",
      "todo_items_ticked",
      "ended",
    ]);
    // One tick's minute, then the reads and the write.
    expect(steps[0]).toMatchObject({ limitSeconds: 65 });
    const note = `"Done" on "Mend the boiler" (${id})`;
    expect(tick).toHaveBeenCalledWith(
      ["entry_000000000001"],
      note,
      "done",
      expect.any(Function)
    );
    expect(readCorrections()).toMatchObject([
      { kind: "outdated", note, observations: ["obs_000000000001"] },
    ]);
    expect(r).toMatchObject({
      changed: { ended: {}, requestForOwner: id, state: "answered" },
      done: [{ kind: "answered" }, { kind: "ended" }],
      send: null,
    });
    expect(r.changed).not.toHaveProperty("ended.error");
  } finally {
    book.mockRestore();
    tick.mockRestore();
  }
});

// Verdict on PR 699: the card's matter is the one closed. A matter's id stores its newest open step, never a unit other
// matters share; the answer finds it among open matters only, never a smaller closed one holding the same step.
test("an `ends` card on a matter's id closes that matter only: not one sharing its unit, not a closed one holding its step", async () => {
  const todo = (ref: string) => ({ kind: "to_do", ref });
  const shared = { kind: "episode", ref: "unit_000000000001" };
  const book = spyOn(
    await import("../../memory/matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([
    {
      id: "matter_aaaaaaaaaaaa",
      lifecycle: "open",
      steps: [todo("obs_00000000000a"), shared],
    },
    {
      id: "matter_bbbbbbbbbbbb",
      lifecycle: "open",
      steps: [shared, todo("obs_00000000000b")],
    },
    {
      id: "matter_cccccccccccc",
      lifecycle: "closed",
      steps: [todo("obs_00000000000a")],
    },
  ] as never);
  try {
    const { id } = await submitOwnerRequest("planner", {
      context: "Each step is done: [step 1](life:obs_00000000000a).",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { ends: "matter", id: "done", label: "Done" },
        { id: "later", label: "Not yet" },
      ],
      question: "Is it done?",
      subject: "matter_aaaaaaaaaaaa",
      title: "Mend the boiler",
    });
    expect(agentQuestionsNow().find((d) => d.id === id)?.subject).toBe(
      "obs_00000000000a"
    );
    await call(id, ["done"]).result;
    expect(readCorrections()).toMatchObject([
      { kind: "outdated", observations: ["obs_00000000000a"] },
    ]);
  } finally {
    book.mockRestore();
  }
});

test("a step card whose step no open matter holds any more, and that never ended, says it closed nothing", async () => {
  const book = spyOn(
    await import("../../memory/matters/matters"),
    "readMatterBook"
  )
    .mockResolvedValueOnce([
      {
        id: "matter_aaaaaaaaaaaa",
        lifecycle: "open",
        steps: [{ kind: "to_do", ref: "obs_00000000000a" }],
      },
    ] as never)
    .mockResolvedValue([]);
  try {
    const { id } = await submitOwnerRequest("planner", {
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { ends: "step", id: "done", label: "Done" },
        { id: "later", label: "Not yet" },
      ],
      question: "Is it done?",
      subject: "obs_00000000000a",
      title: "Mend the boiler",
    });
    const r = await call(id, ["done"]).result;
    expect(r.changed).toMatchObject({
      ended: { error: expect.stringContaining("nothing was closed") },
    });
    expect(readCorrections()).toEqual([]);
  } finally {
    book.mockRestore();
  }
});

// The closing half of case owner-step-not-a-matter: an owner step raises no card of its own, but an agent's card asked
// while a matter held the step still ends that step alone.
test("a step card whose step is his owner step now ends that step, with no matter to close", async () => {
  const step = { kind: "to_do", ref: "obs_00000000000a" };
  const holding = (id: string) =>
    ({ id, lifecycle: "open", steps: [step] }) as never;
  const book = spyOn(
    await import("../../memory/matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([holding("matter_aaaaaaaaaaaa")]);
  try {
    const { id } = await submitOwnerRequest("planner", {
      context: "A made-up reason to ask.",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { ends: "step", id: "done", label: "Done" },
        { id: "later", label: "Not yet" },
      ],
      question: "Is it done?",
      subject: step.ref,
      title: "Mend the boiler",
    });
    book.mockResolvedValue([]);
    ownerSteps = [holding(step.ref)];
    await call(id, ["done"]).result;
    expect(readCorrections()).toMatchObject([
      { kind: "outdated", observations: [step.ref] },
    ]);
  } finally {
    book.mockRestore();
  }
});

// Verdict on PR 841: a card on a matter whose newest step another open matter shares closed the other one (the
// answer found the matter again from that step alone). The ask keeps the matter it resolved, and the answer takes it.
test("an `ends` card on a matter sharing its newest step with another closes the matter it was asked on, exactly its steps; nothing once that matter ended", async () => {
  const todo = (ref: string) => ({ kind: "to_do", ref });
  const shared = todo("obs_0000000000ab");
  const b = {
    id: "matter_bbbbbbbbbbbb",
    lifecycle: "open",
    steps: [todo("obs_00000000000b"), shared],
  };
  const book = spyOn(
    await import("../../memory/matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([
    {
      id: "matter_aaaaaaaaaaaa",
      lifecycle: "open",
      steps: [todo("obs_00000000000a"), shared],
    },
    b,
  ] as never);
  const ask = () =>
    submitOwnerRequest("planner", {
      context:
        "Each step is done: [step 1](life:obs_00000000000b) [step 2](life:obs_0000000000ab).",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { ends: "matter", id: "done", label: "Done" },
        { id: "later", label: "Not yet" },
      ],
      question: "Is the fence painted?",
      subject: "matter_bbbbbbbbbbbb",
      title: "Paint the fence",
    });
  try {
    // B ends before his answer: the card closes nothing, never A's steps through the step they share.
    const before = await ask();
    Object.assign(b, { lifecycle: "closed", status: "done" });
    await call(before.id, ["done"]).result;
    expect(readCorrections()).toEqual([]);
    Object.assign(b, { lifecycle: "open", status: "moving" });
    const { id } = await ask();
    expect(agentQuestionsNow().find((d) => d.id === id)).toMatchObject({
      matter: "matter_bbbbbbbbbbbb",
      subject: shared.ref,
    });
    await call(id, ["done"]).result;
    expect(readCorrections()).toMatchObject([
      { kind: "outdated", observations: ["obs_00000000000b", shared.ref] },
    ]);
  } finally {
    book.mockRestore();
  }
});

// His word of 21 Nov 2026: a matter Life reads over closes as probably done; his Done on it still ends its steps for good.
test("an `ends` card on a matter Life reads over (closed, its steps not ended) closes its steps by his word", async () => {
  const book = spyOn(
    await import("../../memory/matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([
    {
      id: "matter_dddddddddddd",
      lifecycle: "closing",
      status: "closing",
      steps: [{ kind: "to_do", ref: "obs_00000000000d" }],
    },
  ] as never);
  try {
    const { id } = await submitOwnerRequest("planner", {
      context: "Each step is done: [step 1](life:obs_00000000000d).",
      deadline: new Date(Date.now() + 2 * DAY).toISOString(),
      onSilence: null,
      options: [
        { ends: "matter", id: "done", label: "Done" },
        { id: "later", label: "Not yet" },
      ],
      question: "Was the parcel collected?",
      subject: "matter_dddddddddddd",
      title: "Collect the parcel",
    });
    await call(id, ["done"]).result;
    expect(readCorrections()).toMatchObject([
      { kind: "outdated", observations: ["obs_00000000000d"] },
    ]);
  } finally {
    book.mockRestore();
  }
});
