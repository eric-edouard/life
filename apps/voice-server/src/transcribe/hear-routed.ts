// Scribe's words for the turns the speech service routed (route-turns.ts), cut from the audio and sent
// once, without a webhook: the one paid step after the speech service, for a recording's block
// (jobs.ts), a chat voice note (routes/voice-notes.ts) and a field's dictation (routes/dictation.ts)
// alike. With no speech service set (Windows, or a Mac with speaker recognition off) nothing routes:
// the whole recording is one turn, and Scribe hears all of it.
import type { Db } from "@voice/db";
import { cutOggOpus, oggOpusSeconds } from "../cut/index";
import { ownerZoneAt, record } from "../store/index";
import type { TranscriptionConfig } from "./config";
import { parseTranscript, textOf, transcribeNow } from "./elevenlabs";
import type { Route } from "./route-turns";
import {
  routeIn,
  scribeRanges,
  transcriptOf,
  uncut,
  unheardOf,
} from "./route-turns";
import { billableSeconds } from "./scribe-pricing";
import type { Priority, Unsent } from "./scribe-slots";
import type { Heard, Unanswered } from "./speech-service";
import {
  effectiveTranscriber,
  scribeDisallowed,
  speechServiceSet,
  transcribeBlock,
} from "./speech-service";

/** Words as text, from a transcript in Scribe's shape. */
export const textFrom = (raw: unknown) =>
  textOf(parseTranscript(raw).transcript.words).trim();

/** How a short recording was heard first: the router's route, or `scribe`, whole, with no speech service set. */
export type HeardRoute = Route["kind"] | "scribe";

/**
 * A short recording the owner waits for (a chat voice note, a field's dictation), heard first: by the
 * speech service and routed by where the owner was `at` (its words, and the turns Scribe must hear;
 * none: the words are final), or with no speech service set, `seconds` of it whole to Scribe. The
 * caller sends those through `hearRouted` and keeps what it must; nothing is kept here.
 */
export async function hearFirst(
  { config, db }: { config: TranscriptionConfig; db: Db },
  bytes: Uint8Array,
  seconds: number,
  {
    at,
    priority,
    signal,
  }: { at: Date; priority: Priority; signal: AbortSignal }
): Promise<
  | Unanswered
  | {
      heard: Heard;
      route: HeardRoute;
      routed: Heard["turns"];
      text: string;
      /** The speech service's words in Scribe's shape (none with no speech service set). */
      transcript: ReturnType<typeof transcriptOf> | null;
    }
> {
  if (!speechServiceSet(config)) {
    const heard = wholeOf(seconds);
    return {
      heard,
      route: "scribe",
      routed: heard.turns,
      text: "",
      transcript: null,
    };
  }
  const said = await transcribeBlock(config, bytes, signal, priority);
  if ("error" in said) {
    return said;
  }
  const route = routeIn(
    effectiveTranscriber(config),
    said.heard,
    ownerZoneAt(db, at)
  );
  const routed = route.kind === "whole" ? said.heard.turns : route.routed;
  const transcript = transcriptOf(said.heard, routed, null);
  return {
    heard: said.heard,
    route: route.kind,
    routed,
    text: textFrom(transcript),
    transcript,
  };
}

// A whole recording as the one turn the router leaves to Scribe: no scores and no local words, so
// nothing counts as judged and every word comes from Scribe.
const wholeOf = (seconds: number): Heard => ({
  durationSeconds: seconds,
  models: {},
  turns: [
    { end: seconds, language: null, scores: null, speaker: "scribe", start: 0 },
  ],
  words: [],
});

// What hearing the routed turns came to: `heard`, the transcript (`maybeBilled` when Scribe may have
// billed turns that came back without words; `unheard`, how many routed turns Scribe had to hear have
// none of its words, whatever it answered: `unheardOf`), or `later`: Scribe took nothing now and billed nothing,
// fine to send again.
type Routed =
  | {
      billableSeconds: number;
      error: string | null;
      kind: "heard";
      maybeBilled: boolean;
      transcript: ReturnType<typeof transcriptOf>;
      unheard: number;
    }
  | { error: string; kind: "later" };

/**
 * The audio's transcript in Scribe's shape: the speech service's words, Scribe's inside `routed`.
 * `send` is the caller's paid send around the POST (`scribe-slots.ts`: a slot, then its claim);
 * `settle` stores what it came to, inside that send, so its slot is freed only once it is stored
 * (and for a transcript with no Scribe turns, with no slot). `unsent`: nothing was claimed or sent.
 * Refused or maybe billed, the routed turns stay without words and are never sent again.
 */
export async function hearRouted(
  { config, db }: { config: TranscriptionConfig; db: Db },
  bytes: Uint8Array,
  heard: Heard,
  routed: Heard["turns"],
  {
    keyterms,
    ref,
    send,
    settle,
  }: {
    keyterms: string[];
    ref: Record<string, string>;
    send: <T>(post: () => Promise<T>) => Promise<T | Unsent>;
    settle: (routed: Routed) => void;
  }
): Promise<Routed | { error: string; kind: "unsent" }> {
  const excerpt = cutOggOpus(bytes, scribeRanges(routed));
  if (!excerpt) {
    const local = {
      billableSeconds: 0,
      error: null,
      kind: "heard" as const,
      maybeBilled: false,
      transcript: transcriptOf(heard, routed, null),
      unheard: unheardOf(routed, heard.words, []),
    };
    settle(local);
    return local;
  }
  const disallowed = scribeDisallowed(config);
  if (disallowed) {
    return { error: disallowed, kind: "unsent" };
  }
  const sent = await send(async () => {
    const said = await transcribeNow(
      config,
      new Blob([excerpt.audio.slice()]),
      keyterms
    );
    record(db, `elevenlabs.${said.kind}`, { ...ref, turns: true });
    const outcome = routedOf(said, excerpt);
    settle(outcome);
    return outcome;
  });
  return "unsent" in sent ? { error: sent.unsent, kind: "unsent" } : sent;

  function routedOf(
    said: Awaited<ReturnType<typeof transcribeNow>>,
    cut: NonNullable<ReturnType<typeof cutOggOpus>>
  ): Routed {
    const billed = billableSeconds(oggOpusSeconds(cut.audio) ?? 0, {
      keyterms,
    });
    if (said.kind === "done") {
      const words = uncut(said.transcript.words, cut.spans);
      return {
        billableSeconds: billed,
        error: null,
        kind: "heard",
        maybeBilled: false,
        transcript: transcriptOf(heard, routed, {
          languageCode: said.transcript.languageCode,
          words,
        }),
        unheard: unheardOf(routed, heard.words, words),
      };
    }
    if (said.later) {
      return { error: said.error, kind: "later" };
    }
    return {
      billableSeconds: said.billed ? billed : 0,
      error: `its Thai turns are missing: ${said.error.slice(0, 200)}`,
      kind: "heard",
      maybeBilled: said.billed,
      transcript: transcriptOf(heard, routed, null),
      unheard: unheardOf(routed, heard.words, []),
    };
  }
}
