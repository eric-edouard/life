// Refuses a built site that holds a credential, a home path or a name from the owner's directory. It fails closed:
// the scan must first recognise the owner's own directory, or nothing is published.
import { join } from "node:path";

import { loadTruth } from "@life/server/src/memory/identity/read-truth";

import { scanDirectory } from "../../scripts/gates/scrub-check";

const [site = "", ownerData = ""] = process.argv.slice(2);
if (site === "" || ownerData === "") {
  throw new Error("Usage: scan-site.ts <built site> <owner data folder>");
}
// Throws when a file of the directory is missing or unreadable.
await loadTruth(ownerData);
const truthDir = join(ownerData, "truth");
const control = await scanDirectory(truthDir, { truthDir });
if (!control.findings.some(({ kind }) => kind === "personal")) {
  throw new Error(
    `The scan knows no names from ${truthDir}. Nothing published.`
  );
}
const { clean, findings } = await scanDirectory(site, { truthDir });
if (!clean) {
  const lines = findings.map(({ file, kind }) => `${kind}: ${file}`);
  throw new Error(`Personal traces in the site:\n${lines.join("\n")}`);
}
process.stdout.write("OK: no personal traces in the built site.\n");
