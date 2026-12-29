import { randomBytes } from "node:crypto";
import { mkdirSync, rmSync, statfsSync } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";

import { z } from "zod";

import {
  isDiskFull,
  writeUpload,
} from "../../../agent-service-reads/ask-files";
import { MIN } from "../../../core/clock";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { EXPORT_UPLOADS_DIR } from "../../../core/paths";
import { ImportPreview } from "../../../wire/overview";
import type { SetupRunner } from "../../platform/host-platform-contract";

// An assistant's export given to Life's window, on a Mac or a PC: a browser gives the page its bytes, never its path, so they are streamed into a file
// of Life's own, looked at (`life import --dry`), and imported only once he chooses Import. The file goes as soon as it is
// refused, broken off, imported, replaced by another, or left waiting for half an hour.
// Privacy: it stays on this computer, in Life's state folder; what the import reads of it goes where every import's does.

/** No export is this large, pictures included. */
const MOST_BYTES = 8 * 1024 ** 3;
/** Life never fills the disk: this much stays free. */
const SPARE_BYTES = 1024 ** 3;
const WAITS_MS = 30 * MIN;

const TOO_LARGE = "This file is too large to be an export.";
const UNREADABLE = "Life couldn’t read this file. Try again.";

/** What an import came to: nothing more to say, what it could not read, or why it did not end. */
export interface ImportEnd {
  /** It was refused before anything was read. */
  isRefused?: boolean;
  /** It ended, and says what of the export it could not read. */
  note?: string;
  why?: string;
}

/** Why `bytes` don't fit in `dir`, in words; undefined when they do. */
function roomProblemOf(bytes: number, dir: string, most: number) {
  if (bytes > most) {
    return TOO_LARGE;
  }
  const { bavail, bsize } = statfsSync(dir);
  const missing = bytes + SPARE_BYTES - bavail * bsize;
  return missing > 0
    ? `This computer needs ${Math.ceil(missing / 1e9)} GB more space to open this file.`
    : undefined;
}

/** Runs an import command: how it ended, and its answer, the last line it printed as JSON. */
async function answerOf(
  run: SetupRunner,
  args: string[],
  signal?: AbortSignal
) {
  let last = "";
  const ended = await run(
    ["import", ...args],
    undefined,
    (line) => {
      last = line.trim() === "" ? last : line;
    },
    signal
  );
  let answer: unknown;
  try {
    answer = JSON.parse(last);
  } catch {
    // It answered nothing the page can read.
  }
  return { ...ended, answer };
}

const Noted = z.object({ note: z.string().min(1) });

/** Imports to the end. Exit 2 is a refusal in words; any other failure's last line may be a program's own, never shown. */
export async function runImport(
  run: SetupRunner,
  args: string[]
): Promise<ImportEnd> {
  const { answer, code, error } = await answerOf(run, args);
  if (code === 0) {
    const noted = Noted.safeParse(answer);
    return noted.success ? { note: noted.data.note } : {};
  }
  const stopped = "The import stopped before the end.";
  return code === 2
    ? { isRefused: true, why: error ?? stopped }
    : { why: stopped };
}

export function exportUploads({
  dir = EXPORT_UPLOADS_DIR,
  most = MOST_BYTES,
  run,
  waitsMs = WAITS_MS,
}: {
  dir?: string;
  most?: number;
  run: SetupRunner;
  waitsMs?: number;
}) {
  /** The export he looked at and has not imported: one at a time. */
  let waiting:
    | { id: string; path: string; source: string; timer: Timer }
    | undefined;

  /** Never fails its caller: a file Windows still holds goes at the next start. */
  const remove = (path: string) => {
    try {
      rmSync(path, { force: true, recursive: true });
    } catch (error) {
      log("run.error", { ...errorOf(error), step: "windows.export-upload" });
    }
  };
  const take = () => {
    const taken = waiting;
    clearTimeout(taken?.timer);
    waiting = undefined;
    return taken;
  };
  const drop = () => {
    const dropped = take();
    if (dropped) {
      remove(dropped.path);
    }
  };
  remove(dir);

  /** Writes the body to `path`; why it was not kept, in words. */
  async function keep(req: Request, path: string): Promise<string | undefined> {
    if (!req.body) {
      return UNREADABLE;
    }
    const problem = roomProblemOf(
      Number(req.headers.get("content-length") ?? 0),
      dir,
      most
    );
    if (problem !== undefined) {
      return problem;
    }
    // What its sender said it holds proves nothing: the bytes are counted too.
    let size = 0;
    const body = req.body.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        transform(chunk, controller) {
          size += chunk.byteLength;
          if (size > most) {
            controller.error(new RangeError(TOO_LARGE));
          } else {
            controller.enqueue(chunk);
          }
        },
      })
    );
    const file = await open(path, "wx", 0o600);
    try {
      const written = await writeUpload(body, file);
      if (size > most) {
        return TOO_LARGE;
      }
      return "refused" in written || written.size === 0
        ? UNREADABLE
        : undefined;
    } catch (error) {
      if (isDiskFull(error)) {
        return "This computer has no space left to open this file.";
      }
      throw error;
    } finally {
      await file.close();
    }
  }

  /** What the export at `path` holds: the import command's own answer. */
  async function look(path: string, source: string, signal: AbortSignal) {
    const { answer, code } = await answerOf(
      run,
      [path, "--source", source, "--dry"],
      signal
    );
    return code === 0 ? ImportPreview.safeParse(answer).data : undefined;
  }

  return {
    close: drop,
    /** Keeps the export and says what is in it; only one that can be imported stays, under `id`. */
    async preview(
      req: Request,
      source: string
    ): Promise<{ id?: string; preview: ImportPreview }> {
      const refused = (why: string) => ({
        preview: { can: "not", refused: why } as const,
      });
      const id = randomBytes(12).toString("hex");
      // A name of Life's own: nothing of his file's name reaches the disk or a command.
      const path = join(dir, `export-${id}.zip`);
      let isKept = false;
      try {
        mkdirSync(dir, { mode: 0o700, recursive: true });
        const problem = await keep(req, path);
        if (problem !== undefined) {
          return refused(problem);
        }
        const preview = await look(path, source, req.signal);
        if (!preview) {
          return refused(UNREADABLE);
        }
        if (preview.can === "not" || req.signal.aborted) {
          return { preview };
        }
        drop();
        const timer = setTimeout(drop, waitsMs);
        timer.unref();
        waiting = { id, path, source, timer };
        isKept = true;
        return { id, preview };
      } finally {
        if (!isKept) {
          remove(path);
        }
      }
    },
    /** Imports the export under `id`, to its end whatever becomes of the page. */
    async start(id: string): Promise<ImportEnd> {
      if (waiting?.id !== id) {
        return { isRefused: true, why: "Choose the file again." };
      }
      const { path, source } = waiting;
      take();
      try {
        return await runImport(run, [path, "--source", source]);
      } finally {
        remove(path);
      }
    },
  };
}
