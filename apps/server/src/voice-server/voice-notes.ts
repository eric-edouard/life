import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { extname, join } from "node:path";

import { z } from "zod";

import { digest } from "../core/hash";
import { log } from "../core/log";
import { errorOf } from "../core/log-line";
import { LOCAL_FILES_ONLY } from "../core/platform";
import { binaryPathOf, exec } from "../core/proc";
import { call } from "./voice-server-call";
import { TimedWords } from "./voice-server-transcript";

// A message's voice note, heard by the voice server's speech pipeline (`POST /voice-notes/transcript`): Ogg Opus in, words out.

/** The voice server's answer: its words, empty when nothing was heard, with their times (none when not known). */
export const VoiceNoteWords = z.object({
  durationMs: z.number().nonnegative(),
  text: z.string(),
  words: TimedWords,
});
/** What the voice server takes as it is; anything else (iMessage's CAF, a bridge's M4A) is made Ogg Opus by ffmpeg. */
const OGG = new Set(["audio/ogg", "audio/opus"]);
/**
 * ffmpeg's own words, when it opens the files, for an input it can never make audio of: not a media file, or no audio
 * stream in it. A damaged frame met later while decoding is not one.
 */
const NO_AUDIO =
  /Error opening input files: Invalid data found when processing input|Output file does not contain any stream/;

/**
 * ffmpeg on `input`, written to `out` with `args` (its output options), killed past `timeout` ms: its exit, output and
 * whether the timeout killed it. `ffmpeg`, the program (a test's fake).
 */
export const ffmpegInto = (
  input: string,
  args: string[],
  out: string,
  timeout: number,
  ffmpeg = binaryPathOf("ffmpeg")
) =>
  exec(
    [
      ...[ffmpeg, "-loglevel", "error", "-y", ...LOCAL_FILES_ONLY],
      ...["-i", input, ...args, out],
    ],
    { timeout }
  );

/**
 * The file at `path` as Ogg Opus bytes; `null` when ffmpeg says it holds no audio (never asked again); nothing on any
 * other failure, ffmpeg missing or timed out included (logged, asked again later). macOS's afconvert lists Ogg Opus
 * but cannot write it (20 Nov 2026), hence ffmpeg.
 */
export async function toOggOpus(path: string, mime: string) {
  if (OGG.has(mime)) {
    return await Bun.file(path).bytes();
  }
  const out = `${path}.ogg`;
  const made = await ffmpegInto(
    path,
    ["-vn", "-ac", "1", "-c:a", "libopus", "-b:a", "32k", "-f", "ogg"],
    out,
    120_000
  );
  if (made.code !== 0) {
    log("file.read", { cmd: "ffmpeg", error: made.stderr.trim().slice(-200) });
    return NO_AUDIO.test(made.stderr) ? null : undefined;
  }
  return await Bun.file(out).bytes();
}

/**
 * A voice note's words, sent at `at` (where he was then routes its Thai turns), `key` its original file's sha256 (a
 * note is paid for once). Not audio the voice server can hear: no words, for good. Busy, down or not set up: nothing (logged),
 * asked again later.
 */
export async function readVoiceNoteTranscript(
  ogg: Uint8Array,
  { at, key }: { at: string; key: string }
): Promise<
  | { durationMs: number; text: string; words: [number, number, number][] }
  | { durationMs: undefined; text: string; words: never[] }
  | undefined
> {
  try {
    return VoiceNoteWords.parse(
      await call(
        `/voice-notes/transcript?${new URLSearchParams({ at, key })}`,
        {
          body: ogg,
          timeoutS: 180,
          type: "audio/ogg",
        }
      )
    );
  } catch (error) {
    const status =
      typeof error === "object" &&
      error !== null &&
      "status" in error &&
      typeof error.status === "number"
        ? error.status
        : undefined;
    if (status === 400 || status === 413) {
      return { durationMs: undefined, text: "", words: [] };
    }
    log("file.read", { ...errorOf(error), what: "voice note" });
  }
  return undefined;
}

/**
 * A chat message's voice note's words with their times, heard from a copy of its file (ffmpeg writes beside its input,
 * never beside the network's own file): what the phone lights as it plays (`read_voice_note_transcript`). Not audio: no
 * words; busy or down: none.
 */
export async function readChatVoiceNoteWords(
  file: { mime: string; path: string },
  at: string
) {
  const dir = mkdtempSync(join(tmpdir(), "life-voice-note-"));
  try {
    const bytes = await Bun.file(file.path).bytes();
    const copy = join(dir, `note${extname(file.path)}`);
    await Bun.write(copy, bytes);
    const ogg = await toOggOpus(copy, file.mime);
    if (ogg === null) {
      return { durationMs: undefined, text: "", words: [] };
    }
    return (
      ogg &&
      (await readVoiceNoteTranscript(ogg, {
        at,
        key: digest("sha256", Buffer.from(bytes), 64),
      }))
    );
  } finally {
    rmSync(dir, { force: true, recursive: true });
  }
}
