import { expect, setSystemTime, spyOn, test } from "bun:test";

import { z } from "zod";

import { clock } from "../../core/clock";
import { pushIdOf } from "../../core/push-id";
import { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";

// `read_pending_owner_requests` over made-up requests: its counts, its pages, its version and a push's one card.

/** The read's one text block, and what the every-kind test looks at in it. */
const Answered = z.object({
  result: z.object({ content: z.tuple([z.object({ text: z.string() })]) }),
});
const Listed = z.object({
  requestsForOwner: z.array(z.object({ ref: z.string() })),
  waiting: z.number(),
});
/** What the stubbed model gives, made up. */
const madeUp = (now: object) => now as never;

const REQUEST_LINK = "life://open?kind=requestForOwner";
test("read_pending_owner_requests: every open ask; counts by group, those waiting on him, those due by the end of his day and the total", async () => {
  const requestsForOwner =
    await import("../../memory/needs-owner/owner-request-model");
  const check = (
    ref: string,
    group: string,
    deadline: string | null = null
  ) => ({
    deadline,
    group,
    kind: group === "agent question" ? "agent question" : "person",
    likelyPeople: [],
    ref,
  });
  const now = clock().toISOString();
  const spy = spyOn(
    requestsForOwner,
    "ownerRequestsAndKeyNow"
  ).mockResolvedValue(
    madeUp({
      requestsForOwner: [
        check("a", "agent question", now),
        check("b", "guessed person"),
        check("c", "agent question", "2099-01-01T09:00:00.000Z"),
      ],
      key: "three requests",
    })
  );
  const read = async (arguments_: object) =>
    (
      await rpc(await token(), "tools/call", {
        arguments: arguments_,
        name: "read_pending_owner_requests",
      })
    ).json.result;
  try {
    const first = JSON.parse((await read({ limit: 2 })).content[0].text);
    expect(first).toEqual({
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
      version: expect.any(String),
      waiting: 2,
    });
    // The next page, after the last card shown; one that left the open requests are refused (read from the start).
    const next = JSON.parse((await read({ after: "b" })).content[0].text);
    expect(next.requestsForOwner).toEqual([
      {
        ...check("c", "agent question", "2099-01-01T09:00:00.000Z"),
        deepLink: `${REQUEST_LINK}&ref=c`,
      },
    ]);
    expect((await read({ after: "gone" })).isError).toBe(true);
    // Nothing changed since his version: only that; another version: the open requests.
    expect(
      JSON.parse((await read({ ifNot: first.version })).content[0].text)
    ).toEqual({ unchanged: true, version: first.version });
    expect(
      JSON.parse((await read({ ifNot: "older" })).content[0].text).total
    ).toBe(3);
  } finally {
    spy.mockRestore();
  }
});

// Nothing he has waiting may become unreachable (the owner, 23 Dec 2026): with no Inbox, "what's waiting on me?" is this
// read, so every kind of open request is in it, whichever the badge counts.
test("read_pending_owner_requests lists every kind of open request", async () => {
  const requestsForOwner =
    await import("../../memory/needs-owner/owner-request-model");
  const list = RequestForOwnerGroup.options.map((group) => ({
    deadline: null,
    group,
    kind: "person",
    likelyPeople: [],
    ref: group === "fix" ? "fix:broken/ai" : `ref:${group}`,
  }));
  const spy = spyOn(
    requestsForOwner,
    "ownerRequestsAndKeyNow"
  ).mockResolvedValue(madeUp({ requestsForOwner: list, key: "every kind" }));
  try {
    const reply = await rpc(await token(), "tools/call", {
      arguments: {},
      name: "read_pending_owner_requests",
    });
    const [{ text }] = Answered.parse(reply.json).result.content;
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
  const card = (ref: string, group: string) => ({
    deadline: null,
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
    requestsForOwner: list,
    key: "two cards",
  } as never);
  const read = async (arguments_: object) =>
    (
      await rpc(await token(), "tools/call", {
        arguments: arguments_,
        name: "read_pending_owner_requests",
      })
    ).json.result;
  try {
    const one = JSON.parse(
      (await read({ limit: 1, pushId: second.pushId })).content[0].text
    );
    expect(one).toEqual({
      counts: { "agent question": 1, "guessed person": 1 },
      deadlinesToday: 0,
      requestsForOwner: [{ ...second, deepLink: `${REQUEST_LINK}&ref=b` }],
      total: 2,
      version: expect.any(String),
      waiting: 1,
    });
    const none = JSON.parse(
      (await read({ pushId: "f".repeat(16) })).content[0].text
    );
    expect(none.requestsForOwner).toEqual([]);
    expect(none.counts).toEqual(one.counts);
    expect(none.total).toBe(2);
    expect((await read({ pushId: "nope" })).isError).toBe(true);
  } finally {
    spy.mockRestore();
  }
});

// life#779: while a run holds the memory lock a card can change under the same files' stamp, so the version is the
// list's own: a version read before the change never answers "unchanged" after it.
test("read_pending_owner_requests's version is its list's: a card changed under the same key gets a new version", async () => {
  const requestsForOwner =
    await import("../../memory/needs-owner/owner-request-model");
  const card = (text: string) => ({
    deadline: null,
    group: "name",
    ref: "a",
    text,
  });
  const spy = spyOn(
    requestsForOwner,
    "ownerRequestsAndKeyNow"
  ).mockResolvedValue({
    requestsForOwner: [card("before")],
    key: "one stamp",
  } as never);
  const read = async (arguments_: object) =>
    JSON.parse(
      (
        await rpc(await token(), "tools/call", {
          arguments: arguments_,
          name: "read_pending_owner_requests",
        })
      ).json.result.content[0].text
    );
  try {
    const { version } = await read({});
    spy.mockResolvedValue({
      requestsForOwner: [card("after")],
      key: "one stamp",
    } as never);
    const after = await read({ ifNot: version });
    expect(after.unchanged).toBeUndefined();
    expect(after.version).not.toBe(version);
    expect(await read({ ifNot: after.version })).toEqual({
      unchanged: true,
      version: after.version,
    });
    // The same cards past his midnight: what is due today changed, so the version does too.
    const zones = await import("../../memory/time/zone-store");
    const zone = spyOn(zones, "zoneNow").mockReturnValue("UTC");
    try {
      spy.mockResolvedValue({
        requestsForOwner: [
          { ...card("after"), deadline: "2026-06-02T12:00:00.000Z" },
        ],
        key: "one stamp",
      } as never);
      setSystemTime(new Date("2026-06-01T23:59:00.000Z"));
      const before = await read({});
      setSystemTime(new Date("2026-06-02T00:00:00.000Z"));
      const past = await read({ ifNot: before.version });
      expect([before.deadlinesToday, past.deadlinesToday]).toEqual([0, 1]);
    } finally {
      setSystemTime();
      zone.mockRestore();
    }
  } finally {
    spy.mockRestore();
  }
});
