import "./only-in-tests";
import { parentPort } from "node:worker_threads";

import "../host/search/search-worker";
import { sourceByName } from "../memory/units/sources";
import { payments } from "../payments/backend";
import {
  closePlugins,
  notifyPluginEvent,
  readLoadedPluginIds,
  registeredPluginActions,
  registeredPluginTools,
} from "../plugins/loader";

// Observe the real search worker's registries without adding a test operation to its protocol.
async function probeWorker({ probe }: { probe: string }) {
  if (probe === "close") {
    closePlugins();
    parentPort?.postMessage({ probe }, []);
    return;
  }
  const tool = registeredPluginTools().find((t) => t.pluginId === "probe");
  const action = registeredPluginActions().find((a) => a.pluginId === "probe");
  const backend = payments();
  const source = sourceByName("probe");
  if (probe === "calls" && tool && action && backend && source) {
    const calls = await Promise.allSettled([
      tool.run({}),
      action.propose({}),
      backend.readSync(),
      Promise.resolve().then(() => source.holding?.()),
    ]);
    await notifyPluginEvent({
      at: "2026-01-01T00:00:00Z",
      entityId: "a",
      type: "day.closed",
    });
    parentPort?.postMessage({ probe, result: calls.map((c) => c.status) }, []);
  } else
    parentPort?.postMessage(
      {
        probe,
        result:
          probe === "calls" && !tool && !action && !backend
            ? "unregistered"
            : readLoadedPluginIds(),
      },
      []
    );
}
parentPort?.on("message", (message: { probe: string }) => {
  void probeWorker(message);
});
