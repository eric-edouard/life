// Run only on an isolated test host. Supply an absolute path to a synthetic
// browser installation. No existing profile or site can be selected.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const browser = process.argv[2];
if (!browser || !isAbsolute(browser))
  throw Error("Provide an absolute path to a test browser");
const cwd = mkdtempSync(join(tmpdir(), "life-stagehand-"));
try {
  for (const [source, name] of [
    ["./isolated.mjs", "isolated.mjs"],
    ["./setup.mjs", "setup.mjs"],
    [
      "../../../apps/server/src/host/platform/browser-pipe.ts",
      "browser-pipe.ts",
    ],
  ])
    copyFileSync(new URL(source, import.meta.url), join(cwd, name));
  writeFileSync(
    join(cwd, "package.json"),
    JSON.stringify({ private: true, type: "module" })
  );
  const options = { cwd, stdio: "inherit", timeout: 120000 };
  const dependencies = [
    "install",
    "--ignore-scripts",
    "--no-audit",
    "--no-fund",
    "@browserbasehq/stagehand@4.5.0",
    "ws@8.23.4",
    "zod@4.6.5",
  ];
  if (process.platform === "win32") {
    execFileSync("cmd.exe", ["/d", "/c", "npm.cmd", ...dependencies], options);
  } else {
    execFileSync("npm", dependencies, options);
  }
  const root = fileURLToPath(new URL("../../../", import.meta.url));
  const catalog = execFileSync(
    "bun",
    [
      "-e",
      'import {SETUP_CATALOG} from "./apps/server/src/wire/settings/mac-step-catalog"; console.log("export default "+JSON.stringify(SETUP_CATALOG))',
    ],
    { cwd: root, timeout: 10000 }
  );
  writeFileSync(join(cwd, "catalog.js"), catalog);
  execFileSync(process.execPath, ["isolated.mjs", browser, root], {
    ...options,
    timeout: 65000,
  });
} finally {
  rmSync(cwd, { recursive: true, force: true, maxRetries: 5 });
}
