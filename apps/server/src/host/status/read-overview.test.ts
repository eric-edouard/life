import { expect, spyOn, test } from "bun:test";

import * as logs from "../../core/log";
import { Overview } from "../../wire/overview";
import type { OverviewReads } from "./read-overview";
import {
  coveredMsOf,
  createOverview,
  OVERVIEW_READS,
  remoteOf,
} from "./read-overview";

// The whole answer over made-up reads: whatever a read does, the answer comes, and only its own fact goes.

const ADDRESS = () => ({ address: null, expires: null });
const HOUR = 3_600_000;
const ago = (hours: number) =>
  new Date(Date.now() - hours * HOUR).toISOString();

/** A quiet, well Life: nothing connected, everything readable. */
const well: OverviewReads = {
  accounts: () => undefined,
  backup: () => ({ isOn: true, okAt: ago(5), snapshot: "ab" }),
  bridges: () => Promise.resolve({ checking: [], down: [] }),
  changes: () =>
    Promise.resolve([
      { changedAt: ago(1), id: "matter_1", title: "Plan the lake weekend" },
    ]),
  credits: () => Promise.resolve(undefined),
  google: () => Promise.resolve({ accounts: [], short: [] }),
  holdings: () => Promise.resolve(new Map()),
  integrations: () =>
    Promise.resolve([
      {
        group: "ai",
        icon: "ai",
        id: "ai",
        name: "Claude",
        privacy: "",
        requirements: [],
        state: "working",
        value: { answer: "", ask: "" },
      },
    ]),
  jobs: () =>
    Promise.resolve({
      nights: { failedAt: null, nextAt: ago(-9), okAt: ago(7) },
      phone: null,
      watcher: "ok",
    }),
  origin: () => ({ at: undefined }),
  paired: () => [],
  people: () => Promise.resolve(12),
  spending: () => undefined,
  today: () =>
    Promise.resolve({
      bySource: new Map(),
      screen: undefined,
      speech: undefined,
      unreadable: [],
    }),
  waiting: () => Promise.resolve(1),
  work: () => Promise.resolve({ ended: [], state: "on", today: 0, working: 0 }),
};
const read = async (own: Partial<OverviewReads> = {}, isWindows = false) =>
  Overview.parse(
    await createOverview(
      ADDRESS,
      { ...well, ...own },
      { isWindows, waitMs: 40 }
    )()
  );
const healthOf = (o: Overview, id: string) =>
  [...o.sources, ...o.life].find((n) => n.id === id)?.health;

test("a well Life is All good", async () => {
  const o = await read();
  expect([o.headline, o.needsHim]).toEqual(["All good", null]);
  expect(o.life.map((n) => n.id)).toEqual([
    "memory",
    "agents",
    "phone-app",
    "ai",
    "backup",
  ]);
});

test.each(Object.keys(OVERVIEW_READS))(
  "%s failing or hanging costs its own fact, never the answer nor another's health",
  async (key) => {
    const logged = spyOn(logs, "log").mockReturnValue();
    try {
      for (const broken of [
        () => {
          throw new Error("/Users/sam/x: sam@example.com");
        },
        () => Promise.withResolvers<never>().promise,
      ]) {
        const began = performance.now();
        const o = await read({ [key]: broken });
        expect(performance.now() - began).toBeLessThan(3000);
        expect(JSON.stringify(o)).not.toMatch(/sam@|\/Users/);
        // What can't be read is never said to be broken.
        expect(
          [...o.sources, ...o.life].filter((n) => n.health === "broken")
        ).toEqual([]);
      }
    } finally {
      logged.mockRestore();
    }
  }
);

test("stores that can't be read are unknown, and the headline never says All good", async () => {
  const logged = spyOn(logs, "log").mockReturnValue();
  const fail = () => {
    throw new Error("locked");
  };
  try {
    const o = await read({
      backup: fail,
      integrations: fail,
      jobs: fail,
      work: fail,
    });
    expect(
      ["memory", "agents", "ai", "backup", "line"].map((id) => healthOf(o, id))
    ).toEqual(Array.from({ length: 5 }, () => "unknown"));
    expect(o.headline).toBe("No problem found");
  } finally {
    logged.mockRestore();
  }
});

test("two broken nodes: counted, both red, the first one named", async () => {
  const o = await read({
    backup: () => ({ error: "no space left", isOn: true, okAt: ago(30) }),
    work: () => Promise.resolve({ state: "stopped" }),
  });
  expect([
    o.headline,
    o.needsHim,
    healthOf(o, "agents"),
    healthOf(o, "backup"),
  ]).toEqual(["2 things need you", "agents", "broken", "broken"]);
});

test("on Windows every word is a PC's", async () => {
  expect(JSON.stringify(await read({}, true))).not.toMatch(/\bMac\b/);
});

test("time spoken or on a screen is counted once where spans overlap, each conversation or device its own", () => {
  const span = (of: string, from: number, to: number) => ({
    at: new Date(from).toISOString(),
    of,
    until: new Date(to).toISOString(),
  });
  expect(
    coveredMsOf([
      span("a", 0, 10),
      span("a", 5, 20),
      span("a", 30, 40),
      span("b", 0, 10),
    ])
  ).toBe(40);
});

test("outside access is on only at Life's own address with a live certificate", () => {
  const now = new Date();
  const own = { address: "https://made-up.example", expires: ago(-24) };
  expect([
    remoteOf(undefined, own, now),
    remoteOf("http://127.0.0.1:1", own, now),
    remoteOf("https://made-up.example", own, now),
    remoteOf("https://made-up.example", { ...own, expires: ago(24) }, now),
    remoteOf("https://another.example", own, now),
  ]).toEqual(["none", "none", "on", "stopped", undefined]);
});
