import { clock } from "../core/clock";
import { SourceName } from "../core/names";
import { joinRoom } from "../sources/matrix-homeserver";
import { healBridges } from "./bridges";
import { account, startChatSync } from "./chat-sync";
import { type PortalJoinChange, recordPortalJoinProof } from "./portal-joins";

const USAGE =
  "usage: bun life chat-sync [join-proof [<room>] [--pass | --fail <why>] | double-puppet <network> [--remove]]";

/** The gate changed by hand: recorded, then the bridges healed at once so their configs follow it. */
async function recordAndHeal(c: PortalJoinChange) {
  console.log(JSON.stringify(recordPortalJoinProof(c)));
  await healBridges();
  return 0;
}

/** `join-proof`'s arguments: a room, `--pass`, `--fail <why>`, in any order; none for a `--fail` with no why or nothing asked. */
export function parseJoinProofArgs(rest: readonly string[]) {
  const failAt = rest.indexOf("--fail");
  const why = failAt >= 0 ? rest[failAt + 1] : undefined;
  const room = rest.find(
    (a, i) => !(a.startsWith("--") || (failAt >= 0 && i === failAt + 1))
  );
  const isPass = rest.includes("--pass");
  if ((failAt >= 0 && !why) || !(room || isPass || why)) {
    return;
  }
  return { isPass, room, why };
}

/**
 * `bun life chat-sync`: runs it (kept running by the app). `join-proof <room>` joins that one room as him and records it;
 * `--pass` or `--fail <why>` records the proof's outcome. `double-puppet <network> [--remove]` widens or narrows the
 * networks double puppeting is on for.
 */
export async function chatSyncCommand(args: string[]) {
  const [verb, ...rest] = args;
  if (!verb) {
    startChatSync();
    return await new Promise<number>(() => undefined);
  }
  if (verb === "join-proof") {
    const parsed = parseJoinProofArgs(rest);
    if (!parsed) {
      console.error(USAGE);
      return 2;
    }
    const { isPass, room, why } = parsed;
    if (room) {
      const at = account();
      if (!at) {
        console.error("No homeserver account: set up the bridges first.");
        return 1;
      }
      await joinRoom(room, at);
      console.log(
        JSON.stringify(recordPortalJoinProof({ kind: "proof-room", room }))
      );
    }
    if (isPass) {
      return await recordAndHeal({ at: clock().toISOString(), kind: "pass" });
    }
    if (why) {
      return await recordAndHeal({ kind: "fail", why });
    }
    return 0;
  }
  const network = SourceName.safeParse(rest[0]);
  if (verb === "double-puppet" && network.success) {
    return await recordAndHeal({
      kind: "double-puppet",
      network: network.data,
      on: !rest.includes("--remove"),
    });
  }
  console.error(USAGE);
  return 2;
}
