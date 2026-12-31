import { statSync } from "node:fs";

import { oneAtATimePer } from "../../core/lock";
import { LOCAL_FILES_ONLY } from "../../core/platform";
import { binaryPathOf, exec } from "../../core/proc";

// What a chat page says of a media file beside its bytes: a photo's or video's size as shown (its rotation applied), a
// video's or voice note's length. Read off the file itself, so every network and every stored message has them.

export interface MediaFacts {
  durationMs?: number;
  height?: number;
  width?: number;
}

/** A page waits this long at most for one file. */
const PROBE_MS = 3000;
const DURATION = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/;
const FRAME = /Stream #.*Video:.*?[ ,](\d{2,5})x(\d{2,5})\b/;
/** A sample aspect ratio other than 1:1: the frame is shown wider or narrower than it is stored. */
const PIXEL_RATIO = /\bSAR (\d+):(\d+)/;
const ROTATION = /rotation of (-?\d+(?:\.\d+)?) degrees/;

/** What ffmpeg says of the one file it opens (its `-i` report on stderr). Pure. */
export function parseMediaFacts(report: string): MediaFacts {
  const [, h, m, s] = DURATION.exec(report) ?? [];
  const durationMs =
    s !== undefined
      ? Math.round((Number(h) * 3600 + Number(m) * 60 + Number(s)) * 1000)
      : 0;
  const frame = FRAME.exec(report);
  const [, across, down] = PIXEL_RATIO.exec(report) ?? [];
  const isStretched = Number(across) > 0 && Number(down) > 0;
  const width = Math.round(
    Number(frame?.[1]) * (isStretched ? Number(across) / Number(down) : 1)
  );
  const height = Number(frame?.[2]);
  const isTurned =
    Math.abs(Math.round(Number(ROTATION.exec(report)?.[1] ?? 0))) % 180 === 90;
  return {
    ...(durationMs > 0 ? { durationMs } : {}),
    ...(frame !== null
      ? {
          height: isTurned ? width : height,
          width: isTurned ? height : width,
        }
      : {}),
  };
}

async function probe(
  path: string,
  mime: string,
  ffmpeg: string,
  timeout: number
): Promise<MediaFacts> {
  if (mime.startsWith("image/")) {
    const { format, height, width } = await new Bun.Image(path).metadata();
    // Bun reads HEIC dimensions before applying `irot` rotation (same as `readKeptPictureSize`).
    return format === "heic" ? {} : { height, width };
  }
  // With no output named, ffmpeg reports the input and exits 1: its report is the answer.
  const said = await exec(
    [ffmpeg, "-hide_banner", ...LOCAL_FILES_ONLY, "-i", path],
    {
      timeout,
    }
  );
  return said.killed === null ? parseMediaFacts(said.stderr) : {};
}

/**
 * Each file's facts by its path and stamp, read once, a file that failed or took too long included: it says nothing until
 * Life restarts. ponytail: never evicted, a few numbers per file seen; an LRU if it ever shows.
 */
const known = new Map<string, Promise<MediaFacts>>();

/** At most this many files are read at once, over every page. */
const AT_ONCE = 4;
const inLane = oneAtATimePer();

/** A photo's, video's or voice note's facts; none for any other file, one not on this Mac or one that can't be read. */
export function readMediaFacts(
  { mime, path }: { mime: string; path?: string },
  ffmpeg = binaryPathOf("ffmpeg"),
  timeout = PROBE_MS
): Promise<MediaFacts> {
  if (path === undefined || !/^(?:audio|image|video)\//.test(mime)) {
    return Promise.resolve({});
  }
  const stat = statSync(path, { throwIfNoEntry: false });
  if (stat === undefined) {
    return Promise.resolve({});
  }
  const key = `${path}|${stat.mtimeMs}|${stat.size}`;
  const kept = known.get(key);
  if (kept) {
    return kept;
  }
  const facts = inLane(String(known.size % AT_ONCE), () =>
    probe(path, mime, ffmpeg, timeout)
  ).catch(() => ({}));
  known.set(key, facts);
  return facts;
}
