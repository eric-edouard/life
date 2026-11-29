import { holder } from "../../core/lock";
import type { Card } from "./card";

// The Mac Life runs on, as the status snapshot shows it (apps/server/src/host/status/snapshot.ts): the archive and the
// watcher. Read-only.

/** The archive and the watcher, whoever runs them: who holds each one's lock (`hold`, lock.ts). */
export function macState() {
  return {
    services: (["archive", "watch"] as const).map((name) => ({
      name,
      running: !!holder(name),
    })),
  };
}

/** The status card "MacBook": red when the archive or the watcher is not running on it. */
export function macCard(mac: ReturnType<typeof macState>): Card {
  const down = mac.services.filter((s) => !s.running);
  return {
    ...(down.length
      ? { tone: "bad" as const, word: `${down.length} down` }
      : { tone: "ok" as const, word: "online" }),
    group: "mac",
    headline: "online",
    id: "mac",
    name: "MacBook",
  };
}
