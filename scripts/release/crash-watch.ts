// tools/release-main.sh's crash watch: which iPhone crashes and hangs need a repair now. Reads the voice archive only
// through `diagnostics:recent --json` (read-only) and the build main delivers from the install page's build.json, and
// prints one JSON line per signature to repair. Only signatures, counts, ids and builds: never a word he said.
import { join } from "node:path";

import { execOk } from "@life/server/src/core/proc";
import { z } from "zod";

import { readInstalledPhoneOffer } from "./ota-feeds";
import { VOICE_SUPPORT_DIR } from "./ota-signing";
import { releaseOutputDir } from "./release-output";

/** One signature's group, as `diagnostics:recent --json` prints it. */
export interface DiagnosticGroup {
  builds: string[];
  count: number;
  ids: string[];
  kinds: string[];
  signature: string;
}

export interface CrashToRepair {
  build: string;
  count: number;
  ids: string[];
  /** The signature less the app's own offsets: the same crash on the next build keeps it. */
  key: string;
  reason: "new" | "spike";
  signature: string;
}

// Three of one crash in an hour on one phone is a crash he keeps hitting, not a one-off. The worst known background crash
// ran about once an hour (67 badAccess in 60 h, 17-19 Dec 2026), so three still flags it when it gets worse.
export const SPIKE_PER_HOUR = 3;
/** History that decides whether a signature is new: a crash seen on an earlier build in this window is not. */
export const HISTORY_DAYS = 14;
const MAX_IDS = 10;

// The app's frames ("Life+0x1095c", or "?+0x…" when MetricKit leaves the binary out) move with every build
// (signatureOf); system frames don't. So "new" means a new cause or system frames: a new crash inside the app's own
// code under a known cause only shows as a spike.
export const keyOf = (signature: string) =>
  signature.replaceAll(/(?<binary>\blife\w*|\?)\+0x[0-9a-f]+/giu, "$<binary>");

/**
 * The crash and hang signatures to repair on `build`: seen in `lastHour` on that build, and either new (never on any other
 * build in `history`) or a spike (at least SPIKE_PER_HOUR in the hour). `lastHour`'s count spans every build in the hour.
 */
export const crashesToRepair = (
  build: string,
  history: DiagnosticGroup[],
  lastHour: DiagnosticGroup[]
): CrashToRepair[] => {
  const isOnBuild = (b: string) => b.endsWith(`(${build})`);
  const hits = lastHour.filter(
    (g) =>
      g.kinds.some((k) => k === "crash" || k === "hang") &&
      g.builds.some(isOnBuild)
  );
  return [...Map.groupBy(hits, (g) => keyOf(g.signature))].flatMap(
    ([key, groups]) => {
      const count = groups.reduce((sum, g) => sum + g.count, 0);
      const isNew = history
        .filter((g) => keyOf(g.signature) === key)
        .every((g) => g.builds.every(isOnBuild));
      if (!isNew && count < SPIKE_PER_HOUR) {
        return [];
      }
      return [
        {
          build,
          count,
          ids: groups.flatMap((g) => g.ids).slice(0, MAX_IDS),
          key,
          reason: isNew ? "new" : "spike",
          signature: groups[0]?.signature ?? key,
        },
      ];
    }
  );
};

const readGroups = async (days: number): Promise<DiagnosticGroup[]> => {
  const out = await execOk(
    ["bun", "scripts/diagnostics-recent.ts", String(days), "--json"],
    {
      cwd: join(import.meta.dir, "../../apps/voice-server"),
      env: {
        ...process.env,
        DATABASE_PATH: join(VOICE_SUPPORT_DIR, "archive.sqlite"),
      },
      timeout: 60_000,
    }
  );
  const DiagnosticGroups = z.object({
    groups: z.array(
      z.object({
        builds: z.array(z.string()),
        count: z.number(),
        ids: z.array(z.string()),
        kinds: z.array(z.string()),
        signature: z.string(),
      })
    ),
  });
  return DiagnosticGroups.parse(JSON.parse(out)).groups;
};

if (import.meta.main) {
  const { latest } = await readInstalledPhoneOffer(releaseOutputDir("ota"));
  const build = latest?.build;
  if (build !== undefined && build !== "") {
    const [history, lastHour] = await Promise.all([
      readGroups(HISTORY_DAYS),
      readGroups(1 / 24),
    ]);
    for (const crash of crashesToRepair(build, history, lastHour)) {
      process.stdout.write(`${JSON.stringify(crash)}\n`);
    }
  }
}
