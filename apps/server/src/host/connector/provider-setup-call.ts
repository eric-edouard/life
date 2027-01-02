import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";
import { isOn } from "../../core/outputs";
import { AGENT_TOOL_PORT, PROVIDER_SETUP_PATH } from "./connector-http";
import { localKey } from "./local-key";

// The one way to his provider setup on the embedded T3, which lives in the agent service: a loopback POST to the agent
// tool server behind the local key, asked once. Setup's pages (`life agent-service providers`) and his phone's
// `change_ai_account` both come through here.

/** The status of an act that may have happened: never told as failed. */
export const UNSURE_STATUS = 504;

const SETUP_URL = `http://127.0.0.1:${AGENT_TOOL_PORT}${PROVIDER_SETUP_PATH}`;
const AGENTS_OFF = "Agents are off, so there are no accounts to set up.";
const UNREACHABLE = "Life could not reach your agents.";

/** What became of an ask: its JSON, why nothing was done, why it may have been, or how its answer was lost. */
export type ProviderSetupReply =
  | { json: unknown; kind: "done" }
  | { kind: "lost" | "refused" | "unsure"; why: string };

const isAgentsOff = (): boolean => {
  try {
    return !isOn("agentService");
  } catch {
    return false;
  }
};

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
    const failed = errorOf(error);
    // Nothing listening means nothing was asked; only say agents are off when settings actually have them off.
    if (/refused|unable to connect/iu.test(failed.error)) {
      if (isAgentsOff()) {
        return { kind: "refused", why: AGENTS_OFF };
      }
      log("run.error", { step: "provider-setup.call", ...failed });
      return { kind: "refused", why: UNREACHABLE };
    }
    log("run.error", { step: "provider-setup.call", ...failed });
    return { kind: "lost", why: UNREACHABLE };
  }
}
