import { describe, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { rmSync } from "node:fs";
import { rm, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";

import { clock, DAY } from "../../core/clock";
import { writeJson } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import { LIFE_STATE_DIR, OWNER_DATA_DIR } from "../../core/paths";
import { setSettings } from "../../core/settings";
import { Correction } from "../../records/correction";
import * as voices from "../../voice-server/voice-server-speakers";
import * as matterIndexReads from "../matters/matter-index-reads";
import { editDraftByHand } from "../needs-owner/hand-edit";
import {
  optionClosuresFor,
  optionClosuresLookupOf,
  versionClosuresOf,
} from "../needs-owner/owner-request-context";
import { ownerRequestsAndKeyNow } from "../needs-owner/owner-request-model";
import {
  CHECKS_READ,
  POLL_SLICE_INPUTS,
  readBaseScoped,
  readContactsScoped,
} from "../needs-owner/owner-request-poll-slices";
import { submitOwnerRequest } from "../needs-owner/submit-owner-request";
import { projectSituationPath } from "../pages/situation-parts";
import * as who from "../people/read-people";
import * as eventLoop from "../store/event-loop";
import { CORRECTIONS } from "../store/memory-paths";
import { OWNER_REQUESTS } from "./submitted-request-events";

const held: Parameters<typeof ownerRequestsAndKeyNow>[0] = null;
test("h2-requests-locked-reuse: locked poll reuses within 5s, refreshes past 5s with new #lock- key, and settles unlocked on release", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const peopleSpy = spyOn(who, "readPeople");
  let locked = true;
  let now = 10_000;
  const clockOpts = { isLocked: () => locked, nowMs: () => now };
  try {
    const first = await ownerRequestsAndKeyNow(held, undefined, clockOpts);
    expect(first.key).toContain("#lock-");
    peopleSpy.mockClear();

    // Within 5 s while still locked: reuse cached list and key without re-reading.
    now = 12_000;
    const reused = await ownerRequestsAndKeyNow(held, undefined, clockOpts);
    expect(reused.key).toBe(first.key);
    expect(peopleSpy).not.toHaveBeenCalled();

    // At >= 5 s while still locked: refresh and mint a new #lock- key.
    now = 16_000;
    const refreshed = await ownerRequestsAndKeyNow(held, undefined, clockOpts);
    expect(refreshed.key).toContain("#lock-");
    expect(refreshed.key).not.toBe(first.key);
    expect(peopleSpy).toHaveBeenCalledTimes(1);

    // Lock released: refresh once and return the deterministic unlocked key, then reuse it.
    locked = false;
    peopleSpy.mockClear();
    const unlocked = await ownerRequestsAndKeyNow(held, undefined, clockOpts);
    expect(unlocked.key).not.toContain("#lock-");
    expect(peopleSpy).toHaveBeenCalledTimes(1);

    peopleSpy.mockClear();
    const steady = await ownerRequestsAndKeyNow(held, undefined, clockOpts);
    expect(steady.key).toBe(unlocked.key);
    expect(peopleSpy).not.toHaveBeenCalled();
  } finally {
    queue.mockRestore();
    peopleSpy.mockRestore();
  }
});

test("scoped poll slices: a card-only change refreshes the open requests without re-running base readPeople", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const peopleSpy = spyOn(who, "readPeople");
  try {
    rmSync(OWNER_REQUESTS, { force: true });
    await ownerRequestsAndKeyNow(held);
    peopleSpy.mockClear();
    await submitOwnerRequest("planner", {
      context: "Card-only change.",
      deadline: new Date(clock().getTime() + DAY).toISOString(),
      links: [],
      onSilence: "ok",
      options: [
        { id: "ok", label: "OK" },
        { id: "no", label: "No" },
      ],
      question: "Proceed?",
      title: "Scoped card",
    });
    const res = await ownerRequestsAndKeyNow(held);
    expect(res.requestsForOwner.some((c) => c.title === "Scoped card")).toBe(
      true
    );
    expect(peopleSpy).not.toHaveBeenCalled();
  } finally {
    rmSync(OWNER_REQUESTS, { force: true });
    queue.mockRestore();
    peopleSpy.mockRestore();
  }
});

