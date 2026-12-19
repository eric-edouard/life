// Phones send raw pages; the server decides what gets transcribed (docs/processing.md, "Phones
// send pages"). This is the ingest half: a source's pages kept byte for byte, idempotent by
// index; page-processing.ts labels and cuts them.

import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import { z } from "zod";

import { Hex64 } from "../shared/index";
import type { AudioStore, ingestState } from "../store/index";
import {
  commitPages,
  pageObjectHeld,
  pagesKey,
  storeAudio,
  unstored,
} from "../store/index";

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
            "Capture placement, epoch ms; left out for an Omi record (the server places it from its stamp)"
          ),
      })
    )
    .min(1)
    .max(500),
  sha256: Hex64.describe("Of the `pages` part, whole"),
});
type PageBatch = z.infer<typeof PageBatch>;

// Stores a batch of raw pages from `firstPage`, contiguous; idempotent below what is stored. The
// bytes go to the audio store before the transaction, and a refused batch keeps no row.
export async function storePages(
  db: Db,
  audio: AudioStore,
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
  const pages = batch.pages.map((p) => {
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
  const fresh = unstored(db, sourceId, pages);
  if ("conflict" in fresh) {
    return fresh;
  }
  const key = pagesKey(sourceId, firstPage, batch.sha256);
  if (fresh.length > 0 && !(await storeAudio(audio, key, bytes))) {
    return "unavailable";
  }
  // Recheck under the writer; discard only objects no committed page owns.
  try {
    const stored = commitPages(db, sourceId, pages, batch, key);
    if (fresh.length > 0 && "conflict" in stored && !pageObjectHeld(db, key)) {
      await audio.delete(key);
    }
    return stored;
  } catch (error) {
    if (fresh.length > 0 && !pageObjectHeld(db, key)) {
      await audio.delete(key);
    }
    throw error;
  }
}
