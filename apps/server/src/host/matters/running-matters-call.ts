import { z } from "zod";

import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";

// The agent service's one way to what it tells the main session ahead of his ask: the running matters
// (`GET /running-matters`), and his situation (`GET /owner-situation`), over the gateway's local routes behind the local
// key. Read cold the rows hold a thread for seconds, with every turn, timer and request in it, so the agent service never
// reads them, nor memory, itself, and the gateway reads them in a worker.

const RunningMatters = z.object({
  matters: z.array(
    z.object({
      id: z.string(),
      lastStep: z.object({ day: z.string(), text: z.string() }).optional(),
      lastStepAt: z.string().optional(),
      lastWords: z
        .object({
          by: z.string().optional(),
          day: z.string(),
          text: z.string(),
        })
        .optional(),
      name: z.string(),
      needsYou: z.boolean(),
      nextStep: z.object({ text: z.string().optional() }).optional(),
      status: z.string(),
    })
  ),
});

const OwnerSituation = z.object({
  built: z.string(),
  lines: z.array(z.object({ id: z.string(), text: z.string() })),
});

const urlOf = (path: string) => `http://127.0.0.1:${LOCAL_PORT}${path}`;
/** A cold read takes seconds; the ask itself waits far less (`main-session-digest.ts`). */
const READ_MS = 30_000;

const call = async (what: string, url: string): Promise<unknown> => {
  const response = await fetch(url, {
    headers: { authorization: `Bearer ${localKey()}` },
    signal: AbortSignal.timeout(READ_MS),
  });
  if (!response.ok) {
    throw new Error(`the gateway refused ${what} (HTTP ${response.status}).`);
  }
  return await response.json();
};

/** The running matters, most pressing first, read by the gateway. */
export const callRunningMatters = async (url = urlOf("/running-matters")) =>
  RunningMatters.parse(await call("the running matters", url));

/** His situation, a line a part, and when it was written, read by the gateway; no line when there is none. */
export const callOwnerSituation = async (url = urlOf("/owner-situation")) =>
  OwnerSituation.parse(await call("the owner's situation", url));
