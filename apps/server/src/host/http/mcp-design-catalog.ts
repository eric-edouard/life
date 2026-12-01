import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { designCatalogAt } from "../design-catalog";
import { unchangedOf } from "../inbox";
import { IfNot, tool } from "./mcp-tool";

export function designCatalogTool(server: McpServer) {
  tool(
    server,
    "read_design_catalog",
    "Live thread text, spacing and owner bubble basics (JSON: basics, version). Pass version as ifNot for an unchanged response.",
    z.object({ ifNot: IfNot }),
    ({ ifNot }) => {
      const catalog = designCatalogAt().read();
      return Promise.resolve(
        catalog.version === ifNot ? unchangedOf(ifNot) : catalog
      );
    }
  );
}
