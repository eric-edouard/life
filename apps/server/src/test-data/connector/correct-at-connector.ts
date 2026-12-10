import "../only-in-tests";
import { McpServer } from "@modelcontextprotocol/server";
import type { ToolCall } from "../../host/connector/tool-call";
import { lifeServerOf } from "../../host/http/mcp-tool";
import { CORRECT_MEMORY } from "../../host/http/tools/memory-correction-tools";
import { connectorCallerOf } from "../../host/http/tools/shared-write";

/** `correct_memory` as the connector runs it: by `agent`'s token (none: his own), with `call` (its `report`). */
export const correct = (
  a: Record<string, unknown>,
  agent?: string,
  call: ToolCall = {
    reader: { clientId: "test", kind: "app" },
    report: () => undefined,
  }
) =>
  CORRECT_MEMORY.run(
    a,
    connectorCallerOf({
      ...call,
      agent,
      server: lifeServerOf(
        "connector",
        new McpServer({ name: "Life", version: "1.0.0" })
      ),
    })
  );
