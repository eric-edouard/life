// Phones send raw pages; the server decides what gets transcribed (docs/processing.md, "Phones
// send pages"). This is the ingest half: a source's pages kept byte for byte, idempotent by
// index; page-processing.ts labels and cuts them.

import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import { z } from "zod";

import { Hex64 } from "../shared/index";
import type { AudioStore } from "../store/index";
import {
  commitPages,
  everKeptOnlySomeVoices,
  GONE,
  heldRawPagesKey,
  ingestState,
  keepsOnlySomeVoices,
  pageObjectHeld,
  pagesKey,
  storeAudio,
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

// A page's own clock can be a little off where it is placed at last (page-labels.ts): this near a choice, both apply.
const PLACED_WITHIN_MS = 60_000;

// The files a batch becomes: as sent, or, once a choice kept only some voices, its pages of that time apart, in the holding store.
function filesOf<P extends { index: number; offset: number; length: number }>(
  sourceId: string,
  firstPage: number,
  pages: P[],
  batch: PageBatch,
  bytes: Uint8Array
) {
  const whole = pagesKey(sourceId, firstPage, batch.sha256);
  const isHeld = (page: P) => {
    const stamp = stampOf(
      batch.codec,
      batch.pages[page.index - firstPage]?.startMs ?? null,
      bytes.subarray(page.offset, page.offset + page.length)
    );
    return keepsOnlySomeVoices(
      stamp === null
        ? null
        : { end: stamp + PLACED_WITHIN_MS, start: stamp - PLACED_WITHIN_MS }
    );
  };
  const held = new Set(everKeptOnlySomeVoices() ? pages.filter(isHeld) : []);
  if (held.size === 0) {
    return {
      files: [{ bytes, key: whole, sha256: batch.sha256 }],
      pages: pages.map((p) => ({ ...p, key: whole })),
    };
  }
  const placed: (P & { key: string })[] = [];
  const files = [true, false].flatMap((isHeldFile) => {
    const own = pages.filter((p) => held.has(p) === isHeldFile);
    const [first] = own;
    if (!first) {
      return [];
    }
    const part = new Uint8Array(
      Buffer.concat(
        own.map((p) => bytes.subarray(p.offset, p.offset + p.length))
      )
    );
    const sha256 = sha256Hex(part);
    const key = (isHeldFile ? heldRawPagesKey : pagesKey)(
      sourceId,
      first.index,
      sha256
    );
    let offset = 0;
    for (const p of own) {
      placed.push({ ...p, key, offset });
      offset += p.length;
    }
    return [{ bytes: part, key, sha256 }];
  });
  return { files, pages: placed.toSorted((a, b) => a.index - b.index) };
}

// Stores a batch of raw pages from `firstPage`, contiguous; idempotent below what is stored. The
// bytes go to the audio store before the transaction, and a refused batch keeps no row.
export async function storePages(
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
  const { files, pages } = filesOf(sourceId, firstPage, sent, batch, bytes);
  const fileOf = new Map(files.map((f) => [f.key, f]));
  const { fresh, stored } = state;
  // Only an exact retry can replace a whole object. Regrouped pages use the original offsets.
  const groups = Map.groupBy(stored.values(), (row) => row.key);
  for (const [object, rows] of groups) {
    // Processed and deleted: `unstored` checked each page against its stored hash.
    if (object === GONE) {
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
  for (const file of wanted) {
    if (!(await storeAudio(audio, file.key, file.bytes, file.sha256))) {
      return "unavailable";
    }
  }
  if (!fresh.length) {
    return ingestState(db, sourceId);
  }
  let committed = false;
  try {
    const result = commitPages(db, sourceId, pages, batch, fresh.length);
    committed = result !== "unavailable" && "highestPage" in result;
    return result;
  } finally {
    for (const { key } of committed ? [] : wanted) {
      if (!pageObjectHeld(db, key)) {
        await audio.delete(key);
      }
    }
  }
}
