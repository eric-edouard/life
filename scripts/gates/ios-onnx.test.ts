import { expect, test } from "bun:test";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import project from "../../apps/ios/project.yml";
import { execSyncResult } from "../shared/script-cli";
import { testWorkspace } from "../shared/test-workspace";

test("the iPhone build removes only the ONNX stub, only for a static product", () => {
  using ws = testWorkspace();
  const phases: { name: string; script: string }[] =
    project.targetTemplates.LifeApp.postBuildScripts;
  const phase = phases.find(
    (step) => step.name === "Omit the static ONNX runtime stub"
  );
  expect(phase).toBeDefined();
  const frameworks = "Life.app/Frameworks";
  const product = path.join(ws.path, "onnxruntime.framework", "onnxruntime");
  const embedded = path.join(ws.path, frameworks, "onnxruntime.framework");
  const other = path.join(ws.path, frameworks, "MacLink.framework");
  const run = (platform = "iphoneos") =>
    execSyncResult(["sh", "-c", phase?.script ?? "exit 1"], {
      env: {
        BUILT_PRODUCTS_DIR: ws.path,
        FRAMEWORKS_FOLDER_PATH: frameworks,
        PATH: "/usr/bin:/bin",
        PLATFORM_NAME: platform,
        TARGET_BUILD_DIR: ws.path,
      },
      timeout: 5000,
    });
  mkdirSync(path.join(ws.path, "onnxruntime.framework"));
  mkdirSync(other, { recursive: true });
  expect(run().code).toBe(0);
  mkdirSync(embedded);
  writeFileSync(path.join(embedded, "onnxruntime"), "stub");
  writeFileSync(product, "not an archive");
  expect(run().code).toBe(1);
  expect(existsSync(embedded)).toBe(true);
  writeFileSync(product, "!<arch>\n");
  expect(run("iphonesimulator").code).toBe(0);
  expect(existsSync(embedded)).toBe(true);
  const result = run();
  expect(result.code, result.stderr).toBe(0);
  expect(existsSync(embedded)).toBe(false);
  expect(existsSync(product)).toBe(true);
  expect(existsSync(other)).toBe(true);
});
