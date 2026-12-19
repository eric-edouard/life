import { expect, setSystemTime, spyOn, test } from "bun:test";

import { clock } from "../../core/clock";
import { pushIdOf } from "../../core/push-id";
import { rpc, token } from "../../test-data/connector/mcp-test-harness";

// `read_pending_owner_requests` over made-up requests: its counts, its pages, its version and a push's one card.

const REQUEST_LINK = "life://open?kind=requestForOwner";
test("read_pending_owner_requests: every open ask; counts by group, those that block, those due by the end of his day and the total", async () => {
  const requestsForOwner =
    await import("../../memory/owner-requests/owner-request-model");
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
  ).mockResolvedValue({
    requestsForOwner: [
      check("a", "agent question", now),
      check("b", "guessed person"),
      check("c", "agent question", "2099-01-01T09:00:00.000Z"),
    ],
    key: "three requests",
  } as never);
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
      now: 2,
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
    });
    // The next page, after the last card shown; one that left the inbox is refused (read from the start).
    const next = JSON.parse((await read({ after: "b" })).content[0].text);
    expect(next.requestsForOwner).toEqual([
      {
        ...check("c", "agent question", "2099-01-01T09:00:00.000Z"),
        deepLink: `${REQUEST_LINK}&ref=c`,
      },
    ]);
    expect((await read({ after: "gone" })).isError).toBe(true);
    // Nothing changed since his version: only that; another version: the inbox.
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

test("read_pending_owner_requests with a pushId: that one card or none, the whole inbox's counts; a malformed id is refused", async () => {
  const requestsForOwner =
    await import("../../memory/owner-requests/owner-request-model");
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
      now: 1,
      requestsForOwner: [{ ...second, deepLink: `${REQUEST_LINK}&ref=b` }],
      total: 2,
      version: expect.any(String),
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
    await import("../../memory/owner-requests/owner-request-model");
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
