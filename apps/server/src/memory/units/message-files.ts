import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

import { z } from "zod";

import { clock, MIN } from "../../core/clock";
import type { Engine } from "../../core/engine";
import { digest } from "../../core/hash";
import { log } from "../../core/log";
import { binaryPathOf, exec, resolveBinary } from "../../core/proc";
import { isModelProviderReachable } from "../../models/llm";
import { isPromptFamily } from "../../models/prompt-parts";
import type { FileEntry } from "../../records/file-entry";
import type { SourceEvent, SourceFile } from "../../records/source";
import {
  ffmpegInto,
  readVoiceNoteTranscript,
  toOggOpus,
} from "../../voice-server/voice-notes";
import { voiceServerMissing } from "../../voice-server/voice-server-call";
import { deletionsNow } from "../corrections/corrections";
import { begin, chunks, inBatches, readsOf } from "../runs/run";
import { dayNow } from "../time/zone-store";
import {
  fileByteReadersNow,
  isOnHand,
  isReadOnDemand,
} from "./file-byte-readers";
import { isFileDeleted, readFiles, readFileView } from "./read-files";
import { recordFiles } from "./record-files";
import { dayUnitId } from "./unit-ids";

// A message's files: each read once into memory/files.jsonl, when its message arrives (`describeFilesOnArrival`, from
// the watcher) or at night (`describeFiles`, from `gather`), then shown as a line of its message (`showFiles`, read-files.ts) with
// what was read off it, so every step, search and the connector see it with no path of their own. A voice note (a
// message's audio) is heard by the voice server's speech pipeline, its words kept like a PDF's text. Video and a file never
// read on this Mac stay a tag.

const MESSAGE_FILE_DESCRIPTION_PROMPT = "message-file-description.v3";
const PER_CALL = 8;
/**
 * The model-described files of one day that arrival describes (about $0.02 a day); the rest stay tags until the night.
 * The daytime pass (PR 4b) absorbs it by adding today's `memory.files` runs marked `arrival: true` to its day sum, then
 * this constant goes.
 */
export const FILES_ON_ARRIVAL_A_DAY = 100;
/** The characters kept of a file's text. */
const TEXT_MAX = 1000;
/** The characters kept of what the model read on a photo or scan, as its prompt asks. */
const READ_TEXT_MAX = 800;
/** The characters kept of a voice note: ten minutes of speech, the voice server's longest. */
const VOICE_TEXT_MAX = 10_000;
/** A scanned PDF's pages a model is shown, from its first (the valuation of 8 Dec 2026 had its figures on pages 2 and 3). */
const PDF_PAGES = 4;
/** A scanned page's resolution: an A4 page about 1,500 pixels tall, near `IMAGE_PX`. */
const PDF_DPI = 130;
/** The long side, in pixels, of the image a model is shown. */
const IMAGE_PX = 1600;
/** What textutil reads as text: Word, RTF, OpenDocument text, plain text. */
const DOCUMENT = /msword|rtf$|opendocument\.text|wordprocessingml|^text\/plain/;
const SPACE = /\s+/g;
/** `pdftoppm`'s page number in a file it made: `<base>-<n>.jpg`. */
const PAGE = /-(\d+)\.jpg$/;

/** Whether a ledger line holds for its file: code's own reading (no prompt), or any version of the prompt (`isPromptFamily`: a bump describes new files only). */
const isCurrent = (e: FileEntry | undefined): e is FileEntry =>
  !!e &&
  (!e.madeBy ||
    isPromptFamily(e.madeBy.prompt, MESSAGE_FILE_DESCRIPTION_PROMPT));

interface FileCopy {
  ref: string;
  source: FileEntry;
}

/**
 * Appends the lines whose ref has no current line yet: one line per ref (any version of the prompt holds it), however many passes (the
 * night, an arrival pass) meet the same file. Read and append are synchronous, so within a process none slips in between.
 */
