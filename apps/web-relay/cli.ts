import { retireName } from "./admin";
import { porkbunDns } from "./dns";
import { openStore } from "./store";

// The relay's one hand command, run on its machine (`fly ssh console -a hostedbyme`): `bun cli.js retire <name>` takes a
// name off the web for good (abuse, or its owner's ask). Its route goes and its CAA record lets no CA issue for it; the name is never given out again.

const [command, name] = process.argv.slice(2);
if (command !== "retire" || name === undefined || name === "") {
  process.stderr.write("usage: retire <name>\n");
  process.exit(1);
}
const store = openStore(process.env.STORE_PATH ?? "/data/relay.sqlite");
if (!store.byName(name)) {
  process.stderr.write(`no name ${name}\n`);
  process.exit(1);
}
await retireName(
  store,
  porkbunDns(
    process.env.PORKBUN_API_KEY ?? "",
    process.env.PORKBUN_SECRET_API_KEY ?? ""
  ),
  name
);
process.stdout.write(`retired ${name}\n`);
