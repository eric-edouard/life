import { z } from "zod";

import { BACKUP_STAGING } from "../../backups/backup";
import { recordOwnerChange } from "../../health/owner-changes";
import { sleepHostNow } from "../../platform/never-sleep";
import { readStorageProtection } from "../../platform/storage-protection";
import type { ConnectorTool } from "../mcp-tool";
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
  run: async (): Promise<{ sleeping: true }> => {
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
  says: "Puts {{owner}}'s computer to sleep now, from {{owner}}'s phone or Mac app.",
  surfaces: ["connector"],
});

export const HOST_TOOLS: readonly ConnectorTool[] = [
  SLEEP_HOST,
  connectorTool({
    access: "read",
    input: z.strictObject({}),
    isHisOnly: true,
    name: "read_storage_protection",
    ownerAppOnly: "phoneOrMac",
    run: () => readStorageProtection(BACKUP_STAGING),
    says: "Checks disk protection for Life’s storage locations on {{owner}}'s computer, from {{owner}}'s phone or Mac app. Returns statuses only.",
    surfaces: ["connector"],
  }),
];