function appendNew(
  entries: FileEntry[],
  copies: FileCopy[] = []
): { copied: number; deferred: string[] } {
  const have = readFiles();
  const d = deletionsNow();
  const isDue = (ref: string): boolean =>
    !(isFileDeleted(ref, d) || isCurrent(have.get(ref)));
  const added = entries.filter((e) => isDue(e.ref));
  // A source may have been deleted while a later file was opening or being prepared.
  const deferred: string[] = [];
  const copied = copies
    .filter(({ ref }) => isDue(ref))
    .flatMap(({ ref, source }): FileEntry[] => {
      if (isFileDeleted(source.ref, d)) {
        deferred.push(ref);
        return [];
      }
      return [{ ...source, ref }];
    });
  recordFiles([...copied, ...added]);
  return { copied: copied.length, deferred };
}

/** One content: the file first met with it, by its hash, and every ref it was met under. */
interface Content {
  /** When its first message was sent: where he was then routes a voice note's Thai. */
  at: string;
  file: SourceFile;
  hash: string;
  refs: string[];
}
type Read = { images: string[] } | { durationMs?: number; text: string };

const isVoiceNote = (f: SourceFile) => f.mime.startsWith("audio/");
/** A voice note the voice server did not answer is asked again after this, by whichever pass meets it. */
const VOICE_RETRY_AFTER = 5 * MIN;
/** When each voice note the voice server did not answer was last asked, in this process. */
const voiceAskedAt = new Map<string, number>();
const isVoiceDue = (ref: string) =>
  clock().getTime() - (voiceAskedAt.get(ref) ?? 0) >= VOICE_RETRY_AFTER;

/**
 * A chat event as the readers of its files take it: a source that is not a chat (mail, Notes) keeps its audio a tag,
 * never heard (his yes is for voice messages). Its callers know the source's kind.
 */
export const asChatOrNot = (e: SourceEvent, isChat: boolean): SourceEvent =>
  isChat || e.files?.some(isVoiceNote) !== true
    ? e
    : { ...e, files: e.files.filter((f) => !isVoiceNote(f)) };

/**
 * Whether a file is worth reading: on this Mac or in Gmail, and an image, a PDF, a document or a voice note while the voice server is set up
 * and the note not asked in the last minutes (never a video).
 */
const isReadable = (
  f: SourceFile,
  d: ReturnType<typeof deletionsNow>
): boolean =>
  !isFileDeleted(f.ref, d) &&
  isOnHand(f) &&
  (f.mime.startsWith("image/") ||
    (isVoiceNote(f) &&
      (voiceServerMissing() ?? "") === "" &&
      isVoiceDue(f.ref)) ||
    f.mime === "application/pdf" ||
    DOCUMENT.test(f.mime));

/**
 * A file's bytes: the file, its part of the .emlx that holds it, or its part of its Gmail message; nothing when it is
 * gone, unreadable or empty (a download that failed: every empty file has the same hash, and must not take another's line).
 */
export const readFileBytes = (file: SourceFile): Promise<Buffer | undefined> =>
  (async () => {
    for (const reader of fileByteReadersNow()) {
      const got = await reader.read(file);
      if (got) {
        return got;
      }
    }
    return typeof file.path === "string" && file.path !== ""
      ? Buffer.from(await Bun.file(file.path).bytes())
      : undefined;
  })()
    .then((b) => ((b?.length ?? 0) > 0 ? b : undefined))
    .catch((error: unknown) => {
      log("file.read", {
        error: error instanceof Error ? error.message : String(error),
        mime: file.mime,
      });
      return undefined;
    });

/** Why `readFileBytes` gave nothing, and what an agent can do about it. */
export const whyNoBytesOf = (f: SourceFile) =>
  isReadOnDemand(f)
    ? "its mail service did not give it just now: open this message again to retry"
    : "not downloaded on this computer: opening it in its own app there downloads it";

/** A file's text on one line, cut at `max` characters. */
const oneLineOf = (s: string, max = TEXT_MAX) =>
  s.replace(SPACE, " ").trim().slice(0, max).trimEnd();

/** A program's output, or nothing when it failed or is missing (logged): the file stays a tag, and is tried again. */
async function run(
  cmd: string[],
  options?: { signal?: AbortSignal; timeout?: number }
) {
  const r = await exec(cmd, options);
  if (r.code !== 0) {
    log("file.read", { cmd: cmd[0], error: r.stderr.trim().slice(-200) });
    return undefined;
  }
  return r.stdout;
}

