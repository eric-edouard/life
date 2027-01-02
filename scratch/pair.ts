import { createHash } from "node:crypto";
import { pairPhone, readGateway } from "../scripts/e2e/pair-fixture";
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const link = Bun.argv[2] ?? "";
const shown = Bun.argv[3] ?? "";
const gateway = await readGateway(link);
if (!gateway) throw new Error("no gateway answers this link");
const phone = await pairPhone(link, gateway.addresses);
console.log("paired over the phone's own protocol");
// What the iPhone app does next by itself: asks for the key, keeps it, says so. Only yes or no is printed, never a key.
const tell = async (when: string) => {
  const a = await phone.ask("POST", "/recovery-key");
  const key = a.status === 200 ? (JSON.parse(a.body) as { key: string | null }).key : null;
  console.log(when, "status", a.status, "told a key", key !== null, "the one setup showed", key !== null && sha(key) === shown);
  return key;
};
const key = await tell("recovery key, first ask:");
await tell("recovery key, asked again before confirming:");
if (key !== null) {
  const wrong = await phone.ask("POST", "/backup/key-saved", JSON.stringify({ keyId: "0".repeat(16) }));
  console.log("confirming another key", wrong.status);
  await tell("recovery key, after a wrong confirmation:");
  const saved = await phone.ask("POST", "/backup/key-saved", JSON.stringify({ keyId: sha(key).slice(0, 16) }));
  console.log("confirming this key", saved.status, saved.body);
  await tell("recovery key, after confirming:");
}
const backup = await phone.ask("GET", "/backup");
console.log("GET /backup", backup.status, backup.body.slice(0, 300));
await phone.close();
process.exit(0);
