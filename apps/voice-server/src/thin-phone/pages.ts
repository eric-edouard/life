// Phones send raw pages; the server decides what gets transcribed (docs/processing.md, "Phones
// send pages"). This is the ingest half: a source's pages kept byte for byte, idempotent by
// index; page-processing.ts labels and cuts them.

import { clock } from "@life/server/src/core/clock";
import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import { z } from "zod";

import { Hex64, inTurn } from "../shared/index";
import type { AudioStore } from "../store/index";
import {
  commitPages,
  deleteHeldRaw,
  everKeptOnlySomeVoices,
  RAW_PAGE_GONE,
  HELD,
  heldRawPagesKey,
  ingestState,
  keepsOnlySomeVoices,
  pageObjectHeld,
  pagesKey,
  partOf,
  PLAIN,
  storeAudio,
  sweepLater,
  unstored,
  withHeldPages,
} from "../store/index";
import { stampOf } from "./page-labels";

// What the phone sends beside the bytes (`PUT /sources/{id}/pages/{firstPage}`).
export const PageBatch = z.object({
  codec: z
    .enum(["limitless", "omi"])
    .describe(
      "How the bytes read: a Limitless `StorageBufferMsg` or an Omi ring record"
    ),
  pages: z
    .array(
      z.object({
        index: z
          .int()
          .min(0)
          .describe(
            "The phone's store index: the flash life times 2^40 plus the device's own index"
          ),
        length: z.int().min(1),
        startMs: z
          .int()
          .optional()
          .describe(
            "Capture placement, epoch ms: when a Limitless page opened, by the phone's record of setting the Pendant's clock (left out, the page's own clock places it); left out for an Omi record (the server places it from its stamp)"
          ),
      })
    )
    .min(1)
    .max(500),
  sha256: Hex64.describe("Of the `pages` part, whole"),
});
type PageBatch = z.infer<typeof PageBatch>;

// A page may play this much before its stamp (page-rules.ts `follow`), and any time after it: audio that outruns a slow or
// stuck clock is placed back to back. So every choice from its stamp on may apply to it.
const PLACED_BEFORE_MS = 60_000;

type StoredPages = Map<number, { key: string; offset: number }>;

// The files a batch becomes. As sent, while all of it goes to AUDIO_DIR. Once a choice kept only some voices, each new page
// that may be of that time goes to the holding store, a stored page stays in its own file, and one whose bytes were deleted
// goes in none.
function filesOf<P extends { index: number; offset: number; length: number }>(
  sourceId: string,
  pages: P[],
  { lost, stored }: { lost: Set<number>; stored: StoredPages },
  batch: PageBatch,
  bytes: Uint8Array
) {
  const firstPage = pages[0]?.index ?? 0;
  const whole = pagesKey(sourceId, firstPage, batch.sha256);
  const asSent = {
    files: [{ bytes, key: whole, sha256: batch.sha256 }],
    pages: pages.map((p) => ({ ...p, key: whole })),
  };
  if (!everKeptOnlySomeVoices()) {
    return asSent;
  }
  const receivedAt = clock();
  const isHeld = ({ index, length, offset }: P) => {
    const startMs = batch.pages[index - firstPage]?.startMs;
    const stamp = stampOf(
      {
        codec: batch.codec,
        receivedAt,
        startAt: startMs === undefined ? null : new Date(startMs),
      },
      bytes.subarray(offset, offset + length)
    );
    return keepsOnlySomeVoices(
      stamp === null
        ? null
        : { end: Number.POSITIVE_INFINITY, start: stamp - PLACED_BEFORE_MS }
    );
  };
  // Each page's file: the one it is stored in, or the new one of its kind.
  const byFile = Map.groupBy(
    pages,
    (p) =>
      stored.get(p.index)?.key ??
      // One lost from the holding store goes back there, whatever is said of its time now.
      (lost.has(p.index) || isHeld(p) ? HELD : PLAIN)
  );
  if ([...byFile.keys()].every((file) => file.startsWith(PLAIN))) {
    return asSent;
  }
  const parts = [...byFile].map(([file, own]) => {
    if (file === RAW_PAGE_GONE) {
      return {
        files: [],
        pages: own.map((p) => ({ ...p, key: RAW_PAGE_GONE })),
      };
    }
    const part = partOf(own, (p) =>
      bytes.subarray(p.offset, p.offset + p.length)
    );
    const key = (file.startsWith(HELD) ? heldRawPagesKey : pagesKey)(
      sourceId,
      own[0]?.index ?? firstPage,
      part.sha256
    );
    if (file === HELD || file === PLAIN || file === key) {
      return {
        files: [{ bytes: part.bytes, key, sha256: part.sha256 }],
        pages: part.pages.map((p) => ({ ...p, key })),
      };
    }
    // Stored in another grouping: that file stays as it is.
    return { files: [], pages: own.map((p) => ({ ...p, key: file })) };
  });
  return {
    files: parts.flatMap((p) => p.files),
    pages: parts.flatMap((p) => p.pages).toSorted((a, b) => a.index - b.index),
  };
}