// A project head's answer (`read_matters` of a project) is kept under this key: its situation is a file of its own, so
// one written, or rebuilt, gives a new key and an `ifNot` read never answers `unchanged` with the old one.
test("the owner request key moves when a project's situation is written", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const path = projectSituationPath("test-key-project");
  try {
    const { key } = await ownerRequestsAndKeyNow(held);
    writeJson(path, { lines: [] });
    const written = (await ownerRequestsAndKeyNow(held)).key;
    expect(written).not.toBe(key);
    writeJson(path, { lines: [{ cites: ["obs_a"], text: "Moved on." }] });
    expect((await ownerRequestsAndKeyNow(held)).key).not.toBe(written);
  } finally {
    rmSync(path, { force: true });
    queue.mockRestore();
  }
});

test("owner-requests-key-hand-edit: his edit of a second bubble, on the same card, moves the open requests key", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  rmSync(OWNER_REQUESTS, { force: true });
  try {
    const draft = {
      bubbles: ["Hi Noa", "See you at seven"],
      channel: "whatsapp",
      styleDigest: "none",
      to: "Noa",
    };
    const { id } = await submitOwnerRequest(
      "agent_service",
      {
        agent: "agt_0a0a",
        context: "A made-up reason to ask.",
        deadline: new Date(clock().getTime() + 2 * DAY).toISOString(),
        draft,
        options: [
          { id: "send", label: "Send it", outgoing: true },
          { id: "skip", label: "Skip" },
        ],
        question: "Send this to Noa?",
        title: "Reply to Noa",
      },
      clock(),
      () => Promise.resolve({ ...draft, chat: "155@s.whatsapp.net" })
    );
    const { key } = await ownerRequestsAndKeyNow(held);
    await editDraftByHand(id, {
      bubbles: [{ i: 1, text: "See you at eight" }],
    });
    expect((await ownerRequestsAndKeyNow(held)).key).not.toBe(key);
  } finally {
    rmSync(OWNER_REQUESTS, { force: true });
    queue.mockRestore();
  }
});

// Regression case preferences-reread-requests: the open requests was kept under a key that never saw `settings.json`, so a
// preference he changed (`minInterruptImpact`) showed only once another file moved.
test("preferences-reread-requests: the owner request key moves when he changes a preference", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  try {
    const { key } = await ownerRequestsAndKeyNow(held);
    setSettings({ preferences: { calendarReminderMinutes: 7 } });
    expect((await ownerRequestsAndKeyNow(held)).key).not.toBe(key);
  } finally {
    setSettings({ preferences: null });
    queue.mockRestore();
  }
});

