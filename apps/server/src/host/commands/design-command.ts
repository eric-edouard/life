import { Command } from "commander";

import type { DesignChange } from "../design/design-basics";
import { designBasics } from "../design/design-basics";
import { designCatalogAt } from "../design/design-catalog-store";
import type { ExitSlot } from "./cli-output";
import { addSub, printJson, refusingCommand } from "./cli-output";

/** Builds `bun life design` (`list|show|set|reset-all|undo`). Zero options on `design` itself. */
export function buildDesignCommand(slot: ExitSlot): Command {
  const cmd = new Command("design");
  const runChange = (revision: DesignChange, said: string) =>
    refusingCommand(async () => {
      if (!said.trim()) {
        throw new Error(
          "Usage: life design set <basic> <value> | reset-all | undo --said '<his words>'"
        );
      }
      process.stdout.write(
        `${JSON.stringify(
          await designCatalogAt().change(revision, {
            allowedBy: said,
            from: "terminal",
          })
        )}\n`
      );
      return 0;
    });
  addSub(cmd, "list", slot, () =>
    refusingCommand(() => {
      const { basics } = designCatalogAt().read();
      return printJson(
        Object.fromEntries(
          Object.entries(designBasics).map(([key, basic]) => [
            key,
            { ...basic, value: basics[key] },
          ])
        )
      );
    })
  );
  addSub(cmd, "show <name>", slot, (name: string) =>
    refusingCommand(() => {
      const { basics } = designCatalogAt().read();
      if (Object.hasOwn(designBasics, name)) {
        return printJson({ ...designBasics[name], value: basics[name] });
      }
      throw new Error(`Unknown design basic: ${name}. Run design list.`);
    })
  );
  addSub(
    cmd,
    "set <basic> <value>",
    slot,
    (name: string, value: string, opts: { said: string }) =>
      runChange({ kind: "set", name, value }, opts.said),
    { required: ["--said <words>"] }
  );
  addSub(
    cmd,
    "reset-all",
    slot,
    (opts: { said: string }) => runChange({ kind: "resetAll" }, opts.said),
    { required: ["--said <words>"] }
  );
  addSub(
    cmd,
    "undo",
    slot,
    (opts: { said: string }) => runChange({ kind: "undo" }, opts.said),
    { required: ["--said <words>"] }
  );
  return cmd;
}
