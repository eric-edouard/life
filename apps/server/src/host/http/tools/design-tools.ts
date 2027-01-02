import { z } from "zod";

import { sha256Hex } from "../../../core/hash";
import { DesignChange, designListOf } from "../../design/design-basics";
import { designCatalogAt } from "../../design/design-catalog-store";
import { unchangedOf } from "../../open-requests/open-requests";
import { connectorTool, IfNot } from "../mcp-tool";
import { sharedWrite, writeAuthorizationOf } from "./shared-write";

// His thread's design basics (`host/design/design-basics.ts`), changed by one writer (`designCatalogAt().change`): his tap
// in his app's Settings (the connector, his token only, his yes of 9 Dec 2026), or the main session on his words. The
// catalog's read is `read_design_catalog`.

export const CHANGE_DESIGN = sharedWrite({
  access: "reversible",
  agentTool: { fields: { said: z.string().min(1).max(2000) } },
  allowedAgentRoles: ["main", "worker"],
  input: z.object({
    change: DesignChange,
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "{{owner}}'s words of this ask, verbatim; required except for a verified phone tap"
      ),
  }),
  isHisOnly: true,
  name: "change_design",
  run: async ({ change, said }, caller) => {
    const authorization = writeAuthorizationOf(caller, said);
    const allowedBy =
      authorization.from === "tap"
        ? "Design settings tap"
        : authorization.words;
    const store = designCatalogAt();
    const before = JSON.stringify(store.read().basics);
    const catalog = await store.change(change, {
      allowedBy,
      from: authorization.from,
    });
    // A reset at the defaults, or a basic set to its own value, changed nothing: no receipt.
    if (JSON.stringify(catalog.basics) !== before) {
      caller.acted({ kind: "done", what: "Changed the thread's design" });
    }
    return { ...catalog };
  },
  says: [
    "Set a design basic, reset all, or undo.",
    "Set one of {{owner}}'s thread's design basics, reset all basics in one undo step (`resetAll`), or undo the last change: `change`, as `read_design_catalog`'s `basics` name them; on {{owner}}'s tap in {{owner}}'s app, or {{owner}}'s words (`said`, verbatim). Returns the catalog as kept.",
  ],
});

export const DESIGN_TOOLS = [
  connectorTool({
    access: "read",
    input: z.object({ ifNot: IfNot }),
    name: "read_design_catalog",
    run: ({ ifNot }, caller) => {
      const catalog = designCatalogAt().read();
      if (
        caller.server.mode === "reads" &&
        caller.server.isMainSession === true
      ) {
        const definitions = designListOf(catalog.basics);
        const version = sha256Hex(
          JSON.stringify([catalog.version, definitions])
        );
        return Promise.resolve(
          version === ifNot
            ? unchangedOf(ifNot)
            : { ...catalog, definitions, version }
        );
      }
      return Promise.resolve(
        // A spread, because the tool answers one object of JSON's own type.
        catalog.version === ifNot ? unchangedOf(ifNot) : { ...catalog }
      );
    },
    says: "The design catalog (JSON): its `basics` (thread text, spacing and the owner bubble) and `version`.",
    surfaces: ["connector", "reads"],
  }),
];