// Files no page's row names: a write or the commit failed, or held pages were let go while their file was written again.
async function dropUnnamed(
  db: Db,
  audio: AudioStore,
  files: { key: string }[],
  hasStrays: boolean
) {
  for (const { key } of files) {
    if (key.startsWith(HELD)) {
      await deleteHeldRaw(db, audio, key);
    } else if (hasStrays && !pageObjectHeld(db, key)) {
      await audio.delete(key);
    }
  }
}

async function admitPages(
  db: Db,
  audioStore: AudioStore,
  sourceId: string,
  firstPage: number,
  batch: PageBatch,
  bytes: Uint8Array
): Promise<
  | ReturnType<typeof ingestState>
  | { conflict: number }
  | "unavailable"
  | { invalid: string }
> {
  if (sha256Hex(bytes) !== batch.sha256) {
    return { invalid: "pages do not match sha256" };
  }
  if (batch.pages.some((p, i) => p.index !== firstPage + i)) {
    return { invalid: "pages must be contiguous from firstPage" };
  }
  let offset = 0;
  const sent = batch.pages.map((p) => {
    const page = {
      ...p,
      offset,
      sha256: sha256Hex(bytes.subarray(offset, offset + p.length)),
    };
    offset += p.length;
    return page;
  });
  if (offset !== bytes.length) {
    return { invalid: "page lengths do not add up to the bytes sent" };
  }
  const audio = withHeldPages(db, audioStore);
  const state = unstored(db, sourceId, sent);
  if (state.conflict !== undefined) {
    return state;
  }
  const { fresh, stored } = state;
  const { files, pages } = filesOf(sourceId, sent, state, batch, bytes);
  const fileOf = new Map(files.map((f) => [f.key, f]));
  // Only an exact retry can replace a whole object. Regrouped pages use the original offsets.
  const groups = Map.groupBy(stored.values(), (row) => row.key);
  for (const [object, rows] of groups) {
    // Processed and deleted: `unstored` checked each page against its stored hash.
    if (object === RAW_PAGE_GONE) {
      continue;
    }
    const held =
      fileOf.get(object)?.bytes ?? (await audio.get(object).catch(() => null));
    if (
      !held ||
      rows.some(
        (row) =>
          sha256Hex(held.subarray(row.offset, row.offset + row.length)) !==
          row.sha256
      )
    ) {
      return "unavailable";
    }
  }
  const isFresh = new Set(fresh.map((p) => p.index));
  const wanted = files.filter(
    ({ key }) =>
      groups.has(key) ||
      pages.some((p) => p.key === key && isFresh.has(p.index))
  );
  // Whether files nothing names may be left in AUDIO_DIR: only a commit that failed leaves any.
  let hasStrays = false;
  try {
    for (const file of wanted) {
      if (!(await storeAudio(audio, file.key, file.bytes, file.sha256))) {
        if (file.key.startsWith(HELD)) {
          sweepLater(db);
        }
        return "unavailable";
      }
    }
    if (!fresh.length) {
      return ingestState(db, sourceId);
    }
    hasStrays = true;
    const result = commitPages(db, sourceId, pages, batch, fresh.length);
    hasStrays = result === "unavailable" || !("highestPage" in result);
    return result;
  } finally {
    await dropUnnamed(db, audio, wanted, hasStrays);
  }
}

// Stores a batch of raw pages from `firstPage`, contiguous; idempotent below what is stored. The
// bytes go to the audio store before the transaction, and a refused batch keeps no row.
// Once a choice kept only some voices, a source's come in one by one, as fragments do (cutter.ts `storeFragment`).
export const storePages = (
  ...upload: Parameters<typeof admitPages>
): ReturnType<typeof admitPages> =>
  everKeptOnlySomeVoices()
    ? inTurn(`pages ${upload[2]}`, () => admitPages(...upload))
    : admitPages(...upload);
