import { copyFile, readdir, rm } from "node:fs/promises";
import { basename, join } from "node:path";

import { MIN } from "@life/server/src/core/clock";
import { execOk } from "@life/server/src/core/proc";

import { withScratchDir } from "../shared/script-cli";

const ROOT = join(import.meta.dir, "../..");
/** One takes 2 minutes on a fast Mac. */
const TIME_LIMIT = 15 * MIN;

/**
 * Adds to the feed in `updates` a download of only what changed since `previousZip`'s version, signed with the same key,
 * and gives its name. Sparkle takes it on that exact version, and the whole package on any other or when it fails. A
 * release never waits for one or fails without it: the feed then stays as it was, with the whole package alone.
 */
export async function addMacDelta(
  feed: {
    previousZip: string;
    signingKey: string;
    updates: string;
    urlPrefix: string;
    zip: string;
  },
  run: typeof execOk = execOk
) {
  try {
    return await withScratchDir("life-mac-delta-", async (dir) => {
      for (const zip of [feed.previousZip, feed.zip]) {
        await copyFile(zip, join(dir, basename(zip)));
      }
      const said = await run(
        [
          join(ROOT, "apps", "mac", "Frameworks", "bin", "generate_appcast"),
          ...["--download-url-prefix", feed.urlPrefix],
          ...["--maximum-versions", "1", "--maximum-deltas", "1"],
          ...["--ed-key-file", "-"],
          dir,
        ],
        { group: true, stdin: feed.signingKey, timeout: TIME_LIMIT }
      );
      const files = await readdir(dir);
      const delta = files.find((name) => name.endsWith(".delta"));
      if (delta === undefined) {
        throw new Error(said);
      }
      // The feed last: it never names a file that isn't beside it.
      await copyFile(join(dir, delta), join(feed.updates, delta));
      await copyFile(
        join(dir, "appcast.xml"),
        join(feed.updates, "appcast.xml")
      );
      return delta;
    });
  } catch (error) {
    for (const name of await readdir(feed.updates)) {
      if (name.endsWith(".delta")) {
        await rm(join(feed.updates, name));
      }
    }
    process.stdout.write(
      `no small download, the whole package alone: ${error instanceof Error ? error.message : String(error)}\n`
    );
    return undefined;
  }
}
