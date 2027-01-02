import { clock } from "../../core/clock";
import { text } from "../../host/connector/connector-http";
import { LiveVoiceExchange } from "../../wire/live-voice";
import { admissionOf } from "../runtimes/agent-tool-port-requests";
import type { AgentService } from "../store/agent-service-writes";
import { insertVoiceExchangeEntry } from "../store/thread-notice-writes";

/**
 * What a voice answered him without asking Life (`LIVE_VOICE_EXCHANGE_PATH`), from the gateway, by the local key: kept
 * in his thread as data. Never an ask: it starts no turn, no push and no act.
 */
export async function liveVoiceExchangeFetch(
  agentService: AgentService,
  req: Request
) {
  const refused = await admissionOf()(req);
  if (refused) {
    return refused;
  }
  if (req.method !== "POST") {
    return text("POST only", 405);
  }
  const exchange = LiveVoiceExchange.safeParse(
    await req.json().catch(() => null)
  );
  if (!exchange.success) {
    return text("not an exchange", 400);
  }
  insertVoiceExchangeEntry(agentService.db, {
    ...exchange.data,
    at: clock().toISOString(),
  });
  return Response.json({ done: true });
}
