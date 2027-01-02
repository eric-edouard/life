import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { YAML } from "bun";
import { z } from "zod";

import { withScratchDir } from "../shared/script-cli";
import { checkAppWindow, windowOf } from "./app-window";
import { COMMIT, madeUpWindow, VERSION } from "./app-window-fixture";
import type { WindowFaults } from "./app-window-fixture";
import { checkWindowBuild } from "./catalyst";

const workflowStepSchema = z.object({
  "continue-on-error": z.boolean().optional(),
  id: z.string().optional(),
  if: z.string().optional(),
  name: z.string().optional(),
  run: z.string().optional(),
  uses: z.string().optional(),
  with: z.record(z.string(), z.unknown()).optional(),
});

const releaseWorkflowSchema = z.object({
  jobs: z.object({
    "prune-window-cache": z.object({
      if: z.string(),
      needs: z.string(),
      permissions: z.object({ actions: z.literal("write") }),
      "runs-on": z.string(),
      steps: z.array(workflowStepSchema),
    }),
    release: z.object({
      needs: z.array(z.string()),
    }),
    window: z.object({
      outputs: z.object({ saved_window_cache_key: z.string() }),
      steps: z.array(workflowStepSchema),
    }),
  }),
});

describe("the Mac app's window", () => {
  // Regression case: mac-release-without-its-window (every hosted release from 1.6 on shipped without it).
  it("refuses a finished app whose window is missing, stale, foreign or not notarized", async () => {
    const check = (faults: WindowFaults) =>
      withScratchDir("app-window-test-", async (dir) => {
        const app = join(dir, "Life.app");
        await checkAppWindow(app, {
          commit: COMMIT,
          run: await madeUpWindow(app, faults),
        });
      });
    await check({});
    const refused: [WindowFaults, RegExp][] = [
      [{ missing: true }, /missing Info\.plist/u],
      [{ stamp: "bbbbbbbbbb" }, /built from "bbbbbbbbbb"/u],
      [{ version: "1.6.0" }, /is 1\.6\.0, not 1\.6\.1/u],
      [{ team: "" }, /not signed at all/u],
      [{ team: "OTHERTEAM1" }, /failed to satisfy/u],
      [{ profile: false }, /no provisioning profile/u],
      [{ keychain: false }, /own Keychain group/u],
      [{ signer: "another certificate" }, /does not name the certificate/u],
      [{ notarized: false }, /failed to satisfy/u],
    ];
    for (const [faults, reason] of refused) {
      await expect(check(faults), JSON.stringify(faults)).rejects.toThrow(
        reason
      );
    }
  });

  it("signs only a window built from this commit, unchanged, as this version", async () => {
    await withScratchDir("app-window-test-", async (dir) => {
      const app = join(dir, "Life.app");
      const build = async (faults: WindowFaults, version = VERSION) => {
        await rm(app, { force: true, recursive: true });
        const run = await madeUpWindow(app, faults);
        await checkWindowBuild(windowOf(app), { commit: COMMIT, version }, run);
      };
      await build({});
      await expect(build({}, "1.6.2")).rejects.toThrow("not 1.6.2");
      for (const stamp of [
        `${COMMIT.slice(0, 10)}+`,
        "nogit",
        "",
        COMMIT.slice(0, 4),
      ]) {
        await expect(build({ stamp }), stamp).rejects.toThrow("built from");
      }
    });
  });

  it("caches production Mac window builds safely and prunes older entries without blocking release", async () => {
    const raw = await Bun.file(".github/workflows/release.yml").text();
    const { jobs } = releaseWorkflowSchema.parse(YAML.parse(raw));
    const steps = jobs.window.steps;

    const indexOf = (pred: (s: (typeof steps)[number]) => boolean) =>
      steps.findIndex(pred);
    const keysIdx = indexOf((s) => s.id === "keys");
    const restoreIdx = indexOf((s) => s.id === "window-cache");
    const mtimeRestoreIdx = indexOf(
      (s) => s.run?.includes("swift-cache-mtimes.ts restore") === true
    );
    const buildIdx = indexOf(
      (s) => s.run?.includes("scripts/packaging/app-window.ts") === true
    );
    const uploadIdx = indexOf(
      (s) => s.uses?.startsWith("actions/upload-artifact@") === true
    );
    const prepIdx = indexOf((s) => s.id === "prepare-window-cache");
    const saveIdx = indexOf((s) => s.id === "save-window-cache");

    expect(keysIdx).toBeGreaterThan(-1);
    expect(restoreIdx).toBeGreaterThan(keysIdx);
    expect(mtimeRestoreIdx).toBeGreaterThan(restoreIdx);
    expect(buildIdx).toBeGreaterThan(mtimeRestoreIdx);
    expect(uploadIdx).toBeGreaterThan(buildIdx);
    expect(prepIdx).toBeGreaterThan(uploadIdx);
    expect(saveIdx).toBeGreaterThan(prepIdx);

    const keysStep = steps[keysIdx];
    const restoreStep = steps[restoreIdx];
    const mtimeRestoreStep = steps[mtimeRestoreIdx];
    const prepStep = steps[prepIdx];
    const saveStep = steps[saveIdx];

    expect(keysStep?.run).toContain("xcodebuild -version");
    expect(keysStep?.run).toContain("release-mac-window-");
    expect(restoreStep?.uses).toStartWith("actions/cache/restore@");
    expect(restoreStep?.["continue-on-error"]).toBe(true);
    expect(mtimeRestoreStep?.["continue-on-error"]).toBe(true);
    expect(mtimeRestoreStep?.run).toContain(
      "--manifest .build/catalyst-cache-mtimes.json"
    );

    expect(prepStep?.if).toContain("github.ref == 'refs/heads/production'");
    expect(prepStep?.["continue-on-error"]).toBe(true);
    expect(prepStep?.run).toContain(
      "--manifest .build/catalyst-cache-mtimes.json"
    );

    expect(saveStep?.uses).toStartWith("actions/cache/save@");
    expect(saveStep?.["continue-on-error"]).toBe(true);
    expect(saveStep?.if).toContain("github.ref == 'refs/heads/production'");
    expect(saveStep?.if).toContain(
      "steps.prepare-window-cache.outcome == 'success'"
    );
    expect(saveStep?.with?.path).toBe(restoreStep?.with?.path);
    expect(jobs.window.outputs.saved_window_cache_key).toContain(
      "steps.save-window-cache.outcome == 'success'"
    );

    const prune = jobs["prune-window-cache"];
    expect(prune.needs).toBe("window");
    expect(prune.if).toContain("github.ref == 'refs/heads/production'");
    expect(prune.if).toContain("needs.window.outputs.saved_window_cache_key");
    expect(
      prune.steps.some((s) => s.uses?.startsWith("actions/checkout@") === true)
    ).toBe(false);
    expect(prune.steps[0]?.run).toContain("--ref refs/heads/production");
    expect(prune.steps[0]?.run).toContain("release-mac-window-");
    expect(jobs.release.needs).not.toContain("prune-window-cache");
  });
});
