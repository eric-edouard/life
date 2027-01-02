# host/http/

HTTP gateway server, MCP connector endpoints, SSE/long-poll events, status reads, and per-feature route modules.

## What lives here

| Area | Key files |
| --- | --- |
| Gateway & auth | `server.ts` (main HTTP server and route wiring), `minimal-gateway.ts` (reduced gateway during updates), `gateway-holds.ts`, `auth.ts`, `assistant-powers.ts`. |
| MCP connector | `mcp.ts`, `mcp-tool.ts`, `mcp-tool-format.ts`, `tools/` (tool handlers). |
| Events & streaming | `event-poll.ts`, `event-stream.ts`. |
| Status & overview routes | `status-reads.ts`, `status-reads-paired.ts`, `mac-overview-routes.ts`, `phone-reporting-route.ts`. |
| Pairing, updates & multi-Mac | `new-phone-routes.ts`, `mac-pairing-socket.ts`, `second-mac-routes.ts`, `satellite-routes.ts`, `host-update-routes.ts`, `unlock-routes.ts`, `admin-routes.ts`. |
| Voice, audio & notifications | `live-voice/` (live voice helpers), `live-voice-context.ts`, `live-voice-routes.ts`, `voice-forward.ts`, `live-activity-routes.ts`, `notification-sound-routes.ts`, `prove-notifications-route.ts`. |
| Files, artifacts, backup & storage | `artifact-routes.ts`, `ask-files-routes.ts`, `chat-files-routes.ts`, `backup-routes.ts`, `storage-routes.ts`, `code-save-routes.ts`. |
| Sign-in, vault, plugins & web address | `sign-in-routes.ts`, `computer-sign-in-routes.ts`, `computer-screen-routes.ts`, `google-accounts-routes.ts`, `vault-routes.ts`, `vault-connect-route.ts`, `plugin-action-route.ts`, `plugin-chat-route.ts`, `web-address.ts`, `web-address-acme.ts`, `web-address-rules.ts`. |

## Where to start

- Main HTTP router: `server.ts`.
- MCP connector surface: `mcp.ts` → `mcp-tool.ts` → `tools/`.
- Long-polling for events and cards: `event-poll.ts`.
- Status reads returned to paired apps: `status-reads.ts` and `status-reads-paired.ts`.
