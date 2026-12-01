import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";
import { designCatalogAt } from "../design-catalog-store";
import { unchangedOf } from "../inbox";
import { IfNot, tool } from "./mcp-tool";

export function designCatalogTool(server: McpServer) {
  tool(
    server,
    "read_design_catalog",
    "The design catalog (JSON): its `basics` (thread text, spacing and the owner bubble), the live `components` the phone draws and the `draft` ones (`blocks` is the building blocks they need). Pass `version` as ifNot for an unchanged response.",
    z.object({ ifNot: IfNot }),
    ({ ifNot }) => {
      const catalog = designCatalogAt().read();
      return Promise.resolve(
        // A spread, because the tool answers one object of JSON's own type.
        catalog.version === ifNot ? unchangedOf(ifNot) : { ...catalog }
      );
    }
  );
}
