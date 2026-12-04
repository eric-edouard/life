import { afterEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { appendAttentionMatter } from "../memory/attention-store";
import { ATTENTION_MATTERS } from "../memory/memory-files";
import { readMatterTalk } from "./matter-talk-read";

afterEach(() => {
  rmSync(ATTENTION_MATTERS, { force: true });
});

test("readMatterTalk includes wait, nextCheck, deadline, sources, unknowns and ownerHoldsSince when stored", () => {
  const id = "matter_00000000aa01";
  appendAttentionMatter({
    areas: [],
    at: "2026-12-03T10:00:00Z",
    deadline: "2026-12-06T18:00:00Z",
    delivery: "offer",
    evidence: "strong",
    feedback: null,
    goal: "Watch serviced and picked up",
    id,
    impact: "medium",
    materialChange: "none",
    matterKey: id,
    nextCheck: "2026-12-05T09:00:00Z",
    notifiedAt: null,
    notifiedDeadline: null,
    notifiedVersions: null,
    ownerHoldsSince: "2026-12-03T12:00:00Z",
    people: [],
    policyHash: "0123456789abcdef",
    projects: [],
    rev: 1,
    schemaVersion: 1,
    snoozedUntil: null,
    sources: [
      {
        at: "2026-12-03T09:30:00Z",
        channel: "whatsapp",
        quote: "Service takes 5 days.",
        sourceRef: "msg:wa|1",
      },
    ],
    state: "open",
    steps: [],
    title: "Watch repair",
    unknowns: ["Whether the original crystal is still sealed"],
    wait: {
      ends: false,
      events: [{ from_me: false, person: "person:test-sam" }],
      expects: "Quote and pickup day from the shop",
      since: "2026-12-03T10:00:00Z",
    },
  });

  const talk = readMatterTalk(id);
  expect(talk.ownerHoldsSince).toBe("2026-12-03T12:00:00Z");
  expect(talk.deadline).toBe("2026-12-06T18:00:00Z");
  expect(talk.nextCheck).toBe("2026-12-05T09:00:00Z");
  expect(talk.wait).toEqual({
    ends: false,
    expects: "Quote and pickup day from the shop",
    since: "2026-12-03T10:00:00Z",
  });
  expect(talk.sources).toEqual([
    {
      at: "2026-12-03T09:30:00Z",
      channel: "whatsapp",
      quote: "Service takes 5 days.",
      sourceRef: "msg:wa|1",
    },
  ]);
  expect(talk.unknowns).toEqual([
    "Whether the original crystal is still sealed",
  ]);
});

test("readMatterTalk omits optional attention fields for unknown matters", () => {
  const talk = readMatterTalk("matter_00000000ffff");
  expect(talk.ownerHoldsSince).toBeUndefined();
  expect(talk.wait).toBeUndefined();
  expect(talk.nextCheck).toBeUndefined();
  expect(talk.sources).toBeUndefined();
  expect(talk.unknowns).toBeUndefined();
});
