import { z } from "zod";

import {
  AccountUsage,
  UsageWindow,
} from "../../../agent-service-reads/agent-choices";
import { ModelSelection } from "../../../core/model-selection";

// Reject an unusable choice independently. It cannot authorize a switch or erase unrelated limits.
const Choice = ModelSelection.refine((s) => s.instanceId !== "plugin-chat")
  .nullable()
  .catch(null);
const Decision = z.object({
  accounts: z
    .array(AccountUsage)
    .transform((rows) => rows.filter((r) => r.instanceId !== "plugin-chat")),
  backup: Choice,
  limit: UsageWindow.optional(),
  selection: Choice,
});

/** T3 alone decides whether a limit applies and whether to use its configured backup.
 * A missing decision never prevents work on the original account. */
export async function readT3Usage(
  client: { rpc?: (tag: string, payload: unknown) => Promise<unknown> },
  input: {
    explicit?: boolean;
    primary?: ModelSelection;
    projectId?: string;
    reservePercent?: number;
  } = {}
) {
  if (!client.rpc) return undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const reply = await Promise.race([
      client.rpc("server.resolveModelSelection", input),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), 1500);
      }),
    ]);
    return Decision.safeParse(reply).data;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}