/** The first frame of the photo or video at `src` as a JPEG at `out`, its long side at most `px` (never enlarged), by ffmpeg. */
export const firstFrameInto = (
  src: string,
  out: string,
  px: number,
  timeout: number,
  ffmpeg?: string
) => {
  const fit = `scale=w='min(${px},iw)':h='min(${px},ih)':force_original_aspect_ratio=decrease`;
  return ffmpegInto(
    src,
    ["-frames:v", "1", "-vf", fit, "-f", "image2", "-c:v", "mjpeg"],
    out,
    timeout,
    ffmpeg
  );
};

/** `src` as a JPEG at `out` with its long side at most `px` pixels, by macOS's `sips`, else ffmpeg (Windows, Linux); false when it failed (logged). */
export async function toJpeg(
  src: string,
  out: string,
  px: number,
  sips = resolveBinary("sips")
) {
  if (sips === null) {
    const made = await firstFrameInto(src, out, px, MIN);
    const ok = made.code === 0 && made.killed === null;
    if (!ok) {
      log("file.read", {
        cmd: "ffmpeg",
        error: made.stderr.trim().slice(-200),
      });
    }
    return ok;
  }
  const made = await run([
    ...[sips, "-s", "format", "jpeg", "-Z", String(px), src],
    ...["--out", out],
  ]);
  return made !== undefined;
}

/** A PDF's first `PDF_PAGES` pages as JPEGs beside `base`, in order (poppler's `pdftoppm`); none when it failed. */
async function pdfPages(src: string, base: string) {
  const pdftoppm = resolveBinary("pdftoppm");
  if (pdftoppm === null) {
    return [];
  }
  const made = await run([
    ...[pdftoppm, "-jpeg", "-r", String(PDF_DPI)],
    ...["-l", String(PDF_PAGES), src, base],
  ]);
  if (made === undefined) {
    return [];
  }
  const dir = dirname(base);
  const name = basename(base);
  return (await readdir(dir))
    .filter((n) => n.startsWith(`${name}-`) && n.endsWith(".jpg"))
    .toSorted((a, b) => Number(PAGE.exec(a)?.[1]) - Number(PAGE.exec(b)?.[1]))
    .map((n) => join(dir, n));
}

/**
 * Extracts a PDF's text layer using `pdftotext` when available, else macOS built-in `PDFKit` via JXA (`osascript`)
 * so PDFs are read on any Mac even without Homebrew poppler. Passes `src` via argv, never string interpolation.
 */
export async function readPdfText(
  src: string,
  {
    osascript = resolveBinary("osascript"),
    pdftotext = resolveBinary("pdftotext"),
    signal,
    timeoutMs,
  }: {
    osascript?: string | null;
    pdftotext?: string | null;
    signal?: AbortSignal;
    timeoutMs?: number;
  } = {}
): Promise<string | undefined> {
  const execOpts =
    signal !== undefined || timeoutMs !== undefined
      ? {
          ...(signal !== undefined ? { signal } : {}),
          ...(timeoutMs !== undefined ? { timeout: timeoutMs } : {}),
        }
      : undefined;
  if (pdftotext !== null) {
    return await run([pdftotext, src, "-"], execOpts);
  }
  if (osascript !== null) {
    const script =
      'function run(argv){ObjC.import("Foundation");ObjC.import("PDFKit");var doc=$.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(argv[0]));return doc&&!doc.isNil()?ObjC.unwrap(doc.string)||"":"";}';
    return await run(
      [osascript, "-l", "JavaScript", "-e", script, src],
      execOpts
    );
  }
  return undefined;
}

