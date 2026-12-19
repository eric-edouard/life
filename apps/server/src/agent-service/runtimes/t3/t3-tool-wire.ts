// The wire between the agent tool server and a T3 thread's tool bridge (`t3-tool-shim.ts`, `t3-tool-claims.ts`), said
// once. Imports nothing: the bridge is its own small process.

/** The tool servers a bridge serves: the agent tool server (`mcp`) and the connector's reads (`reads`). */
export const T3_TOOL_DOORS = ["mcp", "reads"] as const;
export type T3ToolDoor = (typeof T3_TOOL_DOORS)[number];

/** The environment of a bridge: where it claims, with what, and which door it serves. */
export const T3_TOOL_ENV = {
  claimUrl: "LIFE_T3_TOOLS_CLAIM",
  door: "LIFE_T3_TOOLS_DOOR",
  secret: "LIFE_T3_TOOLS_SECRET",
  /** Set by T3 on every stdio MCP server it starts for a thread (`PortScanner.AGENT_THREAD_ENV` at the pin). */
  thread: "T3CODE_THREAD_ID",
} as const;

/** The claim's path on the agent tool server. */
export const T3_CLAIM_PATH = "/t3-tools/claim";

/** The path on the agent tool server where his own T3 app's pairing credential is issued, by the local key. */
export const T3_OWNER_PAIRING_PATH = "/t3-pair";
/** The owner's provider setup on the embedded T3 (`t3-provider-setup.ts`), by the local key on loopback. */
export const T3_PROVIDER_SETUP_PATH = "/t3-providers";
