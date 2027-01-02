import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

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

describe("network availability", () => {
  it("network-readiness-evidence: working and connecting stay distinct, waiting on him is signed out with its why, broken and off are down", () => {
    expect(networkReachOf(source())).toStrictEqual({ state: "ready" });
    expect(
      networkReachOf(source({ read: { at: null, ok: true } }))
    ).toStrictEqual({
      state: "connecting",
    });
    expect(
      networkReachOf(
        source({
          requirements: [{ done: false, kind: "sign_in", with: "network" }],
        })
      )
    ).toStrictEqual({
      state: "signed_out",
      why: "Finish messaging setup on your computer.",
    });
    expect(
      networkReachOf(source({ read: { error: "store locked", ok: false } }))
    ).toStrictEqual({ state: "down", why: "store locked" });
    expect(networkReachOf(source({ on: false }))).toStrictEqual({
      state: "down",
    });
  });

  it("a bridge outage never hides a failed archive read", () => {
    expect(
      networkReachOf(
        source({
          bridgeDown: "logged out",
          canReconnectFromPhone: true,
          storeFailing: "copy stopped",
        })
      )
    ).toStrictEqual({ state: "down", why: "copy stopped" });
  });

  it("read ok with its bridge down is down but still reads", () => {
    expect(
      networkReachOf(source({ bridgeDown: "bridge not running" }))
    ).toStrictEqual({
      reads: true,
      state: "down",
      why: "bridge not running",
    });
  });
});

describe("stored network availability", () => {
  it("no row yet reads ok; a state change writes one row, the same state none", () => {
    const db = new Database(":memory:");
    db.run(NETWORK_REACH_TABLE);
    expect(readStoredNetworkReach(db, ["line"]).get("line")).toStrictEqual({
      state: "unknown",
    });
    expect(
      recordNetworkReaches(db, new Map([["line", { state: "unknown" }]]))
    ).toStrictEqual([]);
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
          ["telegram", { state: "unknown" }],
        ])
      )
    ).toStrictEqual(["line"]);
    expect(recordNetworkReaches(db, new Map([["line", down]]))).toStrictEqual(
      []
    );
    expect(readStoredNetworkReach(db, ["line"]).get("line")).toStrictEqual(
      down
    );
    expect(
      db.query("select count(*) as n from network_reach").get()
    ).toStrictEqual({
      n: 1,
    });
  });
});

describe("messaging integration evidence", () => {
  it("every messaging source on has a reach, iMessage too; a source with no chats has none", () => {
    const on = SOURCES.filter((d) =>
      ["imessage", "line", "notes", "whatsapp"].includes(d.name)
    );
    const reaches = networkReachesOf(
      {
        bridges: new Map([
          [
            "whatsapp",
            {
              canReconnectFromPhone: true as const,
              ok: false,
              signedIn: false,
              text: "logged out",
            },
          ],
          [
            "line",
            {
              canReconnectFromPhone: true as const,
              ok: false,
              signedIn: false,
              text: "signed out",
            },
          ],
        ]),
        failingStores: new Map(),
        isHomeserverMissing: undefined,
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
    expect(Object.fromEntries(reaches)).toStrictEqual({
      imessage: { state: "connecting" },
      whatsapp: {
        state: "signed_out",
        why: "On your phone, open Life → Settings → Phone → Text and messaging → Messaging networks.",
      },
      line: {
        state: "signed_out",
        why: "On your phone, open Life → Settings → Phone → Text and messaging → Messaging networks.",
      },
    });
  });

  it("an unknown reach gains evidence as the integration connects and becomes ready", () => {
    const db = new Database(":memory:");
    db.run(NETWORK_REACH_TABLE);
    db.run(
      "insert into network_reach (source, state) values ('line', 'unknown')"
    );
    for (const state of ["connecting", "ready"] as const) {
      const reach = new Map([["line", { state }]]);
      expect(recordNetworkReaches(db, reach)).toStrictEqual(["line"]);
      expect(readStoredNetworkReach(db, ["line"])).toStrictEqual(reach);
      expect(recordNetworkReaches(db, reach)).toStrictEqual([]);
    }
    db.close();
  });
});
