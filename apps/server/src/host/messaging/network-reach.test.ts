import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { SOURCES } from "../../memory/units/sources";
import type { IntegrationFacts } from "../integrations/integration-health";
import type { NetworkReach } from "./network-reach";
import {
  NETWORK_REACH_TABLE,
  networkReachesOf,
  networkReachOf,
  readStoredNetworkReach,
  recordNetworkReaches,
} from "./network-reach";

// Network reach (D18): a pure mapping of the integration's own state, with the one working rule `bun life bridge` uses.

const NOW = Date.parse("2026-12-09T10:00:00.000Z");
const source = (
  over: Partial<Extract<IntegrationFacts, { kind: "source" }>> = {}
): IntegrationFacts => ({
  kind: "source",
  now: NOW,
  on: true,
  read: { at: "2026-12-09T09:59:00.000Z", ok: true },
  requirements: [],
  silentAfter: 86_400_000,
  ...over,
});

test("working and connecting are ok, waiting on him is signed out with its why, broken and off are down", () => {
  expect(networkReachOf(source())).toEqual({ state: "ok" });
  expect(networkReachOf(source({ read: { at: null, ok: true } }))).toEqual({
    state: "ok",
  });
  expect(
    networkReachOf(
      source({
        requirements: [{ done: false, kind: "sign_in", with: "network" }],
      })
    )
  ).toEqual({ state: "signed_out", why: "Sign in in Life on your Mac." });
  expect(
    networkReachOf(source({ read: { error: "store locked", ok: false } }))
  ).toEqual({ state: "down", why: "store locked" });
  expect(networkReachOf(source({ on: false }))).toEqual({ state: "down" });
});

test("read ok with its bridge down is down but still reads", () => {
  expect(networkReachOf(source({ bridgeDown: "bridge not running" }))).toEqual({
    reads: true,
    state: "down",
    why: "bridge not running",
  });
});

test("no row yet reads ok; a state change writes one row, the same state none", () => {
  const db = new Database(":memory:");
  db.run(NETWORK_REACH_TABLE);
  expect(readStoredNetworkReach(db, ["line"]).get("line")).toEqual({
    state: "ok",
  });
  expect(
    recordNetworkReaches(db, new Map([["line", { state: "ok" }]]))
  ).toEqual([]);
  const down = {
    reads: true,
    state: "down",
    why: "bridge not running",
  } as const;
  expect(
    recordNetworkReaches(
      db,
      new Map<string, NetworkReach>([
        ["line", down],
        ["telegram", { state: "ok" }],
      ])
    )
  ).toEqual(["line"]);
  expect(recordNetworkReaches(db, new Map([["line", down]]))).toEqual([]);
  expect(readStoredNetworkReach(db, ["line"]).get("line")).toEqual(down);
  expect(db.query("select count(*) as n from network_reach").get()).toEqual({
    n: 1,
  });
});

test("every messaging source on has a reach, iMessage too; a source with no chats has none", () => {
  const on = SOURCES.filter((d) =>
    ["imessage", "line", "notes"].includes(d.name)
  );
  const reaches = networkReachesOf(
    {
      bridges: new Map([
        ["line", { ok: false, signedIn: false, text: "signed out" }],
      ]) as never,
      failingStores: new Map(),
      fullDiskAccess: "done",
      missing: new Map(),
      newest: new Map(
        on.map((d) => [d.name, { ok: true, value: { at: null } }] as const)
      ),
      now: new Date(NOW),
      on: new Set(on.map((d) => d.name)),
      t: NOW,
    },
    on
  );
  expect(Object.fromEntries(reaches)).toEqual({
    imessage: { state: "ok" },
    line: { state: "signed_out", why: "Sign in in Life on your Mac." },
  });
});
