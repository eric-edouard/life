import { z } from "zod";
import { DesignChange } from "../../../records/design-basics";
import { designCatalogAt } from "../../design-catalog-store";
import { connectorWriteOf, sharedWrite } from "./shared-write";

// His thread's design basics (`records/design-basics.ts`), changed by one writer (`designCatalogAt().change`): his tap
// in his app's Settings (the connector, his token only, his yes of 9 Dec 2026), or the main session on his words. The
// catalog's read is `read_design_catalog`.

export const CHANGE_DESIGN = sharedWrite({
  access: "reversible",
  door: { fields: { said: z.string().min(1).max(2000) } },
  doorRoles: ["main"],
  input: z.object({
    change: DesignChange,
    said: z
      .string()
      .min(1)
      .max(2000)
      .optional()
      .describe(
        "His words of this ask, verbatim; left out: his tap in his app"
      ),
  }),
  isHisOnly: true,
  name: "change_design",
  run: async ({ change, said }, caller) => {
    if (said !== undefined) {
      caller.hisWords(said);
    }
    const catalog = await designCatalogAt().change(change);
    caller.acted({ kind: "done" });
    return { ...catalog };
  },
  says: [
    'His token only: set a thread design basic or undo the last; more: `fetch("ask/change_design")`.',
    "Set one of his thread's design basics, or undo the last change: `change`, as `read_design_catalog`'s `basics` name them; on his tap in his app, or his words (`said`, verbatim). Returns the catalog as kept.",
  ],
});

export const DESIGN_TOOLS = [connectorWriteOf(CHANGE_DESIGN)];