/** The whole text of the document at `src`: a PDF's text layer, or what `textutil` reads; nothing for any other type, or when its reader failed or is missing. */
export async function readDocumentText(
  src: string,
  mime: string,
  { signal, timeoutMs }: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<string | undefined> {
  if (mime === "application/pdf") {
    return await readPdfText(src, { signal, timeoutMs });
  }
  return DOCUMENT.test(mime)
    ? await run([binaryPathOf("textutil"), "-convert", "txt", "-stdout", src], {
        signal,
        timeout: timeoutMs,
      })
    : undefined;
}

/** What a model is shown of a file at `src`: a scanned PDF's first pages, else one JPEG (a photo, a PDF without poppler). */
async function extractImages(mime: string, src: string, base: string) {
  const pages =
    mime === "application/pdf" && resolveBinary("pdftoppm") !== null
      ? await pdfPages(src, base)
      : [];
  if (pages.length > 0) {
    return { images: pages };
  }
  const image = `${base}.jpg`;
  return (await toJpeg(src, image, IMAGE_PX)) ? { images: [image] } : undefined;
}

/**
 * Read by code: a document's text, a PDF's text layer, a voice note's words (the voice server, keyed by the file's own sha256
 * so a note is paid for once; nothing while it is busy). Else the JPEGs a model is shown: a photo, a scan's first pages.
 */
async function prepare(
  { at, file: f, refs }: Content,
  base: string
): Promise<Read | undefined> {
  const bytes = await readFileBytes(f);
  if (!bytes || isFileDeleted(f.ref)) {
    return undefined;
  }
  const src = `${base}${extname(f.name ?? "") || extname(f.path ?? "")}`;
  await Bun.write(src, bytes);
  if (isVoiceNote(f)) {
    const ogg = await toOggOpus(src, f.mime);
    if (ogg === null) {
      return { text: "" };
    }
    const heard =
      ogg !== undefined && !isFileDeleted(f.ref)
        ? await readVoiceNoteTranscript(ogg, {
            at,
            key: digest("sha256", bytes, 64),
          })
        : undefined;
    if (!heard) {
      for (const ref of refs) {
        voiceAskedAt.set(ref, clock().getTime());
      }
      return undefined;
    }
    return {
      durationMs: heard.durationMs,
      text: oneLineOf(heard.text, VOICE_TEXT_MAX),
    };
  }
  if (DOCUMENT.test(f.mime)) {
    const out = await readDocumentText(src, f.mime);
    return out === undefined ? undefined : { text: oneLineOf(out) };
  }
  const layer =
    f.mime === "application/pdf"
      ? oneLineOf((await readDocumentText(src, f.mime)) ?? "")
      : "";
  if (layer) {
    return { text: layer };
  }
  return await extractImages(f.mime, src, base);
}

/**
 * The files of `events` worth reading that the ledger has no current line for (`known`: all versions of this prompt count),
 * by their bytes (`open`): a copy of one read before (same hash) gets that line under its own ref; each new content is
 * listed once, by hash, with every ref it was met under.
 */
export async function triage(
  events: SourceEvent[],
  known: ReadonlyMap<string, FileEntry>,
  open = readFileBytes
) {
  const d = deletionsNow();
  const byHash = new Map(
    [...known.values()].filter(isCurrent).map((e) => [e.hash, e])
  );
  const copies: FileCopy[] = [];
  const fresh = new Map<string, Content>();
  const files = events.flatMap((e) =>
    (e.files ?? [])
      .filter((f) => isReadable(f, d))
      .map((f) => ({ ...f, at: e.at }))
  );
  for (const { at, ...f } of new Map(files.map((x) => [x.ref, x])).values()) {
    const bytes = isCurrent(known.get(f.ref)) ? undefined : await open(f);
    const hash = bytes && digest("sha256", bytes, 16);
    const seen =
      typeof hash === "string" && hash !== "" ? byHash.get(hash) : undefined;
    if (seen && !isFileDeleted(seen.ref)) {
      copies.push({ ref: f.ref, source: seen });
    } else if (typeof hash === "string" && hash !== "") {
      const same = fresh.get(hash);
      fresh.set(hash, {
        at: same?.at ?? at,
        file: same?.file ?? f,
        hash,
        refs: [...(same?.refs ?? []), f.ref],
      });
    }
  }
  return { copies, fresh };
}

const Reply = z.object({
  files: z.array(
    z.object({
      description: z.string(),
      id: z.string(),
      text: z.string().nullish(),
    })
  ),
});

/**
 * Reads each file the window's messages carry that memory/files.jsonl has no line for: a copy of one read before gets
 * its line, a document or a PDF's text layer is read by code, a photo or a scan is described by the fast model, a few
 * per call, `atMost` of them (the rest `waiting`; an arrival pass sets it and its run is logged `arrival: true`). A failed
 * call is counted in `failed` and logged; its files stay tags until the next run tries them again (`failedRefs`).
 * ponytail: unlike the other steps, a failed call does not fail the night (one photo a model refuses would fail every
 * night for a week); the nightly email counts it.
 */
export async function describeFiles(
  events: SourceEvent[],
  {
    atMost,
    engine,
    guard,
  }: { atMost?: number; engine?: Engine; guard?: () => Promise<void> } = {}
) {
  const step = await begin(
    "files",
    "fast",
    {
      prompt: MESSAGE_FILE_DESCRIPTION_PROMPT,
      ...(atMost === undefined ? {} : { arrival: true }),
    },
    engine
  );
  const { copies, fresh } = await triage(events, readFiles());
  /** The ledger's lines for one content, one per ref it was met under. */
  const lines = (
    { hash, refs }: Content,
    read: Omit<FileEntry, "hash" | "ref" | "schemaVersion">
  ) => refs.map((ref): FileEntry => ({ hash, ref, schemaVersion: 1, ...read }));
  const eventOfRef = new Map(
    events.flatMap((e) => (e.files ?? []).map((f) => [f.ref, e] as const))
  );
  const tmp = await mkdtemp(join(tmpdir(), "life-files-"));
  try {
    const prepared: (Content & Read)[] = [];
    for (const [i, c] of [...fresh.values()].entries()) {
      const got = await prepare(c, join(tmp, String(i)));
      if (got) {
        prepared.push({ ...c, ...got });
      }
    }
    const read = prepared.flatMap((p) =>
      "text" in p
        ? lines(p, {
            durationMs: p.durationMs,
            ...(p.text ? { text: p.text } : {}),
          })
        : []
    );
    const { copied, deferred } = appendNew(read, copies);
    const images = prepared.filter((p) => "images" in p);
    const shown = images.slice(0, atMost);
    const madeBy = step.madeBy(MESSAGE_FILE_DESCRIPTION_PROMPT);
    let described = 0;
    const recordDescriptions = (
      batch: typeof shown,
      reply: z.infer<typeof Reply> | undefined
    ): void => {
      const entries = (reply?.files ?? []).flatMap((r) => {
        const b = batch[Number(r.id) - 1];
        const [description, text] = [
          oneLineOf(r.description),
          oneLineOf(r.text ?? "", READ_TEXT_MAX),
        ];
        return b
          ? lines(b, {
              madeBy,
              ...(description ? { description } : {}),
              ...(text ? { text } : {}),
            })
          : [];
      });
      described += entries.length;
      appendNew(entries);
    };
    /** One call on `batch`; a failed call on several files tries each alone, so a bad image leaves only itself a tag. */
    const describe = async (
      pending: typeof shown,
      dir: string
    ): Promise<void> => {
      const batch = pending.filter((b) => !isFileDeleted(b.file.ref));
      if (batch.length === 0) {
        return;
      }
      await guard?.();
      const reply = await step.attempt(async () =>
        Reply.parse(
          await step.ask({
            dir,
            images: batch.flatMap((b) => b.images),
            input: {
              files: batch.map((b, i) => ({
                id: String(i + 1),
                name: b.file.name ?? null,
                pages: b.images.length,
                type: b.file.mime,
              })),
            },
            prompt: MESSAGE_FILE_DESCRIPTION_PROMPT,
            reads: readsOf(
              batch
                .flatMap((b) => b.refs)
                .flatMap((r) => eventOfRef.get(r) ?? [])
                .map((e) => ({ source: e.source, unit: dayUnitId(e) }))
            ),
          })
        )
      );
      if (!reply && batch.length > 1) {
        for (const [i, b] of batch.entries()) {
          await describe([b], join(dir, String(i)));
        }
        return;
      }
      recordDescriptions(batch, reply);
    };
    await inBatches(
      chunks(shown, PER_CALL),
      step,
      describe,
      guard ? 1 : undefined
    );
    const have = readFiles();
    const d = deletionsNow();
    const waiting = new Set(
      images
        .slice(shown.length)
        .flatMap((p) => p.refs)
        .concat(deferred)
        .filter((ref) => !isFileDeleted(ref, d))
    );
    const summary = step.end({
      copied,
      described,
      // Without them a PDF or a photo is not read (checked here, not in `checks`: they have nothing to do with acting).
      // On macOS (`osascript` present), built-in PDFKit reads PDFs even without `pdftotext`.
      missing: ["ffmpeg", "pdftotext"].filter(
        (b) =>
          !(b === "pdftotext" && resolveBinary("osascript") !== null) &&
          resolveBinary(b) === null
      ),
      read: read.length,
      waiting: waiting.size,
    });
    return {
      ...summary,
      // The readable files still with no current line, but those left waiting: failed or unreadable, tried again at night.
      failedRefs: events
        .flatMap((e) => e.files ?? [])
        .filter((f) => isReadable(f, d))
        .map((f) => f.ref)
        .filter((r) => !(isCurrent(have.get(r)) || waiting.has(r))),
    };
  } finally {
    await rm(tmp, { force: true, recursive: true });
  }
}

/**
 * The events whose files arrival describes now, cut to those files: readable, with no current line (`known`) and not
 * among `attempted`.
 */
export const dueFileEvents = (
  events: SourceEvent[],
  known: ReadonlyMap<string, FileEntry>,
  attempted: ReadonlySet<string>
): (SourceEvent & { files: SourceFile[] })[] => {
  const d = deletionsNow();
  return events.flatMap((e) => {
    const files = (e.files ?? []).filter(
      (f) =>
        isReadable(f, d) &&
        !isCurrent(known.get(f.ref)) &&
        !attempted.has(f.ref)
    );
    return files.length > 0 ? [{ ...e, files }] : [];
  });
};
export function filesDueOnArrival(
  events: SourceEvent[],
  view: ReturnType<typeof readFileView>,
  attempted: ReadonlySet<string>,
  day = dayNow()
) {
  const due = dueFileEvents(events, view.files, attempted);
  // Nothing due: nothing counted (the ledger is not walked every tick).
  return {
    atMost:
      due.length === 0
        ? 0
        : Math.max(0, FILES_ON_ARRIVAL_A_DAY - view.describedOn(day)),
    due,
  };
}

/** The refs an arrival pass tried and got no line for: not tried again by this process, the night retries them. */
const triedOnArrival = new Set<string>();

/**
 * Describes the files of today's `events` that have no line yet (the watcher, after each publish, never awaited by its
 * tick): nothing when none is due. Offline or with the day's limit spent, it still reads what costs no model call (a
 * document, a PDF, a voice note) and describes no image.
 * ponytail: a failed file is not retried until a restart, the night takes it within its 7 days; a backoff if that
 * matters. A voice note is the exception: the voice server busy, the next tick asks again (local, nothing paid twice).
 */
export async function describeFilesOnArrival(events: SourceEvent[]) {
  const { atMost, due } = filesDueOnArrival(
    events,
    readFileView(),
    triedOnArrival
  );
  const online = due.length > 0 && (await isModelProviderReachable());
  // Offline, only what code reads on this Mac: a photo waits for its model, a Gmail file for the network.
  const read = online
    ? due
    : due.flatMap((e) => {
        const files = e.files.filter(
          (f) => !(f.mime.startsWith("image/") || isReadOnDemand(f))
        );
        return files.length > 0 ? [{ ...e, files }] : [];
      });
  if (read.length === 0) {
    return undefined;
  }
  const described = await describeFiles(read, {
    atMost: online ? atMost : 0,
  });
  const voiceNotes = new Set(
    read.flatMap((e) => e.files.filter(isVoiceNote).map((f) => f.ref))
  );
  for (const ref of described.failedRefs) {
    if (!voiceNotes.has(ref)) {
      triedOnArrival.add(ref);
    }
  }
  return described;
}

/**
 * Hears the voice notes of `events` that have no line yet, and nothing else (the event reader, before it matches;
 * a backfill): no model call. Nothing to hear, no run.
 */
export function hearVoiceNotes(events: SourceEvent[]) {
  const known = readFiles();
  const d = deletionsNow();
  const due = events.flatMap((e) => {
    const files = (e.files ?? []).filter(
      (f) => isReadable(f, d) && isVoiceNote(f) && !isCurrent(known.get(f.ref))
    );
    return files.length > 0 ? [{ ...e, files }] : [];
  });
  return due.length === 0 ? undefined : describeFiles(due, { atMost: 0 });
}
