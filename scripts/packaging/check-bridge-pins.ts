// The weekly look at pins (`bridge-pins-weekly.yml`): fails, naming each, when a messaging bridge in `NETWORKS` lacks its
// repository's newest release, or the PDF and picture tools (`PICTURE_PDF_SOURCES`) miss two versions of a part. Only public
// version lists are read (GitHub's API, Fedora's release-monitoring.org); raising a pin stays a reviewed change.
import { execOk } from "@life/server/src/core/proc";
import { PICTURE_PDF_SOURCES } from "@life/server/src/core/pinned";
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

/** Each part's number on release-monitoring.org. */
const MONITORED: Record<keyof typeof PICTURE_PDF_SOURCES, number> = {
  fontconfig: 827,
  freetype: 854,
  imagemagick: 328_484,
  jpeg: 1648,
  openjpeg: 2550,
  png: 1705,
  poppler: 3686,
  popplerData: 3687,
  webp: 1761,
  zlib: 5303,
};
const Versions = z.object({ stable_versions: z.array(z.string()) });

for (const [name, { version }] of Object.entries(PICTURE_PDF_SOURCES)) {
  const id = MONITORED[name as keyof typeof PICTURE_PDF_SOURCES];
  const response = await fetch(
    `https://release-monitoring.org/api/v2/versions/?project_id=${id}`,
    { signal: AbortSignal.timeout(30_000) }
  );
  const { stable_versions: newestFirst } = Versions.parse(
    await response.json()
  );
  // ImageMagick's own "7.1.2-39" is "7.1.2.39" there.
  const missed = newestFirst.indexOf(version.replace("-", "."));
  if (missed === -1 || missed > 1) {
    process.exitCode = 1;
  }
  process.stdout.write(
    `${missed === -1 || missed > 1 ? "behind" : "current"}: ${name} ${version}, newest ${newestFirst[0]}\n`
  );
}
