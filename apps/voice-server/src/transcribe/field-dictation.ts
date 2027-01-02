// A dictation the phone doubted, heard by this computer (`/dictation/composer`): local Parakeet Ultra for previews and
// finals; under `hybrid`, a final with a stretch in a language Parakeet doesn't have is heard again turn by turn, MAI
// hearing those turns; under `mai`, a final goes to MAI whole. Either only when `voice.transcriber` and
// `LIFE_CLOUD_SPEECH_SCOPE` both say so, and never a preview.
// Final requests keep only successful non-empty results in in-memory retry caches;
// previews, errors, and empty results are never cached. Nothing persists recordings or text.

import { randomUUID } from "node:crypto";

import { clock } from "@life/server/src/core/clock";
import { digest, sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";

import { blockKeyterms, record } from "../store/index";
import type { TranscriptionConfig } from "./config";
import { effectiveTranscriber } from "./config";
import { hearFirst, hearRouted, textFrom } from "./hear-routed";
import type { JobWorker } from "./jobs";
import { isLocalPhrase, isWrittenPhrase, phrasesField } from "./route-turns";
import {
  isLocalSpeechService,
  transcribeComposer,
  withDictationPriority,
} from "./speech-service";
import type { Phrase } from "./speech-service";

// The owner waits at the field: a MAI slot frees when any send ends, and dictation goes first.
const SLOT_WAIT_MS = 60_000;
// How long a hearing answers the same recording again: past the phone's own wait, in memory only.
const ANSWER_KEPT_MS = 10 * 60_000;
// A composer's phone sends every few seconds while he speaks: silent this long, its recording is dropped.
const HELD_MS = 60_000;
const HELD_AT_MOST = 4;
const HELD_BYTES_AT_MOST = 16 * 1024 * 1024;

/**
 * The composer's recordings as far as their phone sent them, in memory only, so its next request carries only what
 * follows. `whole` is the recording so far, byte for byte, or null when what is held here isn't the earlier part the
 * phone counts on (a restart, silence, a lost request): the phone then sends all of it. After `finish` (the final
 * came) a late preview brings nothing back.
 */
export function heldRecordings(heldMs = HELD_MS) {
  const held = new Map<string, { bytes: Uint8Array; timer: Timer }>();
  const finished = new Set<string>();
  const drop = (id: string): void => {
    clearTimeout(held.get(id)?.timer);
    held.delete(id);
  };
  const keep = (id: string, bytes: Uint8Array): void => {
    // A late, shorter request never cuts what a newer one brought.
    if (finished.has(id) || bytes.length < (held.get(id)?.bytes.length ?? 0)) {
      return;
    }
    drop(id);
    held.set(id, { bytes, timer: setTimeout(drop, heldMs, id).unref() });
    const oldest = held.keys().next().value;
    if (held.size > HELD_AT_MOST && oldest !== undefined) {
      drop(oldest);
    }
  };
  return {
    finish(id: string): void {
      drop(id);
      finished.add(id);
      setTimeout(() => {
        finished.delete(id);
      }, heldMs).unref();
    },
    whole(
      id: string,
      kept: number,
      sha256: string,
      rest: Uint8Array
    ): Uint8Array | null {
      const before = held.get(id)?.bytes ?? new Uint8Array();
      const length = kept + rest.length;
      const isKept =
        Number.isInteger(kept) && kept >= 0 && kept <= before.length;
      if (!isKept || length > HELD_BYTES_AT_MOST) {
        return null;
      }
      const bytes = new Uint8Array(length);
      bytes.set(before.subarray(0, kept));
      bytes.set(rest, kept);
      if (sha256Hex(bytes) !== sha256) {
        return null;
      }
      keep(id, bytes);
      return bytes;
    },
  };
}

interface DictationOptions {
  /** Words from the fast composer pass, kept if diarized fallback routes no turn and returns fewer words. */
  composerText?: string;
  isPreview?: boolean;
  /** The composer's own recording, heard on from its last preview; never the pendant's "Hey Life" words. */
  isResumable?: boolean;
  /** What the composer's first hearing said of its phrases, for the event. */
  phrases?: Phrase[];
  /** What a final's request itself brought and how long its body took, so a slow one names its cause. */
  received?: { bytes: number; bodyMs: number };
  signal?: AbortSignal;
}

const wordCount = (text: string): number =>
  text.trim().length === 0 ? 0 : text.trim().split(/\s+/).length;
type Hearing = (
  bytes: Uint8Array,
  seconds: number,
  since: number,
  options?: DictationOptions
) => Promise<Said>;
function oncePerRecording(hear: Hearing): Hearing {
  const hearings = new Map<string, Promise<Said>>();
  // One hearing per recording: run to its end even when the phone hung up, so a repeat of the same
  // bytes joins it or gets its answer; previews are never cached, and any failure or empty answer
  // is forgotten immediately so Try again actually re-runs.
  return function hearOnce(
    bytes: Uint8Array,
    seconds: number,
    since: number,
    options?: DictationOptions
  ): Promise<Said> {
    if (options?.isPreview === true) {
      return hear(bytes, seconds, since, options);
    }
    const key = digest("sha256", bytes, 64);
    const kept = hearings.get(key);
    if (kept) {
      return kept;
    }
    // Decouple shared final hearings from caller aborts so deduplicated retries still resolve.
    const hearing = hear(
      bytes,
      seconds,
      since,
      options ? { ...options, isPreview: false, signal: undefined } : undefined
    );
    hearings.set(key, hearing);
    const forget = (): void => {
      hearings.delete(key);
    };
    void hearing
      .then((said) => {
        if ("text" in said && said.text.trim().length > 0) {
          setTimeout(forget, ANSWER_KEPT_MS).unref();
        } else {
          forget();
        }
      })
      .catch(forget);
    return hearing;
  };
}

/** One heard word, in seconds from the start of its audio. */
export interface HeardWord {
  end: number;
  start: number;
  text: string;
}

/**
 * What a recording says; a composer preview also gives the timed `words` its text is made of. `unsure`: a stretch in a
 * language Parakeet doesn't have was still heard by it, so some words may be wrong.
 */
export type Said =
  | { text: string; unsure?: true; words?: HeardWord[] }
  | {
      error:
        | "identity_busy"
        | "invalid_audio"
        | "transcription_failed"
        | "transcription_off";
      message: string;
    };

/** A final heard turn by turn, or whole by MAI under `mai`, once per recording: its hearings are kept in memory. */
function routedDictation({
  config,
  db,
  worker,
}: {
  config: TranscriptionConfig;
  db: Db;
  worker: JobWorker;
}): Hearing {
  return oncePerRecording(hear);

  async function hear(
    bytes: Uint8Array,
    seconds: number,
    since: number,
    options?: DictationOptions
  ): Promise<Said> {
    const phrases = options?.phrases ? phrasesField(options.phrases) : {};
    const { signal } = new AbortController();
    const sentAt = performance.now();
    const said = await withDictationPriority(() =>
      hearFirst({ config, db }, bytes, seconds, {
        at: clock(),
        priority: "interactive",
        signal,
      })
    );
    if ("error" in said) {
      return said.error === "invalid_audio"
        ? { error: "invalid_audio", message: said.message }
        : {
            error: "identity_busy",
            message: "the speech service is busy or off",
          };
    }
    // Where the wait went: `bodyMs` the phone's upload, `totalMs` what followed it, `speechMs` the speech
    // service's part, so a slow dictation shows its stage (the Mac's load or the phone's upload).
    const timings = {
      ...options?.received,
      speechMs: Math.round(performance.now() - sentAt),
      totalMs: Math.round(performance.now() - since),
    };
    if (said.routed.length === 0) {
      record(db, "dictation.heard", {
        ...phrases,
        ...timings,
        route: "local",
        seconds,
      });
      // No turn routed to MAI: if Parakeet could not write any phrase here, hold back sound-alike garbage.
      if (
        options?.phrases !== undefined &&
        options.phrases.length > 0 &&
        !options.phrases.some(isWrittenPhrase)
      ) {
        return { text: "" };
      }
      const bestText =
        options?.composerText !== undefined &&
        wordCount(options.composerText) > wordCount(said.text)
          ? options.composerText
          : said.text;
      // A phrase in another language brought it here, but every turn was judged local: Parakeet's words for it.
      return {
        text: bestText,
        ...(options?.phrases ? { unsure: true as const } : {}),
      };
    }
    const required = said.route === "mai" ? "mai" : "hybrid";
    const heard = await hearRouted(
      { config, db },
      bytes,
      said.heard,
      said.routed,
      {
        keyterms: blockKeyterms(db),
        ref: { dictation: "field" },
        send: (post) =>
          worker.paidSend(
            `dictation:${randomUUID()}`,
            { priority: "interactive", required, signal, waitMs: SLOT_WAIT_MS },
            () => null,
            post
          ),
        settle: (outcome) => {
          if (outcome.kind === "heard") {
            record(db, "dictation.heard", {
              ...options?.received,
              billableSeconds: outcome.billableSeconds,
              totalMs: Math.round(performance.now() - since),
              ...phrases,
              route: said.route,
              seconds,
              unheard: outcome.unheard,
            });
          }
        },
      }
    );
    if (heard.kind !== "heard") {
      return { error: "identity_busy", message: heard.error };
    }
    // A failed MAI send, or a routed turn left without its words (answered nothing for it, or its
    // audio could not be cut), is never filled in later: the owner says it again.
    return heard.error !== null || heard.unheard > 0
      ? {
          error: "transcription_failed",
          message: "some of its words are missing",
        }
      : { text: textFrom(heard.transcript) };
  }
}

export const composerDictation = ({
  config,
  db,
  worker,
}: {
  config: TranscriptionConfig;
  db: Db;
  worker?: JobWorker;
}): Hearing => {
  const routedFinal = worker ? routedDictation({ config, db, worker }) : null;
  return oncePerRecording(
    async (bytes, seconds, since, options): Promise<Said> => {
      const isPreview = options?.isPreview === true;
      if (routedFinal && !isPreview && effectiveTranscriber(config) === "mai") {
        return await routedFinal(bytes, seconds, since, options);
      }
      if (!isLocalSpeechService(config)) {
        // Never "busy": no later try helps until speech is set up on this computer.
        return {
          error: "transcription_off",
          message: "speech isn't set up on this computer",
        };
      }
      const start = performance.now();
      const result = await transcribeComposer(config, bytes, {
        isPreview,
        isResumable: options?.isResumable === true,
        signal: options?.signal,
      });
      if ("error" in result) {
        return result.error === "invalid_audio"
          ? { error: "invalid_audio", message: "invalid recording" }
          : {
              error: "identity_busy",
              message: "local speech service unavailable",
            };
      }
      const { phrases, words } = result.answer;
      const composerText = words
        .map((w) => w.text)
        .join(" ")
        .trim();
      // One stretch in another language is enough for a final's turn by turn hearing, where MAI hears it.
      if (
        routedFinal &&
        !isPreview &&
        !phrases.every(isLocalPhrase) &&
        effectiveTranscriber(config) === "hybrid"
      ) {
        return await routedFinal(bytes, seconds, since, {
          ...options,
          composerText,
          phrases,
        });
      }
      const isSupported = phrases.length === 0 || phrases.some(isWrittenPhrase);
      record(db, "dictation.heard", {
        ...options?.received,
        ...(isPreview ? {} : phrasesField(phrases)),
        preview: isPreview,
        route: "local",
        seconds,
        speechMs: Math.round(performance.now() - start),
        totalMs: Math.round(performance.now() - since),
      });
      return {
        text: isSupported ? composerText : "",
        ...(isPreview ? { words } : {}),
        ...(!isPreview && isSupported && !phrases.every(isWrittenPhrase)
          ? { unsure: true as const }
          : {}),
      };
    }
  );
};