test("poll key completeness: every data/state path read by ownerRequestsAndKeyNow is covered by declared slice inputs or explicit exemptions", async () => {
  const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
  const readPaths = new Set<string>();
  const origReadFile = fs.readFileSync;
  const origReaddir = fs.readdirSync;
  const record = (p: unknown) => {
    if (typeof p === "string") {
      readPaths.add(p);
    }
  };
  const readSpy = spyOn(fs, "readFileSync").mockImplementation(((
    p: Parameters<typeof fs.readFileSync>[0],
    ...rest: unknown[]
  ) => {
    record(p);
    return (origReadFile as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readFileSync);
  const dirSpy = spyOn(fs, "readdirSync").mockImplementation(((
    p: Parameters<typeof fs.readdirSync>[0],
    ...rest: unknown[]
  ) => {
    record(p);
    return (origReaddir as (...a: unknown[]) => unknown)(p, ...rest);
  }) as typeof fs.readdirSync);
  try {
    // Force a cold read by toggling a harmless preference so base + requests both execute.
    setSettings({ preferences: { calendarReminderMinutes: 9 } });
    await ownerRequestsAndKeyNow(held);
  } finally {
    setSettings({ preferences: null });
    readSpy.mockRestore();
    dirSpy.mockRestore();
    queue.mockRestore();
  }

  const coveredPrefixes = [
    ...CHECKS_READ,
    ...POLL_SLICE_INPUTS.voices,
    join(OWNER_DATA_DIR, "truth"),
    join(OWNER_DATA_DIR, "memory", "contact-people.json"),
    join(OWNER_DATA_DIR, "memory", "corrections.jsonl"),
    join(OWNER_DATA_DIR, "memory", "episodes"),
    join(OWNER_DATA_DIR, "memory", "extracted.jsonl"),
    join(OWNER_DATA_DIR, "memory", "fact-check-answers.jsonl"),
    join(OWNER_DATA_DIR, "memory", "fact-checks.jsonl"),
    join(OWNER_DATA_DIR, "memory", "ledger.jsonl"),
    join(OWNER_DATA_DIR, "memory", "matter-log.jsonl"),
    join(OWNER_DATA_DIR, "memory", "observations"),
    join(OWNER_DATA_DIR, "memory", "people-inferred.jsonl"),
    join(OWNER_DATA_DIR, "memory", "supersessions.jsonl"),
    join(OWNER_DATA_DIR, "memory", "unresolved.jsonl"),
    join(LIFE_STATE_DIR, "memory", "index.sqlite"),
    join(LIFE_STATE_DIR, "memory", "matter-index.sqlite"),
    join(LIFE_STATE_DIR, "person-pictures"),
    join(LIFE_STATE_DIR, "push-id.key"),
    join(LIFE_STATE_DIR, "secrets"),
    // Read by `fixesNow` on every poll and serialized directly into `ownerRequestsKeyOf`:
    join(LIFE_STATE_DIR, "imessage-automation.json"),
    join(LIFE_STATE_DIR, "phone-push-failing.json"),
    join(
      LIFE_STATE_DIR,
      "home",
      "Library",
      "Application Support",
      "Life",
      "bridges"
    ),
    ...POLL_SLICE_INPUTS.exempt.map((rel) => join(OWNER_DATA_DIR, rel)),
  ];
  const isCovered = (p: string) =>
    coveredPrefixes.some(
      (prefix) => p === prefix || p.startsWith(`${prefix}/`)
    );
  const uncovered = [...readPaths].filter(
    (p) =>
      (p.startsWith(`${OWNER_DATA_DIR}/`) ||
        p.startsWith(`${LIFE_STATE_DIR}/`)) &&
      !isCovered(p)
  );
  expect(
    uncovered.map((p) =>
      p.startsWith(OWNER_DATA_DIR)
        ? `data/${relative(OWNER_DATA_DIR, p)}`
        : `state/${relative(LIFE_STATE_DIR, p)}`
    )
  ).toEqual([]);
});

describe("matter read isolation", () => {
  test("a cold matter read bypasses a stalled naming queue and the full read still refreshes", async () => {
    const wait = Promise.withResolvers<[]>();
    const queue = spyOn(voices, "readNamingQueue").mockReturnValue(
      wait.promise
    );
    const dismissedSpy = spyOn(matterIndexReads, "readDismissedMatterIds");
    try {
      setSettings({ preferences: { calendarReminderMinutes: 11 } });
      const full = ownerRequestsAndKeyNow(held);
      const rows = await ownerRequestsAndKeyNow(held, undefined, {
        forMatters: true,
      });
      expect(queue).toHaveBeenCalledTimes(1);
      expect(rows.requestsForOwner.some((c) => c.group === "voice")).toBe(
        false
      );
      setSettings({ preferences: { calendarReminderMinutes: 12 } });
      wait.resolve([]);
      const answer = await full;
      expect((await ownerRequestsAndKeyNow(held)).key).toBe(answer.key);
      dismissedSpy.mockClear();
      const reduced = await ownerRequestsAndKeyNow(held, undefined, {
        forMatters: true,
      });
      expect(reduced.key).not.toBe(rows.key);
      const counts = (
        view: typeof rows
      ): Pick<
        (typeof rows.requestsForOwner)[number],
        "group" | "matter" | "ridesOn" | "deadline" | "cardVersion"
      >[] =>
        view.requestsForOwner.map(
          ({ group, matter, ridesOn, deadline, cardVersion }) => ({
            group,
            matter,
            ridesOn,
            deadline,
            cardVersion,
          })
        );
      expect(counts(reduced)).toStrictEqual(counts(answer));
      await ownerRequestsAndKeyNow(held);
      expect(dismissedSpy).not.toHaveBeenCalled();
    } finally {
      wait.resolve([]);
      setSettings({ preferences: null });
      dismissedSpy.mockRestore();
      queue.mockRestore();
    }
  });
});
describe("lock transitions", () => {
  const pollTime = 20_000;
  test.each([true, false])(
    "both views refresh together even with unchanged stamps, matters first %p",
    async (forMatters) => {
      const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
      const people = spyOn(who, "readPeople");
      const read = (
        isMatterView: boolean,
        isWriting: boolean
      ): ReturnType<typeof ownerRequestsAndKeyNow> =>
        ownerRequestsAndKeyNow(held, undefined, {
          forMatters: isMatterView,
          isLocked: () => isWriting,
          nowMs: () => pollTime,
        });
      try {
        const before = await read(forMatters, false);
        const locked = await read(!forMatters, true);
        people.mockClear();
        const after = await read(forMatters, false);
        expect(after.key).toBe(before.key);
        expect(after.generation).toBeGreaterThan(locked.generation);
        expect(after.requestsForOwner).not.toBe(before.requestsForOwner);
        expect(people).toHaveBeenCalledTimes(1);
      } finally {
        people.mockRestore();
        queue.mockRestore();
      }
    }
  );
});
describe("open requests recovery", () => {
  test("a slow pre-lock build cannot replace the refreshed read and a failed build retries", async () => {
    const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
    const real = who.readPeople;
    const wait = Promise.withResolvers<void>();
    const people = spyOn(who, "readPeople").mockImplementationOnce(async () => {
      await wait.promise;
      return await real();
    });
    const dismissed = spyOn(matterIndexReads, "readDismissedMatterIds");
    const file = join(OWNER_DATA_DIR, "memory", "closeness.jsonl");
    const read = (
      isWriting: boolean
    ): ReturnType<typeof ownerRequestsAndKeyNow> =>
      ownerRequestsAndKeyNow(held, undefined, {
        forMatters: true,
        isLocked: () => isWriting,
      });
    try {
      await writeFile(file, "");
      const old = read(false);
      expect(people).toHaveBeenCalledTimes(1);
      await read(true);
      const fresh = await read(false);
      wait.resolve();
      await old;
      expect((await read(false)).requestsForOwner).toBe(fresh.requestsForOwner);
      dismissed.mockImplementationOnce(() => {
        throw new Error("failed read");
      });
      await expect(read(true)).rejects.toThrow("failed read");
      expect((await read(true)).requestsForOwner).toStrictEqual(
        fresh.requestsForOwner
      );
      dismissed.mockImplementationOnce(() => {
        throw new Error("failed full read");
      });
      await expect(ownerRequestsAndKeyNow(held)).rejects.toThrow(
        "failed full read"
      );
      expect(
        (await ownerRequestsAndKeyNow(held)).requestsForOwner
      ).toStrictEqual(fresh.requestsForOwner);
    } finally {
      wait.resolve();
      await rm(file, { force: true });
      dismissed.mockRestore();
      people.mockRestore();
      queue.mockRestore();
    }
  });
});
describe("open requests coalescing", () => {
  const laterPollTime = 50_000;
  test("concurrent locked polls coalesce into one base build, one requests build, and one #lock- key", async () => {
    const queue = spyOn(voices, "readNamingQueue").mockResolvedValue([]);
    const peopleSpy = spyOn(who, "readPeople");
    const dismissedSpy = spyOn(matterIndexReads, "readDismissedMatterIds");
    try {
      setSettings({ preferences: { calendarReminderMinutes: 12 } });
      const opts = { isLocked: () => true, nowMs: () => laterPollTime };
      const [a, b] = await Promise.all([
        ownerRequestsAndKeyNow(held, undefined, opts),
        ownerRequestsAndKeyNow(held, undefined, opts),
      ]);
      expect(a.key).toContain("#lock-");
      expect(a.key).toBe(b.key);
      expect(peopleSpy).toHaveBeenCalledTimes(1);
      expect(dismissedSpy).toHaveBeenCalledTimes(1);
    } finally {
      setSettings({ preferences: null });
      dismissedSpy.mockRestore();
      peopleSpy.mockRestore();
      queue.mockRestore();
    }
  });
});
const matters = [
  {
    id: "matter_000000000001",
    lifecycle: "open" as const,
    status: "moving" as const,
    steps: [{ ref: "obs_000000000001" }, { ref: "obs_000000000002" }],
  },
  {
    id: "matter_000000000002",
    lifecycle: "closed" as const,
    status: "done" as const,
    steps: [{ ref: "obs_000000000003" }],
  },
];
const ownerSteps = [
  { steps: [{ ref: "obs_000000000010" }] },
  { steps: [{ ref: "obs_000000000011" }, { ref: "obs_000000000012" }] },
];
describe("closing targets", () => {
  test("optionClosuresLookupOf matches optionClosuresFor across matter, ownerStep, agent question (step and matter), ending, and non-closing cards", () => {
    const lookup = optionClosuresLookupOf(matters, ownerSteps);
    const cases = [
      {
        group: "your move" as const,
        matter: "matter_000000000001",
        options: [
          { ends: "step" as const, id: "done" },
          { ends: "step" as const, icon: "drop", id: "drop" },
        ],
        subject: "obs_000000000001",
      },
      {
        group: "your move" as const,
        options: [{ ends: "step" as const, id: "done" }],
        subject: "obs_000000000011",
      },
      {
        group: "your move" as const,
        matter: "matter_000000000002",
        options: [{ ends: "step" as const, id: "done" }],
        subject: "obs_000000000003",
      },
      {
        group: "agent question" as const,
        options: [{ ends: "matter" as const, id: "done" }],
        subject: "obs_000000000002",
      },
      {
        group: "agent question" as const,
        options: [{ ends: "step" as const, id: "done" }],
        subject: "obs_000000000002",
      },
      {
        group: "agent question" as const,
        options: [{ id: "ok" }],
        subject: "obs_000000000002",
      },
      {
        group: "name" as const,
        options: [],
      },
    ];
    expect(cases.map((d) => versionClosuresOf(lookup(d)))).toStrictEqual([
      [
        {
          action: "done",
          matterId: "matter_000000000001",
          matterOutcome: "keeps_matter_open",
          optionId: "done",
          stepRefs: ["obs_000000000001"],
          todoItemRefs: [],
        },
        {
          action: "drop",
          matterId: "matter_000000000001",
          matterOutcome: "keeps_matter_open",
          optionId: "drop",
          stepRefs: ["obs_000000000001"],
          todoItemRefs: [],
        },
      ],
      [
        {
          action: "done",
          matterId: null,
          matterOutcome: "no_matter",
          optionId: "done",
          stepRefs: ["obs_000000000011"],
          todoItemRefs: [],
        },
      ],
      [
        {
          action: "done",
          matterId: null,
          matterOutcome: "no_matter",
          optionId: "done",
          stepRefs: [],
          todoItemRefs: [],
        },
      ],
      [
        {
          action: "done",
          matterId: "matter_000000000001",
          matterOutcome: "closes_matter",
          optionId: "done",
          stepRefs: ["obs_000000000001", "obs_000000000002"],
          todoItemRefs: [],
        },
      ],
      [
        {
          action: "done",
          matterId: "matter_000000000001",
          matterOutcome: "keeps_matter_open",
          optionId: "done",
          stepRefs: ["obs_000000000002"],
          todoItemRefs: [],
        },
      ],
      undefined,
      undefined,
    ]);
    for (const d of cases) {
      expect(lookup(d)).toStrictEqual(
        optionClosuresFor(d, matters, ownerSteps)
      );
    }
  });
});

// Regression case settled-card-stays-open (23 Dec 2026): the pairs of people read before his No were kept under the stamp after it, so every later read asked again.
test("settled-card-stays-open: pairs read from the people before his answer never serve the read after it", async () => {
  const before = await who.readPeople();
  try {
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: clock().toISOString(),
        kind: "not-at-organization",
        organization: "person:made-up-bakery",
        person: "person:made-up-kit",
        schemaVersion: 1,
      },
    ]);
    const old = readContactsScoped(before, []);
    const fresh = await who.readPeople();
    expect(fresh.corrections).toHaveLength(before.corrections.length + 1);
    expect(readContactsScoped(fresh, [])).not.toBe(old);
  } finally {
    rmSync(CORRECTIONS, { force: true });
  }
});

test("live-words-wait-for-the-thread: a whole build stands aside between its steps, and one kept never does", async () => {
  const pauses = spyOn(eventLoop, "letWaitingRequestsRun");
  try {
    // Forced: the slowest steps (people, records, matters, sentences, cards) each have a pause before the next.
    await readBaseScoped("2026-12-23", true);
    expect(pauses.mock.calls.length).toBeGreaterThanOrEqual(6);
    pauses.mockClear();
    await readBaseScoped("2026-12-23");
    expect(pauses).not.toHaveBeenCalled();
  } finally {
    pauses.mockRestore();
  }
});
