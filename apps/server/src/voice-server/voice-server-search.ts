import { z } from "zod";

import { call } from "./voice-server-call";

// The voice server's search of the exact spoken words (POST /search).

export const Hits = z.object({
  hits: z.array(
    z.object({
      capturedFrom: z.string().nullable(),
      conversationId: z.string(),
      exact: z.boolean(),
      firstTurn: z.number(),
      jobId: z.string(),
      lastTurn: z.number(),
      speakers: z.array(z.string()),
      text: z.string(),
    })
  ),
});

/** How long `search` waits for the voice server: past it, it answers with the other sources and says so. */
const SEARCH_TIMEOUT_S = 5;

/** The voice server's search of the exact spoken words, best first. `from` is inclusive, `to` exclusive (ISO instants). */
export async function searchVoice(
  query: string,
  range: { from?: string; to?: string },
  limit: number,
  timeoutS = SEARCH_TIMEOUT_S
) {
  return Hits.parse(
    await call("/search", {
      body: { dateRange: range, limit, query },
      timeoutS,
    })
  ).hits;
}
