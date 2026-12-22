import { z } from "zod";

import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";

// The agent service's one way to the running matters: the gateway's own rows, which his phone keeps read, over the local
// route `GET /running-matters` behind the local key. Read cold they hold a process for seconds, with every agent's turn
// and every timer in it, so the agent service never reads them itself.

const RunningMatters = z.object({
  matters: z.array(
    z.object({
      id: z.string(),
      lastStep: z.object({ day: z.string(), text: z.string() }).optional(),
      lastStepAt: z.string().optional(),
      name: z.string(),
      needsYou: z.boolean(),
      nextStep: z.object({ text: z.string().optional() }).optional(),
      status: z.string(),
    })
  ),
});

const MATTERS_URL = `http://127.0.0.1:${LOCAL_PORT}/running-matters`;
/** A cold read takes seconds; the ask itself waits far less (`running-matters-digest.ts`). */
const READ_MS = 30_000;

/** The running matters, most pressing first, read by the gateway. */
export const callRunningMatters = async (url = MATTERS_URL) => {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${localKey()}` },
    signal: AbortSignal.timeout(READ_MS),
  });
  if (!response.ok) {
    throw new Error(
      `the gateway refused the running matters (HTTP ${response.status}).`
    );
  }
  return RunningMatters.parse(await response.json());
};
