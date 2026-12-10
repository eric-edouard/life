import { z } from "zod";
import { DesignChange } from "../../../records/design-basics";
import { designCatalogAt } from "../../design-catalog-store";
import {
  connectorWriteOf,
  sharedWrite,
  writeAuthorizationOf,
} from "./shared-write";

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
        "His words of this ask, verbatim; required except for a verified phone tap"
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
    const catalog = await designCatalogAt().change(change, {
      allowedBy,
      from: authorization.from,
    });
    caller.acted({ kind: "done" });
    return { ...catalog };
  },
  says: [
    "Set a design basic, reset all, or undo.",
    "Set one of his thread's design basics, reset all basics in one undo step (`resetAll`), or undo the last change: `change`, as `read_design_catalog`'s `basics` name them; on his tap in his app, or his words (`said`, verbatim). Returns the catalog as kept.",
  ],
});

export const DESIGN_TOOLS = [connectorWriteOf(CHANGE_DESIGN)];
