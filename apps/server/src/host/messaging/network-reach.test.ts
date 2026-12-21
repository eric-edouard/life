import { Database } from "bun:sqlite";
import { describe, expect, it } from "bun:test";

import { SOURCES } from "../../memory/units/sources";
import type { IntegrationFacts } from "../integrations/integration-health";
import {
  WHATSAPP_COPY_FAILED_WHY,
  WHATSAPP_STORE_ABSENT_WHY,
} from "../integrations/integration-health";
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

  it("a signed-out sending bridge never hides a failed native copy", () => {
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

  it("WhatsApp Desktop storeAbsent is down without reads even with existing archive and bridgeDown; first copy stays connecting with no count-only reach movement", () => {
    const fda = [
      {
        check: "full_disk_access" as const,
        done: true,
        kind: "permission" as const,
      },
    ];
    // Absent Desktop file with existing archive + bridgeDown -> down, no reads: true.
    expect(
      networkReachOf(
        source({
          bridgeDown: "logged out",
          canReconnectFromPhone: true,
          requirements: fda,
          isWhatsappDesktop: true,
          storeAbsent: true,
        })
      )
    ).toStrictEqual({
      state: "down",
      why: WHATSAPP_STORE_ABSENT_WHY,
    });

    // Missing FDA -> signed_out with access guidance only, no reads: true.
    expect(
      networkReachOf(
        source({
          bridgeDown: "logged out",
          canReconnectFromPhone: true,
          requirements: [
            { check: "full_disk_access", done: false, kind: "permission" },
          ],
          isWhatsappDesktop: true,
          storeAbsent: true,
        })
      )
    ).toStrictEqual({
      state: "signed_out",
      why: "Turn on Full Disk Access for Life in System Settings.",
    });

    // Failed copy -> down with retry guidance, no raw error, no reads: true.
    const failed = networkReachOf(
      source({
        firstCopyInProgress: true,
        requirements: fda,
        isWhatsappDesktop: true,
        storeFailing: "SQLITE_BUSY: database is locked",
      })
    );
    expect(failed).toStrictEqual({
      state: "down",
      why: WHATSAPP_COPY_FAILED_WHY,
    });

    // First copy stays connecting with no why/count; repeated passes cause zero network_reach movement.
    const db = new Database(":memory:");
    db.run(NETWORK_REACH_TABLE);
    try {
      const pass1 = networkReachOf(
        source({
          firstCopyInProgress: true,
          read: { at: "2020-01-01T00:00:00.000Z", ok: true },
          requirements: fda,
          isWhatsappDesktop: true,
        })
      );
      const pass2 = networkReachOf(
        source({
          firstCopyInProgress: true,
          read: { at: "2024-06-01T00:00:00.000Z", ok: true },
          requirements: fda,
          isWhatsappDesktop: true,
        })
      );
      expect(pass1).toStrictEqual({ state: "connecting" });
      expect(pass2).toStrictEqual({ state: "connecting" });
      expect(
        recordNetworkReaches(db, new Map([["whatsapp", pass1]]))
      ).toStrictEqual(["whatsapp"]);
      expect(
        recordNetworkReaches(db, new Map([["whatsapp", pass2]]))
      ).toStrictEqual([]);
    } finally {
      db.close();
    }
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
              canReconnectFromPhone: true,
              ok: false,
              signedIn: false,
              text: "logged out",
            },
          ],
          [
            "line",
            {
              canReconnectFromPhone: true,
              ok: false,
              signedIn: false,
              text: "signed out",
            },
          ],
        ]) as never,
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
        reads: true,
        state: "signed_out",
        why: "Reconnect in Life → Settings → Messaging to send again.",
      },
      line: {
        state: "signed_out",
        why: "On your phone, open Life → Settings → Messaging.",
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
