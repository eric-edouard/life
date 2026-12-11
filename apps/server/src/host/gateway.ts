import { clock } from "../core/clock";
import { hold } from "../core/lock";
import { isOn } from "../core/outputs";
import { LIFE_CODE_DIR } from "../core/paths";
import { checks } from "../todo-list/backend";
import { serve } from "./http/server";
import { readRunning, untilNewCode } from "./processes/running-code";
import { supervisedJob } from "./watcher/job-status";

// `bun life gateway` (kept running by the app): Life's path in for the phone, Claude, ChatGPT and the app — the connector, the Mac link, the voice server's
// routes and the status reads the app makes on loopback (`serve`) — on a process of its own, so a batch step in the
// watcher never freezes the phone's reads (measured 30 Nov: 8 stalls in 7 min on the watcher's thread).

/** Whether Life can act from here, in life-gateway.log at start (the connector's `change_todo_item` acts from this process). */
function sayActions(onEvent: (event: GatewayEvent) => void): void {
  checks().then((problems) =>
    onEvent({
      at: clock().toISOString(),
      kind: "actions",
      state: isOn("todoList") ? problems.join("; ") || "ready" : "off",
    })
  );
}

export type GatewayEvent =
  | { at: string; kind: "actions"; state: string }
  | { at: string; kind: "restarting" };

export async function gateway(
  onEvent: (event: GatewayEvent) => void = () => undefined
) {
  // The code it runs, read before it may wait for another install: new code meanwhile restarts it on taking over.
  const running = readRunning(LIFE_CODE_DIR);
  await hold("gateway");
  await startGateway.perform(onEvent);
  await untilNewCode(running, LIFE_CODE_DIR);
  onEvent({ at: clock().toISOString(), kind: "restarting" });
  return { state: "restarting" as const };
}

const startGateway = supervisedJob({
  every: 5000,
  name: "gateway.start",
  run: (onEvent: (event: GatewayEvent) => void) => {
    serve();
    sayActions(onEvent);
  },
});
