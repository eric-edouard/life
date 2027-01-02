import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { log } from "../../core/log";
import { dayStart, zoneAt } from "../../memory/time/zone-store";
import { toJpeg } from "../../memory/units/message-files";
import { SOURCES } from "../../memory/units/sources";
import { DESCRIBER_MODEL, startDescriber } from "../../models/describer";
import { promptText } from "../../models/prompt-parts";
import type { PhotoDescriptionRow } from "../../sources/shared/contract";

// A pass of the photo descriptions (`watch-jobs.ts` runs one every 10 minutes while the `describePhotos` setting is on): the newest
// photos with no description taken from its day on, the model started only when one has an image to read and stopped after. The rows of
// the store are the queue, so a pass keeps no state.

/** About 8 minutes of the model at 8 s a photo. */
const PER_PASS = 60;
/** The long side, in pixels, of the image the model reads: Photos' own preview's. */
const IMAGE_PX = 1024;
const ERROR_MAX = 200;

export async function describePhotos(
  from: string,
  o: {
    descriptions?: string;
    library?: string;
    prompt?: string;
    since?: Date;
    start?: typeof startDescriber;
  } = {}
) {
  const photos = SOURCES.find((s) => s.photos)?.photos;
  if (!photos) {
    return;
  }
  const {
    descriptions = photos.descriptionsPath,
    library = photos.libraryDir,
    prompt: explicitPrompt,
    since: explicitSince,
    start = startDescriber,
  } = o;
  const since = explicitSince ?? dayStart(from, zoneAt(`${from}T12:00:00Z`));
  const waiting = photos.waiting(PER_PASS, since, library, descriptions);
  if (waiting.length === 0) {
    return;
  }
  const started = performance.now();
  const tmp = await mkdtemp(join(tmpdir(), "life-photos-"));
  const rows: PhotoDescriptionRow[] = [];
  const count = (outcome: PhotoDescriptionRow["outcome"]) =>
    rows.filter((r) => r.outcome === outcome).length;
  try {
    const images = new Map<
      string,
      { cloudGuid?: string; fingerprint?: string; image: string }
    >();
    for (const w of waiting) {
      const identity = {
        ...(w.cloudGuid !== undefined ? { cloudGuid: w.cloudGuid } : {}),
        ...(w.fingerprint !== undefined ? { fingerprint: w.fingerprint } : {}),
      };
      const image = await readPhotoImage(w, join(tmp, `${w.uuid}.jpg`));
      if (image !== undefined && image !== "") {
        images.set(w.uuid, { ...identity, image });
      } else {
        rows.push({
          ...identity,
          model: DESCRIBER_MODEL,
          outcome: "no-image",
          uuid: w.uuid,
        });
      }
    }
    if (images.size > 0) {
      const prompt = (
        explicitPrompt ?? promptText(photos.descriptionPrompt)
      ).trim();
      const describer = await start();
      try {
        for (const [uuid, { cloudGuid, fingerprint, image }] of images) {
          const identity = {
            ...(cloudGuid !== undefined ? { cloudGuid } : {}),
            ...(fingerprint !== undefined ? { fingerprint } : {}),
          };
          rows.push(
            await describer
              .describe(await Bun.file(image).bytes(), prompt)
              .then(
                (text): PhotoDescriptionRow => ({
                  ...identity,
                  model: DESCRIBER_MODEL,
                  outcome: "described",
                  text,
                  uuid,
                }),
                (e: unknown): PhotoDescriptionRow => ({
                  ...identity,
                  error: (e instanceof Error ? e.message : String(e)).slice(
                    0,
                    ERROR_MAX
                  ),
                  model: DESCRIBER_MODEL,
                  outcome: "failed",
                  uuid,
                })
              )
          );
        }
      } finally {
        await describer.stop();
      }
    }
  } finally {
    photos.writeDescriptions(rows, descriptions);
    await rm(tmp, { force: true, recursive: true });
    log("photos.describe", {
      described: count("described"),
      failed: count("failed"),
      ms: Math.round(performance.now() - started),
      noImage: count("no-image"),
    });
  }
}

/** The image the model reads: Photos' preview as it is, else the original as a JPEG at `jpeg`; none when Photos holds neither here. */
export async function readPhotoImage(
  w: { original?: string; preview?: string },
  jpeg: string
) {
  if (w.preview !== undefined && w.preview !== "") {
    return w.preview;
  }
  return w.original !== undefined &&
    w.original !== "" &&
    (await toJpeg(w.original, jpeg, IMAGE_PX))
    ? jpeg
    : undefined;
}
