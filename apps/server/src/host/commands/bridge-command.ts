import { Command } from "commander";
import { WINDOWS } from "../../core/platform";
import { NETWORKS } from "../../sources/shared/networks";
import {
  addBridge as add,
  isAdded,
  linkBridge as link,
  NO_BRIDGES_ON_WINDOWS,
  removeBridge as remove,
} from "../messaging/bridges";
import { messagingStatus } from "../messaging/messaging-status";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";
/** Builds `bun life bridge` (`[status] | add <network> | link <network> [flow] | remove <network>`). Zero options on `bridge` itself. */
export function buildBridgeCommand(slot: ExitSlot): Command {
  const cmd = new Command("bridge").description(
    "Messaging bridges status and setup"
  );
  const onWindows = (): boolean => {
    if (!WINDOWS) {
      return false;
    }
    console.error(NO_BRIDGES_ON_WINDOWS);
    return true;
  };
  const runNetwork = async (
    verb: "add" | "link" | "remove",
    name: string,
    flow: string | undefined
  ) => {
    if (onWindows()) {
      return 2;
    }
    const n = NETWORKS.find((x) => x.name === name);
    if (!n) {
      console.error(
        `usage: bun life bridge [status] | add|link|remove <${NETWORKS.map((x) => x.name).join("|")}> [flow]`
      );
      return 2;
    }
    if (verb !== "add" && !isAdded(n)) {
      console.error(`${n.label} isn't added: bun life bridge add ${n.name}`);
      return 2;
    }
    await {
      add: () => add(n),
      link: () => link(n, flow),
      remove: () => remove(n),
    }[verb]();
    return 0;
  };

  addSub(cmd, "status", slot, () => (onWindows() ? 2 : messagingStatus()), {
    cmd: { isDefault: true },
  });
  for (const verb of ["add", "remove"] as const) {
    addSub(cmd, `${verb} <network>`, slot, (name: string) =>
      runNetwork(verb, name, undefined)
    );
  }
  addSub(cmd, "link <network> [flow]", slot, (name: string, flow?: string) =>
    runNetwork("link", name, flow)
  );
  return cmd;
}
