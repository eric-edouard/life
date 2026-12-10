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
    start = startDescriber,
  } = o;
  const since = dayStart(from, zoneAt(`${from}T12:00:00Z`));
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
    const images = new Map<string, string>();
    for (const w of waiting) {
      // biome-ignore lint/performance/noAwaitInLoops: one conversion at a time
      const image = await readPhotoImage(w, join(tmp, `${w.uuid}.jpg`));
      if (image) {
        images.set(w.uuid, image);
      } else {
        rows.push({
          model: DESCRIBER_MODEL,
          outcome: "no-image",
          uuid: w.uuid,
        });
      }
    }
    if (images.size > 0) {
      const prompt = promptText(photos.descriptionPrompt).trim();
      const describer = await start();
      try {
        for (const [uuid, image] of images) {
          rows.push(
            // biome-ignore lint/performance/noAwaitInLoops: the model reads one photo at a time
            await describer
              .describe(await Bun.file(image).bytes(), prompt)
              .then(
                (text): PhotoDescriptionRow => ({
                  model: DESCRIBER_MODEL,
                  outcome: "described",
                  text,
                  uuid,
                }),
                (e: Error): PhotoDescriptionRow => ({
                  error: e.message.slice(0, ERROR_MAX),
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
  if (w.preview) {
    return w.preview;
  }
  return w.original && (await toJpeg(w.original, jpeg, IMAGE_PX))
    ? jpeg
    : undefined;
}
