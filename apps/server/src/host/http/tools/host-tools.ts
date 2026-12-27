import { z } from "zod";

import { notDone } from "../../../core/refused";
import { isOwnersApp } from "../../connector/tool-call";
import type { Caller } from "../../connector/tool-call";
import { recordOwnerChange } from "../../health/owner-changes";
import { sleepHostNow } from "../../platform/never-sleep";
import type { ConnectorTool, LifeServer } from "../mcp-tool";
import { connectorTool } from "../mcp-tool";

// His host's own act from his phone: Sleep now (`sleepHostNow`, his yes of 21 Dec 2026, "we should be able to put to
// sleep"). His tap in Life, with its "Are you sure?", never an agent, the main session or another paired app: a
// sleeping host can't hear his phone until it is woken where it is.

/** His tap in his app: never sleep lifted, then the host sleeps; the watcher holds never sleep again once it wakes. */
export const SLEEP_HOST = connectorTool({
  access: "write",
  input: z.object({
    confirmed: z
      .literal(true)
      .describe(
        'His "Are you sure?" on the phone: the host stays asleep until it is woken where it is'
      ),
  }),
  isHisOnly: true,
  name: "sleep_host",
  ownerAppOnly: "phoneOrMac",
  run: async (
    _args: { confirmed: true },
    caller: Caller<LifeServer>
  ): Promise<{ sleeping: true }> => {
    if (!isOwnersApp(caller)) {
      throw notDone("only his phone or Mac app may put his computer to sleep.");
    }
    await sleepHostNow();
    recordOwnerChange({
      act: "host",
      allowedBy: "his tap in his app",
      from: "tap",
      ref: "sleep-now",
      what: "put the computer to sleep",
    });
    return { sleeping: true };
  },
  says: "Puts his computer to sleep now, from his phone or Mac app.",
  surfaces: ["connector"],
});

export const HOST_TOOLS: readonly ConnectorTool[] = [SLEEP_HOST];
