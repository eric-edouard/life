import { join } from "node:path";

import { z } from "zod";

import { HOUR, SECOND } from "../../core/clock";
import { readJson, writeJson } from "../../core/files";
import { log } from "../../core/log";
import { errorOf } from "../../core/log-line";

const ANDROID_FILE =
  "https://github.com/eric-edouard/life/releases/latest/download/Life.apk";
const FILE =
  /^https:\/\/github\.com\/eric-edouard\/life\/releases\/download\/v(\d+\.\d+\.\d+)\/Life\.apk$/u;
/** How many releases that shipped the host alone it looks back past. */
const MAX_STEPS = 20;
const Cache = z.strictObject({
  checked: z.number().int(),
  version: z
    .string()
    .regex(/^\d+\.\d+\.\d+$/u)
    .optional(),
});

/** Where GitHub sends a request for the file at `url`; undefined when there is none. The file itself is never read. */
export type FileLink = (url: string) => Promise<string | undefined>;

// Privacy: GitHub sees the host IP, this fixed public address and releases' own addresses only. Disable with updateChecks.
const readLink: FileLink = async (url) => {
  const response = await fetch(url, {
    credentials: "omit",
    method: "HEAD",
    redirect: "manual",
    signal: AbortSignal.timeout(5 * SECOND),
  });
  if (response.status === 404) return undefined;
  const link = response.headers.get("location");
  if (response.status !== 302 || link === null) {
    throw new Error(`GitHub answered ${response.status}`);
  }
  return link;
};

/**
 * The version of the newest Android app, only once its file is there. A release that ships the host alone carries the
 * earlier file beside a marker (`release-assets.ts`): the app is then the first release's before it that has no marker.
 */
async function readVersion(link: FileLink) {
  const file = await link(ANDROID_FILE);
  const newest = file === undefined ? undefined : FILE.exec(file)?.[1];
  if (file === undefined || newest === undefined) return undefined;
  if ((await link(`${file}.unchanged`)) === undefined) {
    return (await link(file)) === undefined ? undefined : newest;
  }
  // shortcut: never looks into an earlier major version; when a release that ships the host alone opens one.
  const [major, minor = 0] = newest.split(".").map(Number);
  for (let step = 1; step <= Math.min(MAX_STEPS, minor); step += 1) {
    const version = `${major}.${minor - step}.0`;
    const earlier = file.replace(`/v${newest}/`, `/v${version}/`);
    if (
      (await link(`${earlier}.unchanged`)) === undefined &&
      (await link(earlier)) !== undefined
    ) {
      return version;
    }
  }
  return undefined;
}

/** Never holds the phone's read open for GitHub: the next one picks up the result. A failed check keeps the last answer. */
export function androidVersion(
  dir: string,
  now: number,
  link: FileLink = readLink
): string | undefined {
  const file = join(dir, "android-version.json");
  try {
    const cache = Cache.safeParse(readJson(file)).data;
    if (!cache || now - cache.checked >= HOUR) {
      writeJson(file, { checked: now, version: cache?.version });
      void readVersion(link)
        .then((version) => {
          writeJson(file, { checked: now, version });
        })
        .catch((error: unknown) => {
          log("run.error", {
            ...errorOf(error),
            step: "status.android-version",
          });
        });
    }
    return cache?.version;
  } catch {
    return undefined;
  }
}
