import {
  isAgentServiceEnabled,
  isAgentServicePaused,
} from "../../core/outputs";
import { settings } from "../../core/settings";
import { errorCodeOf } from "../../core/thrown-error";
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

// A closed port alone cannot tell a pause from first setup or an outage.
function refusedSetupReason(): string {
  try {
    const current = settings();
    if (isAgentServicePaused(current)) {
      return "Automatic work is off. You can turn it on in Settings › Automation in the Life app.";
    }
    if (!isAgentServiceEnabled(current)) {
      return "Choose an AI account in Set up Life on your computer.";
    }
  } catch {
    // An unreadable setting is no reason to send someone through setup.
  }
  return "Life couldn’t reach your agents.";
}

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
    // Only a refused connection proves the request never arrived. A lost reply may follow a change.
    const code = errorCodeOf(error);
    if (code === "ConnectionRefused" || code === "ECONNREFUSED") {
      return { kind: "refused", why: refusedSetupReason() };
    }
    return {
      kind: "lost",
      why: "Life didn’t get an answer. Check your AI accounts before trying again.",
    };
  }
}
