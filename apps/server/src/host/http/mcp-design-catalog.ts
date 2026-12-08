import { z } from "zod";
import { designCatalogAt } from "../design-catalog-store";
import { unchangedOf } from "../inbox";
import { IfNot, type LifeServer, tool } from "./mcp-tool";

export function designCatalogTool(server: LifeServer) {
  tool(server, {
    access: "read",
    input: z.object({ ifNot: IfNot }),
    name: "read_design_catalog",
    run: ({ ifNot }) => {
      const catalog = designCatalogAt().read();
      return Promise.resolve(
        // A spread, because the tool answers one object of JSON's own type.
        catalog.version === ifNot ? unchangedOf(ifNot) : { ...catalog }
      );
    },
    says: "The design catalog (JSON): its `basics` (thread text, spacing and the owner bubble), the live `components` the phone draws and the `draft` ones (`blocks` is the building blocks they need).",
  });
}
