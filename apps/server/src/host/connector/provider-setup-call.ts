import { errorOf } from "../../core/log-line";
import { AGENT_TOOL_PORT, PROVIDER_SETUP_PATH } from "./connector-http";
import { localKey } from "./local-key";

// The one way to his provider setup on the embedded T3, which lives in the agent service: a loopback POST to the agent
// tool server behind the local key, asked once. Setup's pages (`life agent-service providers`) and his phone's
// `change_ai_account` both come through here.

/** The status of an act that may have happened: never told as failed. */
export const UNSURE_STATUS = 504;

const SETUP_URL = `http://127.0.0.1:${AGENT_TOOL_PORT}${PROVIDER_SETUP_PATH}`;

/** What became of an ask: its JSON, why nothing was done, why it may have been, or how its answer was lost. */
export type ProviderSetupReply =
  | { json: unknown; kind: "done" }
  | { kind: "lost" | "refused" | "unsure"; why: string };

/** Asks `body` (a `ProviderSetupAsk` as JSON) of the running agent service. */
export async function callProviderSetup(
  body: string,
  url = SETUP_URL
): Promise<ProviderSetupReply> {
  try {
    const r = await fetch(url, {
      body,
      headers: {
        authorization: `Bearer ${localKey()}`,
        "content-type": "application/json",
      },
      method: "POST",
      signal: AbortSignal.timeout(150_000),
    });
    if (r.ok) {
      return { json: await r.json(), kind: "done" };
    }
    return {
      kind: r.status === UNSURE_STATUS ? "unsure" : "refused",
      why: await r.text(),
    };
  } catch (error) {
    const why = errorOf(error).error;
    // Nothing listening is the agent service not running; after any other loss (a timeout) it may have been done.
    return /refused|unable to connect/iu.test(why)
      ? {
          kind: "refused",
          why: "Agents are off, so there are no accounts to set up.",
        }
      : { kind: "lost", why: `Life could not reach your agents. (${why})` };
  }
}
