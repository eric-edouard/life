import "../../test-data/only-in-tests";
import { tick } from "../agent-service-cycle";
import type { AgentService } from "../store/agent-service-writes";

/**
 * The agent service ticking for a test, as its clock does (`tick` without its polls) every `everyMs`, one tick at a
 * time. `stop` ends it and waits for the tick in flight, so none touches the store after the test.
 */
export function ticking(agentService: AgentService, everyMs = 300) {
  let inflight: Promise<void> | undefined;
  const timer = setInterval(() => {
    inflight ??= (async () => {
      try {
        await tick(agentService, false);
      } finally {
        inflight = undefined;
      }
    })();
  }, everyMs);
  return async () => {
    clearInterval(timer);
    await inflight;
  };
}
