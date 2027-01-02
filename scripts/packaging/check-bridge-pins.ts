// The weekly look at the messaging bridges' pins (`bridge-pins-weekly.yml`): fails, naming each, when a bridge in
// `NETWORKS` lacks its repository's newest release. Only GitHub's public API is read; raising a pin stays a reviewed change.
import { execOk } from "@life/server/src/core/proc";
import { NETWORKS } from "@life/server/src/sources/shared/networks";
import { z } from "zod";

const Release = z.object({ published_at: z.string(), tag_name: z.string() });
const Comparison = z.object({ ahead_by: z.int() });

const readGitHub = async <T>(path: string, shape: z.ZodType<T>): Promise<T> =>
  shape.parse(
    JSON.parse(
      await execOk(["gh", "api", `repos/${path}`], { timeout: 30_000 })
    )
  );

// Instagram and Messenger share one bridge.
const pins = new Map(
  NETWORKS.map(({ ref, repo }) => [`${repo}@${ref}`, { ref, repo }])
);
for (const { ref, repo } of pins.values()) {
  const latest = await readGitHub(`${repo}/releases/latest`, Release);
  // Compared by commits, since a pin may be a commit between two releases.
  const { ahead_by: missing } = await readGitHub(
    `${repo}/compare/${ref}...${latest.tag_name}`,
    Comparison
  );
  const day = latest.published_at.slice(0, 10);
  if (missing > 0) {
    process.exitCode = 1;
  }
  process.stdout.write(
    missing > 0
      ? `behind: ${repo} is pinned at ${ref}, ${missing} commits short of ${latest.tag_name} (${day})\n`
      : `current: ${repo} has ${latest.tag_name} (${day})\n`
  );
}
