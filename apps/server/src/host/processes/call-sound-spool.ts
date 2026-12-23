import {
  closeSync,
  fsyncSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { readJson, writeJson } from "../../core/files";

// The calls heard on this computer that the voice server doesn't hold yet (`call-sound.ts`): one file a page, named by
// its index and when it plays, deleted only once the voice server answered that it has it. The index goes up by one
// for each page kept, across restarts: the voice server reads a hole as audio still to come.

/** What may wait here, about four days of calls. Full, it takes no new page and keeps every old one. */
const SPOOL_BYTES = 1024 ** 3;
/** The pages one upload takes (the contract's `PageBatch`). */
const BATCH_PAGES = 500;
const PAGE = /^(\d{12})-(\d+)$/;

/** Which source this computer is, and the first index the voice server has not confirmed. */
const Sent = z
  .object({
    next: z.number().int().min(0),
    source: z.string().regex(/^computer:[\w-]+$/),
  })
  .strict();

interface SpooledPage {
  bytes: number;
  file: string;
  index: number;
  startMs: number;
}
export interface CallBatch {
  firstPage: number;
  pages: { bytes: Uint8Array; index: number; startMs: number }[];
  source: string;
}

const newSource = () => `computer:${crypto.randomUUID()}`;

/** The pages waiting in `dir`, oldest first; none without the folder. */
const readPages = (dir: string): SpooledPage[] => {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names
    .flatMap((name) => {
      const [, index, startMs] = PAGE.exec(name) ?? [];
      const file = join(dir, name);
      return index === undefined || startMs === undefined
        ? []
        : [
            {
              bytes: statSync(file).size,
              file,
              index: Number(index),
              startMs: Number(startMs),
            },
          ];
    })
    .sort((a, b) => a.index - b.index);
};

/** Whether a page is still to be sent: the process stays wanted until none is, even once he turned listening off. */
export const hasCallSoundToSend = (dir: string) => {
  try {
    return readdirSync(dir).some((name) => PAGE.test(name));
  } catch {
    return false;
  }
};

export function openCallSpool(dir: string, limit = SPOOL_BYTES) {
  mkdirSync(dir, { mode: 0o700, recursive: true });
  const stateFile = join(dir, "sent.json");
  for (const name of readdirSync(dir)) {
    if (name.endsWith(".part")) {
      rmSync(join(dir, name), { force: true });
    }
  }
  const stored = Sent.safeParse(readJson(stateFile)).data;
  let pages = readPages(dir);
  // Confirmed before the last run ended, its files not deleted yet.
  for (const page of pages.filter((p) => p.index < (stored?.next ?? 0))) {
    rmSync(page.file, { force: true });
  }
  pages = pages.filter((p) => p.index >= (stored?.next ?? 0));
  let sent = stored ?? { next: pages[0]?.index ?? 0, source: newSource() };
  writeJson(stateFile, sent);
  let held = pages.reduce((n, p) => n + p.bytes, 0);

  return {
    /**
     * Keeps a page on disk; false when the spool is full, and then the page is lost and no index is used. A disk that
     * takes no more throws, the same way: nothing half-written stays.
     */
    add(startMs: number, bytes: Uint8Array) {
      if (held + bytes.length > limit) {
        return false;
      }
      const index = (pages.at(-1)?.index ?? sent.next - 1) + 1;
      const file = join(dir, `${String(index).padStart(12, "0")}-${startMs}`);
      const part = `${file}.part`;
      try {
        const fd = openSync(part, "w", 0o600);
        try {
          writeFileSync(fd, bytes);
          fsyncSync(fd);
        } finally {
          closeSync(fd);
        }
        renameSync(part, file);
      } catch (error) {
        rmSync(part, { force: true });
        throw error;
      }
      pages.push({ bytes: bytes.length, file, index, startMs });
      held += bytes.length;
      return true;
    },
    /** The oldest pages waiting, at most one upload's; undefined when none is. */
    batch(): CallBatch | undefined {
      const [first] = pages;
      return first
        ? {
            firstPage: first.index,
            pages: pages.slice(0, BATCH_PAGES).map((p) => ({
              bytes: readFileSync(p.file),
              index: p.index,
              startMs: p.startMs,
            })),
            source: sent.source,
          }
        : undefined;
    },
    /** The voice server answered 200 for `batch`: written down first, then its files go. */
    confirm(batch: CallBatch) {
      const next = batch.firstPage + batch.pages.length;
      sent = { ...sent, next };
      writeJson(stateFile, sent);
      for (const page of pages.filter((p) => p.index < next)) {
        rmSync(page.file, { force: true });
        held -= page.bytes;
      }
      pages = pages.filter((p) => p.index >= next);
    },
    /**
     * The voice server holds other sound at these indexes (this folder went back in time, or was copied to another
     * computer): the pages waiting go under a source of their own, never over what it has.
     */
    renewSource() {
      sent = { ...sent, source: newSource() };
      writeJson(stateFile, sent);
    },
  };
}
export type CallSpool = ReturnType<typeof openCallSpool>;
