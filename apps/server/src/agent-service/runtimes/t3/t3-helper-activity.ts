import { rmSync } from "node:fs";

import type { ActiveHelper } from "../../../agent-service-reads/active-helpers";
import { digest } from "../../../core/hash";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { ACTIVE_HELPERS } from "../../../core/paths";
import { writePrivate } from "../../../core/secret";
import type { T3Subagent } from "./t3-wire";

// One agent-service writer. The connector runs separately. Never copy a task prompt, output or
// provider-generated progress into this file. No child is a new Life turn or gets a credential.
const active = new Map<number, Map<string, ActiveHelper>>();

function publish() {
  try {
    if (active.size === 0) {
      rmSync(ACTIVE_HELPERS, { force: true });
    } else {
      writePrivate(
        ACTIVE_HELPERS,
        JSON.stringify(
          [...active.values()].flatMap((rows) => [...rows.values()])
        )
      );
    }
  } catch (error) {
    log("agent-service.runtime", {
      ...errorOf(error),
      what: "helper activity",
    });
  }
}

export function resetHelperActivity() {
  active.clear();
  publish();
}

/** One listener per Life turn, including descendants. A replacement snapshot supersedes that thread's rows. */
export function helperActivityOf(parent: number) {
  const rows = new Map<string, ActiveHelper>();
  const byThread = new Map<string, Set<string>>();
  let closed = false;
  return {
    update(thread: string, tasks: T3Subagent[], replace: boolean) {
      if (closed) return;
      const keys = byThread.get(thread) ?? new Set<string>();
      const before = JSON.stringify([...rows.values()]);
      if (replace) {
        for (const key of keys) rows.delete(key);
        keys.clear();
      }
      for (const task of tasks) {
        if (task.id === undefined || task.id === "") continue;
        const key = JSON.stringify([thread, task.id]);
        if (task.status !== "running" && task.status !== "pending") {
          rows.delete(key);
          keys.delete(key);
          continue;
        }
        keys.add(key);
        rows.set(key, {
          driver: task.driver ?? null,
          id:
            -1 -
            Number.parseInt(
              digest("sha256", JSON.stringify([parent, key]), 13),
              16
            ),
          instance: task.providerInstanceId ?? null,
          model: task.executedModel ?? task.model ?? null,
          parent,
          since: task.startedAt ?? null,
          starting: task.status === "pending",
        });
      }
      byThread.set(thread, keys);
      if (before === JSON.stringify([...rows.values()])) return;
      if (rows.size) active.set(parent, rows);
      else active.delete(parent);
      publish();
    },
    close() {
      closed = true;
      if (active.delete(parent)) publish();
    },
  };
}
