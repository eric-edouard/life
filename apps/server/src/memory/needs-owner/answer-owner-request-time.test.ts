import { expect, setSystemTime, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";

import { writeWhole } from "../../core/files";
import { readCorrections } from "../corrections/corrections";
import { appendOwnerInstruction } from "../matters/apply-instruction";
import { INSTRUCTIONS } from "../matters/instructions";
import { laterOf } from "../owner-requests/later-time";
import type { RequestForOwner } from "../owner-requests/requests-for-owner";
import { CORRECTIONS, ZONES } from "../store/memory-paths";
import { noteZones } from "../time/note-zones";
import { localDate } from "../time/zone-store";
import { answerRequestForOwner } from "./answer-owner-request";

test("Later's next morning uses the new owner zone before the historical day cut", () => {
  const saved = readFileSync(ZONES, "utf8");
  const now = new Date("2026-11-02T20:00:00.000Z");
  try {
    noteZones([
      { from: "2026-11-01T00:00:00.000Z", tz: "Europe/Berlin" },
      { from: "2026-11-03T17:00:00.000Z", tz: "Asia/Bangkok" },
    ]);
    expect(localDate(now.toISOString())).toBe("2026-11-02");
    expect(
      laterOf({ deadline: null, matter: null }, now, { times: ["09:00"] })
    ).toBe("2026-11-03T02:00:00.000Z");
  } finally {
    writeWhole(ZONES, saved);
  }
});

test("keeping a fix ask holds it until next month in the new owner zone", async () => {
  const saved = readFileSync(ZONES, "utf8");
  const now = new Date("2026-11-30T20:00:00.000Z");
  const ref = "fix:quota";
  const check: RequestForOwner = {
    about: [],
    asker: "life",
    at: null,
    cardVersion: "0000000000000000",
    clips: [],
    confirm: [],
    context: null,
    deadline: null,
    draft: null,
    goal: null,
    group: "fix",
    kind: "fix",
    lifeLinks: [],
    likelyPeople: [],
    links: [],
    matter: null,
    notSent: null,
    onMatters: [],
    onSilence: null,
    options: [{ id: "keep", label: "Keep", takes: null }],
    question: "Fix quota?",
    ref,
    ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
    said: null,
    since: null,
    subject: null,
    title: "Fix quota",
  };
  rmSync(CORRECTIONS, { force: true });
  setSystemTime(now);
  try {
    noteZones([
      { from: "2026-11-29T00:00:00.000Z", tz: "Asia/Bangkok" },
      { from: "2026-12-01T17:00:00.000Z", tz: "America/Los_Angeles" },
    ]);
    expect(localDate(now.toISOString())).toBe("2026-12-01");
    await answerRequestForOwner(
      check,
      { cardVersion: check.cardVersion, options: ["keep"] },
      "session"
    );
    expect(readCorrections().at(-1)).toMatchObject({
      kind: "deferred",
      ref,
      until: "2026-12-01T08:00:00.000Z",
    });
  } finally {
    setSystemTime();
    rmSync(CORRECTIONS, { force: true });
    writeWhole(ZONES, saved);
  }
});

test("his Later on a matter holds over a later one on everything (a broader line never lifts a narrower one)", () => {
  const now = new Date("2026-11-02T08:00:00.000Z");
  const later = (scope: string, time: string) =>
    appendOwnerInstruction({
      effect: "later",
      said: "made up",
      scope,
      text: `at ${time}`,
      times: [time],
    });
  setSystemTime(now);
  try {
    later("matter:m1", "20:00");
    later("all", "09:00");
    const c: Parameters<typeof laterOf>[0] = {
      deadline: null,
      matter: { id: "m1" },
    };
    expect(laterOf(c, now)).toBe(laterOf(c, now, { times: ["20:00"] }));
    expect(laterOf(c, now)).not.toBe(laterOf(c, now, { times: ["09:00"] }));
  } finally {
    setSystemTime();
    rmSync(INSTRUCTIONS, { force: true });
  }
});

// Case later-misses-gate-instructions.
test("his Later reads the instructions the gate reads: the card's agent's project and its draft's person, not its matter alone", () => {
  const now = new Date("2026-11-02T08:00:00.000Z");
  const later = (scope: string, time: string) =>
    appendOwnerInstruction({
      effect: "later",
      said: "made up",
      scope,
      text: `at ${time}`,
      times: [time],
    });
  setSystemTime(now);
  try {
    later("project:p1", "20:00");
    later("person:ana-example", "14:00");
    const on = { deadline: null, matter: null };
    expect(laterOf({ ...on, project: "p1" }, now)).toBe(
      laterOf(on, now, { times: ["20:00"] })
    );
    expect(laterOf({ ...on, draft: { to: "person:ana-example" } }, now)).toBe(
      laterOf(on, now, { times: ["14:00"] })
    );
    expect(laterOf(on, now)).toBe(laterOf(on, now, undefined));
  } finally {
    setSystemTime();
    rmSync(INSTRUCTIONS, { force: true });
  }
});
