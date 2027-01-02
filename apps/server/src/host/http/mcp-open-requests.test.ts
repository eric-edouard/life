import { expect, setSystemTime, spyOn, test } from "bun:test";

import { z } from "zod";

import { clock } from "../../core/clock";
import { pushIdOf } from "../../core/push-id";
import { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import type { OpenRequestForOwner } from "../../memory/needs-owner/owner-request-model";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";

// `read_pending_owner_requests` over made-up requests: its counts, its pages, its version and a push's one card.

/** The read's one text block, and what the every-kind test looks at in it. */
const Answered = z.object({
  result: z.object({
    content: z.tuple([z.object({ text: z.string() })]),
    isError: z.boolean().optional(),
  }),
});
const Listed = z.object({
  requestsForOwner: z.array(z.object({ ref: z.string() })),
  waiting: z.number(),
});
const PendingPage = z
  .object({
    counts: z.record(z.string(), z.number()).optional(),
    deadlinesToday: z.number().optional(),
    requestsForOwner: z.array(z.record(z.string(), z.unknown())).optional(),
    total: z.number().optional(),
    unchanged: z.boolean().optional(),
    version: z.string(),
    waiting: z.number().optional(),
  })
  .loose();

const openCard = (
  over: Partial<OpenRequestForOwner> &
    Pick<OpenRequestForOwner, "group" | "ref">
): OpenRequestForOwner => ({
  about: [],
  asker: "life",
  at: null,
  cardVersion: "v1",
  clips: [],
  confirm: [],
  context: null,
  deadline: null,
  draft: null,
  goal: null,
  isWaitingOnOwner: over.group === "agent question" || over.group === "fix",
  kind: over.group === "agent question" ? "agent question" : "person",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [],
  pushId: pushIdOf(over.ref, "0".repeat(64)),
  question: `Question for ${over.ref}`,
  ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
  said: null,
  since: null,
  subject: null,
  title: `Title for ${over.ref}`,
  ...over,
});

const callPending = async (arguments_: object) => {
  const raw: unknown = (
    await rpc(await token(), "tools/call", {
      arguments: arguments_,
      name: "read_pending_owner_requests",
    })
  ).json;
  return Answered.parse(raw).result;
};

const readPendingPage = async (arguments_: object) => {
  const result = await callPending(arguments_);
  return PendingPage.parse(JSON.parse(result.content[0].text));
};

const REQUEST_LINK = "life://open?kind=requestForOwner";
test("read_pending_owner_requests: every open ask; counts by group, those waiting on him, those due by the end of his day and the total", async () => {
  const requestsForOwner =
    await import("../../memory/needs-owner/owner-request-model");
  const check = (
    ref: string,
    group: OpenRequestForOwner["group"],
    deadline: string | null = null
  ) =>
    openCard({
      deadline,
      group,
      ref,
    });
  const now = clock().toISOString();
  const spy = spyOn(
    requestsForOwner,
    "ownerRequestsAndKeyNow"
  ).mockResolvedValue({
    generation: 0,
    key: "three requests",
    requestsForOwner: [
      check("a", "agent question", now),
      check("b", "guessed person"),
      check("c", "agent question", "2099-01-01T09:00:00.000Z"),
    ],
  });
  try {
    const first = await readPendingPage({ limit: 2 });
    const { version: firstVersion, ...firstRest } = first;
    expect(firstVersion).toBeString();
    expect(firstRest).toEqual({
      counts: { "agent question": 2, "guessed person": 1 },
      deadlinesToday: 1,
      requestsForOwner: [
        {
          ...check("a", "agent question", now),
          deepLink: `${REQUEST_LINK}&ref=a`,
        },
        {
          ...check("b", "guessed person"),
          deepLink: `${REQUEST_LINK}&ref=b`,
        },
      ],
      total: 3,
      waiting: 2,
    });
    // The next page, after the last card shown; one that left the open requests are refused (read from the start).
    const next = await readPendingPage({ after: "b" });
    expect(next.requestsForOwner).toEqual([
      {
        ...check("c", "agent question", "2099-01-01T09:00:00.000Z"),
        deepLink: `${REQUEST_LINK}&ref=c`,
      },
    ]);
    expect((await callPending({ after: "gone" })).isError).toBe(true);
    // Nothing changed since his version: only that; another version: the open requests.
    expect(await readPendingPage({ ifNot: first.version })).toEqual({
      unchanged: true,
      version: first.version,
    });
    expect((await readPendingPage({ ifNot: "older" })).total).toBe(3);
  } finally {
    spy.mockRestore();
  }
});

// Nothing he has waiting may become unreachable (the owner, 23 Dec 2026): with no Inbox, "what's waiting on me?" is this
// read, so every kind of open request is in it, whichever the badge counts.
test("read_pending_owner_requests lists every kind of open request", async () => {
  const requestsForOwner =
    await import("../../memory/needs-owner/owner-request-model");
  const list = RequestForOwnerGroup.options.map((group) =>
    openCard({
      group,
      ref: group === "fix" ? "fix:broken/ai" : `ref:${group}`,
    })
  );
  const spy = spyOn(
    requestsForOwner,
    "ownerRequestsAndKeyNow"
  ).mockResolvedValue({
    generation: 0,
    key: "every kind",
    requestsForOwner: list,
  });
  try {
    const result = await callPending({});
    const [{ text }] = result.content;
    const read = Listed.parse(JSON.parse(text));
    expect(new Set(read.requestsForOwner.map((c) => c.ref))).toEqual(
      new Set(list.map((c) => c.ref))
    );
    expect(read.requestsForOwner).toHaveLength(list.length);
    expect(read.waiting).toBe(2);
  } finally {
    spy.mockRestore();
  }
});

test("read_pending_owner_requests with a pushId: that one card or none, every open request's counts; a malformed id is refused", async () => {
  const requestsForOwner =
    await import("../../memory/needs-owner/owner-request-model");
  const card = (ref: string, group: OpenRequestForOwner["group"]) =>
    openCard({
      group,
      pushId: pushIdOf(ref, "0".repeat(64)),
      ref,
    });
  const second = card("b", "guessed person");
  const list = [card("a", "agent question"), second];
  const spy = spyOn(
    requestsForOwner,
    "ownerRequestsAndKeyNow"
  ).mockResolvedValue({
    generation: 0,
    key: "two cards",
    requestsForOwner: list,
  });
  try {
    const one = await readPendingPage({ limit: 1, pushId: second.pushId });
    const { version: oneVersion, ...oneRest } = one;
    expect(oneVersion).toBeString();
    expect(oneRest).toEqual({
      counts: { "agent question": 1, "guessed person": 1 },
      deadlinesToday: 0,
      requestsForOwner: [{ ...second, deepLink: `${REQUEST_LINK}&ref=b` }],
      total: 2,
      waiting: 1,
    });
    const none = await readPendingPage({ pushId: "f".repeat(16) });
    expect(none.requestsForOwner).toEqual([]);
    expect(none.counts).toEqual(one.counts);
    expect(none.total).toBe(2);
    expect((await callPending({ pushId: "nope" })).isError).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

// life#779: while a run holds the memory lock a card can change under the same files' stamp, so the version is the
// list's own: a version read before the change never answers "unchanged" after it.
test("read_pending_owner_requests's version is its list's: a card changed under the same key gets a new version", async () => {
  const requestsForOwner =
    await import("../../memory/needs-owner/owner-request-model");
  const card = (title: string) =>
    openCard({
      group: "name",
      ref: "a",
      title,
    });
  const spy = spyOn(
    requestsForOwner,
    "ownerRequestsAndKeyNow"
  ).mockResolvedValue({
    generation: 0,
    key: "one stamp",
    requestsForOwner: [card("before")],
  });
  try {
    const { version } = await readPendingPage({});
    spy.mockResolvedValue({
      generation: 0,
      key: "one stamp",
      requestsForOwner: [card("after")],
    });
    const after = await readPendingPage({ ifNot: version });
    expect(after.unchanged).toBeUndefined();
    expect(after.version).not.toBe(version);
    expect(await readPendingPage({ ifNot: after.version })).toEqual({
      unchanged: true,
      version: after.version,
    });
    // The same cards past his midnight: what is due today changed, so the version does too.
    const zones = await import("../../memory/time/zone-store");
    const zone = spyOn(zones, "zoneNow").mockReturnValue("UTC");
    try {
      spy.mockResolvedValue({
        generation: 0,
        key: "one stamp",
        requestsForOwner: [
          { ...card("after"), deadline: "2026-06-02T12:00:00.000Z" },
        ],
      });
      setSystemTime(new Date("2026-06-01T23:59:00.000Z"));
      const before = await readPendingPage({});
      setSystemTime(new Date("2026-06-02T00:00:00.000Z"));
      const past = await readPendingPage({ ifNot: before.version });
      expect([before.deadlinesToday, past.deadlinesToday]).toEqual([0, 1]);
    } finally {
      setSystemTime();
      zone.mockRestore();
    }
  } finally {
    spy.mockRestore();
  }
});
