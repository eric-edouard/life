// Read Floorplan's local snapshot if present. The journey guide never writes to it.
import { execFile } from "node:child_process";
import { access, mkdir, readFile, writeFile } from "node:fs/promises";
import { stdout as output } from "node:process";
import { promisify } from "node:util";

import { data, files, ids } from "./product-journeys.mjs";

const read = (path) => readFile(path, "utf8");
const exists = async (path) => {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
};
const { stdout } = await promisify(execFile)("git", ["rev-parse", "HEAD"]);
const gitCommitHash = stdout.trim();
const graphPath = "floorplan/graph.json";
const graph =
  (await exists(graphPath)) && (await exists("floorplan/index.html"))
    ? JSON.parse(await read(graphPath))
    : undefined;
const revision = graph?.meta?.repos?.find((repo) => repo.path === ".")?.head;
const groups = new Map((graph?.nodes ?? []).map((node) => [node.id, node]));
const groupByPath = new Map();
const mappedFiles = graph?.files ?? [];
for (const { p, n } of mappedFiles) {
  if (files.has(p) && groups.has(n)) {
    groupByPath.set(p, n);
  }
}
const idsInUse = new Set(groupByPath.values());
const componentData = [];
for (const id of idsInUse) {
  const { label, summary, stats } = groups.get(id);
  componentData.push([id, label, summary, stats.files]);
}
const missing = files.size - groupByPath.size;
if (missing) {
  componentData.push([
    "",
    "Unmapped",
    "No matching file in Floorplan.",
    missing,
  ]);
}
const embed = (value) => JSON.stringify(value).replaceAll("<", "\\u003c");
const html = (await read("scripts/gen/product-map.html"))
  .replace('"PRODUCT_DATA"', () => embed(data))
  .replace('"LAYER_DATA"', () => embed(Object.fromEntries(groupByPath)))
  .replace('"COMPONENT_DATA"', () => embed(componentData))
  .replace('"GRAPH_REVISION"', () => embed(revision ?? ""))
  .replace('"REVISION"', () => embed(gitCommitHash));
await mkdir(".journeys", { recursive: true });
await writeFile(".journeys/product-map.html", html);
output.write(
  `${ids.size} journeys, ${files.size} linked files, ${groupByPath.size} on the map. Open .journeys/product-map.html\n`
);
