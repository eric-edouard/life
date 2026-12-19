import { Command } from "commander";

import { clock, SECOND } from "../../core/clock";
import { listening } from "../../memory/units/sources";
import { watch } from "../watcher/watch";
import { isWatcherPolling, readWatcherHealth } from "../watcher/watcher-health";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";

const ago = (iso: string | null): string =>
  iso
    ? `${Math.round((clock().getTime() - new Date(iso).getTime()) / SECOND)}s ago`
    : "never";

export const watcherStatus = (): number => {
  if (!listening()) {
    console.log("watcher: no voice source, not listening");
    return 0;
  }
  const h = readWatcherHealth();
  if (!h) {
    console.log("watcher: never ran (no derived/watch/health.json)");
    return 1;
  }
  const healthy = isWatcherPolling(h);
  console.log(
    [
      `watcher: ${healthy ? "ok" : "NOT POLLING"}`,
      `last poll ${ago(h.lastPollAt)}, last ok ${ago(h.lastOkAt)}`,
      `cursor ${h.cursor}, lag ${h.lagSec}s, consecutive errors ${h.consecutiveErrors}`,
      ...(h.lastError ? [`last error: ${h.lastError}`] : []),
    ].join("\n")
  );
  return healthy ? 0 : 1;
};

export const buildWatchCommand = (slot: ExitSlot) => {
  const cmd = new Command("watch");
  addSub(
    cmd,
    "run",
    slot,
    async () => {
      await watch((event) =>
        console.log(
          `${clock().toISOString()} ${event === "quiet" ? "watcher: no voice source, not listening" : "new code or sources: restarting"}`
        )
      );
      return 0;
    },
    { cmd: { hidden: true, isDefault: true } }
  );
  addSub(cmd, "status", slot, () => watcherStatus());
  return cmd;
};
