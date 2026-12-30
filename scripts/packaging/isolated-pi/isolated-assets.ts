import { join } from "node:path";

import { isolatedExtension } from "./isolated-extension";

export const stageIsolatedAssets = async (outdir: string, checks = false) => {
  const sources = ["mac", "windows", "transport"];
  if (checks)
    sources.push("selection", "mac.check", "windows.check", "transport.check");
  for (const name of sources) {
    const build = await Bun.build({
      entrypoints: [join(import.meta.dir, `isolated-${name}.ts`)],
      format: "esm",
      minify: false,
      naming: `${name}.mjs`,
      outdir,
      target: "node",
    });
    if (!build.success)
      throw new AggregateError(build.logs, "Worker bundle failed");
  }
  await Bun.write(join(outdir, "extension.mjs"), isolatedExtension);
};
if (import.meta.main) {
  const output = Bun.argv[2];
  if (output === undefined || output === "")
    throw new Error("Missing disposable asset directory");
  await stageIsolatedAssets(output, true);
}
