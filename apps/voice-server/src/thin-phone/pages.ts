// Phones send raw pages; the server decides what gets transcribed (docs/processing.md, "Phones
// send pages"). This is the ingest half: a source's pages kept byte for byte, idempotent by
// index; page-processing.ts labels and cuts them.

import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import { isComputer } from "@voice/db/schema";
import { z } from "zod";

import { Hex64 } from "../shared/index";
import type { AudioStore } from "../store/index";
import {
  commitPages,
  ingestState,
  pageObjectHeld,
  pagesKey,
  storeAudio,
  unstored,
} from "../store/index";

// What the phone sends beside the bytes (`PUT /sources/{id}/pages/{firstPage}`).
export const PageBatch = z.object({
  codec: z
    .enum(["computer", "limitless", "omi"])
    .describe(
      "How the bytes read: a Limitless `StorageBufferMsg`, an Omi ring record, or a computer's 20 ms mono Opus packets, each after its length (two bytes, big-endian). A `computer:` source takes `computer` alone, and no other source does"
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
            "Capture placement, epoch ms: where a computer's page plays, required there; when a Limitless page opened, by the phone's record of setting the Pendant's clock (left out, the page's own clock places it); left out for an Omi record (the server places it from its stamp)"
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
  if (isComputer(sourceId) !== (batch.codec === "computer")) {
    return { invalid: "a computer's source takes the computer codec alone" };
  }
  if (
    batch.codec === "computer" &&
    batch.pages.some((p) => p.startMs === undefined)
  ) {
    return { invalid: "a computer's page needs its startMs" };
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
  const state = unstored(db, sourceId, pages);
  if (state.conflict !== undefined) {
    return state;
  }
  const key = pagesKey(sourceId, firstPage, batch.sha256);
  const { fresh, stored } = state;
  // Only an exact retry can replace a whole object. Regrouped pages use the original offsets.
  const groups = Map.groupBy(stored.values(), (row) => row.key);
  for (const [object, rows] of groups) {
    const held =
      object === key ? bytes : await audio.get(object).catch(() => null);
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
  if (
    (fresh.length || groups.has(key)) &&
    !(await storeAudio(audio, key, bytes, batch.sha256))
  ) {
    return "unavailable";
  }
  if (!fresh.length) {
    return ingestState(db, sourceId);
  }
  let committed = false;
  try {
    const result = commitPages(db, sourceId, pages, batch, key, fresh.length);
    committed = result !== "unavailable" && "highestPage" in result;
    return result;
  } finally {
    if (!committed && !pageObjectHeld(db, key)) {
      await audio.delete(key);
    }
  }
}
