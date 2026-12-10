import { Command } from "commander";
import { clock } from "../core/clock";
import { SourceName } from "../core/names";
import { healBridges } from "./bridges";
import { account, chatSyncDepsNow, startChatSync } from "./chat-sync";
import { addSub, type ExitSlot, setExit } from "./cli-output";
import { type PortalJoinChange, recordPortalJoinProof } from "./portal-joins";

async function recordAndHeal(c: PortalJoinChange) {
  console.log(JSON.stringify(recordPortalJoinProof(c)));
  await healBridges();
  return 0;
}

const joinProofSpec = () =>
  new Command("join-proof")
    .argument("[room]")
    .option("--pass")
    .option("--fail <why>");

/** `join-proof`'s arguments parsed via Commander; undefined when nothing is asked or options are invalid. */
export function parseJoinProofArgs(rest: readonly string[]) {
  const cmd = joinProofSpec()
    .exitOverride()
    .configureOutput({ writeErr: () => undefined, writeOut: () => undefined });
  try {
    cmd.parse([...rest], { from: "user" });
  } catch {
    return;
  }
  const [room] = cmd.processedArgs as [string | undefined];
  const { fail: why, pass } = cmd.opts<{ fail?: string; pass?: boolean }>();
  const isPass = Boolean(pass);
  return room || isPass || why ? { isPass, room, why } : undefined;
}

/** Builds the `chat-sync` Commander command (zero options on `chat-sync` itself). */
export function buildChatSyncCommand(slot: ExitSlot): Command {
  const cmd = new Command("chat-sync");
  addSub(
    cmd,
    "run",
    slot,
    async () => {
      startChatSync();
      return await new Promise<number>(() => undefined);
    },
    { cmd: { hidden: true, isDefault: true } }
  );
  cmd.addCommand(
    joinProofSpec().action(
      setExit(
        slot,
        async (
          room: string | undefined,
          opts: { fail?: string; pass?: boolean },
          sub: Command
        ) => {
          const isPass = Boolean(opts.pass);
          const why = opts.fail;
          if (!(room || isPass || why)) {
            sub.outputHelp({ error: true });
            return 2;
          }
          if (room) {
            if (!account()) {
              console.error("No homeserver account: set up the bridges first.");
              return 1;
            }
            await chatSyncDepsNow().join(room);
            console.log(
              JSON.stringify(
                recordPortalJoinProof({ kind: "proof-room", room })
              )
            );
          }
          if (isPass) {
            return await recordAndHeal({
              at: clock().toISOString(),
              kind: "pass",
            });
          }
          return why ? await recordAndHeal({ kind: "fail", why }) : 0;
        }
      )
    )
  );
  addSub(
    cmd,
    "double-puppet <network>",
    slot,
    (networkArg: string, opts: { remove?: boolean }, sub: Command) => {
      const network = SourceName.safeParse(networkArg);
      if (!network.success) {
        sub.outputHelp({ error: true });
        return 2;
      }
      return recordAndHeal({
        kind: "double-puppet",
        network: network.data,
        on: !opts.remove,
      });
    },
    { options: ["--remove"] }
  );
  return cmd;
}
