import { Command } from "commander";

import { LOCAL_PORT } from "../connector/connector-http";
import { localKey } from "../connector/local-key";
import type { ExitSlot } from "./cli-output";
import { addSub } from "./cli-output";

const requestWebAddress = async (ask?: object): Promise<0 | 1> => {
  const res = await fetch(`http://127.0.0.1:${LOCAL_PORT}/web-address`, {
    headers: { authorization: `Bearer ${localKey()}` },
    ...(ask ? { body: JSON.stringify(ask), method: "POST" } : {}),
  });
  if (!(res.ok && res.body)) {
    process.stderr.write(`${await res.text()}\n`);
    return 1;
  }
  // One JSON line per stage (`{"stage":…}`) on a pick, then the answer's line.
  let printed = "";
  for await (const chunk of res.body) {
    process.stdout.write(chunk);
    printed += Buffer.from(chunk).toString("utf8");
  }
  return printed.trimEnd().split("\n").at(-1)?.startsWith('{"error"') === true
    ? 1
    : 0;
};

/** Builds `bun life web-address` (`status|check|pick|change|own-domain`). Zero options on `web-address` itself. */
export function buildWebAddressCommand(slot: ExitSlot): Command {
  const cmd = new Command("web-address");
  addSub(cmd, "status", slot, () => requestWebAddress());
  addSub(cmd, "check <name>", slot, (name: string) =>
    requestWebAddress({ name, op: "check" })
  );
  addSub(cmd, "pick [name]", slot, (name?: string) =>
    requestWebAddress({ name, op: "pick" })
  );
  addSub(cmd, "change <name>", slot, (name: string) =>
    requestWebAddress({ name, op: "change" })
  );
  addSub(cmd, "own-domain <domain>", slot, (domain: string) =>
    requestWebAddress({ domain, op: "own-domain" })
  );
  return cmd;
}
