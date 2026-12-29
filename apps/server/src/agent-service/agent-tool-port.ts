import {
  AGENT_TOOL_PORT,
  LIVE_VOICE_EXCHANGE_PATH,
  MAIN_SESSION_PATH,
  PLUGIN_CHAT_PATH,
  PROVIDER_SETUP_PATH,
  T3_OWNER_PAIRING_PATH,
} from "../host/connector/connector-http";
import { liveVoiceExchangeFetch } from "./main-session/live-voice-exchange";
import { mainSessionFetch } from "./main-session/main-session-requests";
import { pluginChatFetch } from "./main-session/plugin-chat";
import { agentToolRequestHandler } from "./registered-agent-tools/agent-tool-server";
import {
  t3OwnerPairingFetch,
  t3ProviderSetupFetch,
} from "./runtimes/t3/t3-requests";
import type { AgentService } from "./store/agent-service-writes";

// The one port the agent service listens on, on loopback only, and who answers each path. Admission is the handler's
// own, never this table's: `agent-tool-port.test.ts` refuses a route whose handler answers without one.

/** How long a provider setup may stay silent: T3's start and a provider's update can each take most of a minute (`CALL_TIMEOUT_MS`). */
const SETUP_IDLE_S = 130;

export type AgentToolPortRoute = (
  agentService: AgentService,
  req: Request,
  server?: Pick<Bun.Server<undefined>, "timeout">
) => Promise<Response>;

/** The paths that are no agent's own; every other goes to the agents' tools (`agentToolRequestHandler`). */
export const AGENT_TOOL_PORT_ROUTES: ReadonlyMap<string, AgentToolPortRoute> =
  new Map<string, AgentToolPortRoute>([
    [LIVE_VOICE_EXCHANGE_PATH, liveVoiceExchangeFetch],
    [MAIN_SESSION_PATH, mainSessionFetch],
    [
      PLUGIN_CHAT_PATH,
      (service, req, server) => {
        server?.timeout(req, SETUP_IDLE_S);
        return pluginChatFetch(service, req);
      },
    ],
    [T3_OWNER_PAIRING_PATH, (_, req) => t3OwnerPairingFetch(req)],
    [
      PROVIDER_SETUP_PATH,
      (_, req, server) => {
        server?.timeout(req, SETUP_IDLE_S);
        return t3ProviderSetupFetch(req);
      },
    ],
  ]);

/** Every request of the port, answered by its path's handler. */
export function agentToolPortHandler(agentService: AgentService) {
  const agentTools = agentToolRequestHandler(agentService);
  return async (
    req: Request,
    server?: Pick<Bun.Server<undefined>, "timeout">
  ) => {
    const route = AGENT_TOOL_PORT_ROUTES.get(new URL(req.url).pathname);
    return await (route
      ? route(agentService, req, server)
      : agentTools(req, server));
  };
}

/** Serves the agent tool server on loopback (`AGENT_TOOL_PORT`). */
export function startAgentToolServer(agentService: AgentService) {
  Bun.serve({
    development: false,
    fetch: agentToolPortHandler(agentService),
    hostname: "127.0.0.1",
    maxRequestBodySize: 256 * 1024,
    port: AGENT_TOOL_PORT,
  });
}
