import { Command } from "commander";
import { clock } from "../core/clock";
import { SourceName } from "../core/names";
import { healBridges } from "./bridges";
import { account, chatSyncDepsNow, startChatSync } from "./chat-sync";
import { type ExitSlot, setExit } from "./cli-output";
import { type PortalJoinChange, recordPortalJoinProof } from "./portal-joins";

/** The gate changed by hand: recorded, then the bridges healed at once so their configs follow it. */
async function recordAndHeal(c: PortalJoinChange) {
  console.log(JSON.stringify(recordPortalJoinProof(c)));
  await healBridges();
  return 0;
}

const joinProofSpec = () =>
  new Command("join-proof")
    .description("Join one proof room or record the portal join proof outcome")
    .argument("[room]", "proof room id")
    .option("--pass", "record the proof as passed")
    .option("--fail <why>", "record the proof as failed");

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
  if (!(room || isPass || why)) {
    return;
  }
  return { isPass, room, why };
}

/** Builds the `chat-sync` Commander command (zero options on `chat-sync` itself). */
export function buildChatSyncCommand(slot: ExitSlot): Command {
  const cmd = new Command("chat-sync").description(
    "Messaging live sync and portal-join proof controls"
  );

  cmd
    .command("run", { hidden: true, isDefault: true })
    .description("Run chat-sync continuously")
    .action(
      setExit(slot, async () => {
        startChatSync();
        return await new Promise<number>(() => undefined);
      })
    );

  const joinProof = joinProofSpec().action(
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
          const at = account();
          if (!at) {
            console.error("No homeserver account: set up the bridges first.");
            return 1;
          }
          await chatSyncDepsNow().join(room);
          console.log(
            JSON.stringify(recordPortalJoinProof({ kind: "proof-room", room }))
          );
        }
        if (isPass) {
          return await recordAndHeal({
            at: clock().toISOString(),
            kind: "pass",
          });
        }
        if (why) {
          return await recordAndHeal({ kind: "fail", why });
        }
        return 0;
      }
    )
  );
  cmd.addCommand(joinProof);

  cmd
    .command("double-puppet")
    .description("Enable or disable double puppeting for a network")
    .argument("<network>", "messaging network name")
    .option("--remove", "disable double puppeting for that network")
    .action(
      setExit(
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
        }
      )
    );

  return cmd;
}
