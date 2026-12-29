import { describe, expect, it } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";

import { withScratchDir } from "../shared/script-cli";
import { checkAppWindow, windowOf } from "./app-window";
import { COMMIT, madeUpWindow, VERSION } from "./app-window-fixture";
import type { WindowFaults } from "./app-window-fixture";
import { checkWindowBuild } from "./catalyst";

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
});
