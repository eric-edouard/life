import type { Database } from "bun:sqlite";

import { appHere, enabledSources } from "../../memory/units/sources";
import type { Descriptor } from "../../sources/shared/contract";
import type { IntegrationFacts } from "../integrations/integration-health";
import {
  integrationHealthOf,
  isWorkingOrConnecting,
} from "../integrations/integration-health";
import type { FactReads } from "../integrations/integrations";
import { integrationFactsOf } from "../integrations/integrations";

// Network reach (glossary): whether a messaging network can be read and sent through now, a pure mapping of its
// integration's own state (`integrationHealthOf`), so Messaging, Settings and `bun life bridge` never disagree. `chat-sync`
// computes it on its own timer and keeps it in `chat-changes.sqlite`'s `network_reach` table, one row per source;
// `read_chat_list` reads the stored row, never waiting on a bridge check. Mac asleep is never a network reach.

/** A network's reach: `ready`, `connecting`, `unknown` (no evidence yet), `signed_out` (a sign-in or permission he owes) or `down`; `reads` when it still reads while it can't send. */
export interface NetworkReach {
  reads?: true;
  state: "ready" | "connecting" | "unknown" | "down" | "signed_out";
  why?: string;
}

/** The table `chat-sync` keeps each source's last network reach in (`chat-changes.sqlite`). */
export const NETWORK_REACH_TABLE =
  "create table if not exists network_reach (source text primary key, state text not null, why text, reads integer)";

/** An integration's facts as a network reach: working is ready, connecting stays distinct, waiting on him is signed out, else down. */
export function networkReachOf(f: IntegrationFacts): NetworkReach {
  const h = integrationHealthOf(f);
  if (isWorkingOrConnecting(h.state)) {
    return { state: h.state === "working" ? "ready" : "connecting" };
  }
  const why = h.why !== undefined && h.why !== "" ? { why: h.why } : {};
  const state = h.state === "waiting_on_user" ? "signed_out" : "down";
  const reads =
    f.kind === "source" &&
    f.on &&
    f.read.ok &&
    f.storeAbsent !== true &&
    (f.storeFailing === undefined || f.storeFailing === "") &&
    (f.missing === undefined || f.missing === "") &&
    f.bridgeDown !== undefined &&
    f.bridgeDown !== "" &&
    (state === "down" ||
      (f.canReconnectFromPhone === true &&
        f.requirements.every((r) => r.done)));
  return { state, ...why, ...(reads ? { reads: true } : {}) };
}

/**
 * Each messaging source's network reach (iMessage too, which has no bridge), from the network reads alone
 * (`readNetworkIntegrationReads`: no Google or voice server read). `sources`: those he turned on.
 */
export const networkReachesOf = (
  reads: FactReads,
  sources: readonly Descriptor[] = enabledSources()
) =>
  new Map(
    sources
      .filter((d) => d.messaging !== undefined && appHere(d))
      .map((d) => [
        d.name as string,
        networkReachOf(integrationFactsOf(d, reads)),
      ])
  );

interface Row {
  reads: number | null;
  state: NetworkReach["state"];
  why: string | null;
}
const reachOfRow = (r: Row): NetworkReach => ({
  ...((r.reads ?? 0) !== 0 ? { reads: true } : {}),
  state: r.state,
  ...(r.why !== null && r.why !== "" ? { why: r.why } : {}),
});

/** Each source's stored network reach; a source with no row yet reads as unknown. */
export function readStoredNetworkReach(
  db: Database,
  sources: readonly string[]
) {
  const rows = new Map(
    db
      .query<Row & { source: string }, []>("select * from network_reach")
      .all()
      .map((r) => [r.source, reachOfRow(r)])
  );
  return new Map<string, NetworkReach>(
    sources.map((s) => [s, rows.get(s) ?? { state: "unknown" }])
  );
}

/** Writes each reach that moved since the stored one, one row per source; answers the sources whose reach moved. */
export function recordNetworkReaches(
  db: Database,
  reaches: ReadonlyMap<string, NetworkReach>
) {
  const stored = readStoredNetworkReach(db, [...reaches.keys()]);
  const moved = [...reaches].filter(
    ([s, r]) =>
      JSON.stringify(stored.get(s)) !==
      JSON.stringify(
        reachOfRow({
          reads: r.reads ? 1 : null,
          state: r.state,
          why: r.why ?? null,
        })
      )
  );
  const write = db.prepare(
    "insert or replace into network_reach (source, state, why, reads) values (?, ?, ?, ?)"
  );
  db.transaction(() => {
    for (const [s, r] of moved) {
      write.run(s, r.state, r.why ?? null, r.reads ? 1 : null);
    }
  })();
  return moved.map(([s]) => s);
}
