// A chat voice note heard for Life: its words by the speech service, Thai turns by Scribe, as a
// recording's block is (route-turns.ts); with no speech service set, all of it by Scribe. Nothing of
// the audio is kept; one row per note (`voice_note_hearings`) makes its Scribe send happen once. Its words come with
// their times (`TimedWords`), what the phone lights as the note plays: a note stored before times were kept is heard
// again once, when asked.
import { randomUUID } from "node:crypto";
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type { voiceNoteHearings } from "@voice/db/schema/voice-note-hearings";
import {
  blockKeyterms,
  claimNewHearing,
  claimOldHearing,
  deleteUnsentHearing,
  readHeardNote,
  record,
  restoreHeardNote,
  saveHeardNote,
} from "../store/index";
import type { TranscriptionConfig } from "./config";
import { parseTranscript } from "./elevenlabs";
import type { HeardRoute } from "./hear-routed";
import { hearFirst, hearRouted, textFrom } from "./hear-routed";
import type { JobWorker } from "./jobs";
import { timedWords } from "./transcript";

/** A claim younger than this is a send under way: the same note asked again waits. */
const IN_FLIGHT_MS = 5 * 60 * 1000;

export interface Words {
  text: string;
  words: ReturnType<typeof timedWords>;
}
/** A voice note heard: its words (`voice-note words` in the glossary) or why it was not given now. */
export type VoiceNoteHearing = Words | { invalid: boolean; message: string };
type Hearing = typeof voiceNoteHearings.$inferSelect;
const busy = (message: string): VoiceNoteHearing => ({
  invalid: false,
  message,
});
// Life waits 180 s for the words, most of it for the speech service: a Scribe slot now, or busy.
const SLOT_WAIT_MS = 0;

/** A transcript in Scribe's shape as the note's words: its text and each word's times in ms from the note's start. */
export function wordsOf(raw: unknown): Words {
  const { words } = parseTranscript(raw).transcript;
  const timed = words.map((w) => ({
    ...w,
    end: Math.round(w.end * 1000),
    start: Math.round(w.start * 1000),
  }));
  return { text: textFrom(raw), words: timedWords(timed, 0) };
}

/** The hearing of chat voice notes: a note asked before is replayed, a new one heard and its Scribe send claimed once. */
export function voiceNoteHearing({
  config,
  db,
  worker,
}: {
  config: TranscriptionConfig;
  db: Db;
  worker: JobWorker;
}) {
  /** Settles a claimed note with its words and what it took (`spent`; none for a lost answer: it may have been billed), and answers them. */
  const settle = (
    key: string,
    said: Words,
    spent: Partial<{
      billableSeconds: number | null;
      route: HeardRoute;
      seconds: number;
    }> = {}
  ) => {
    saveHeardNote(db, key, {
      ...spent,
      doneAt: clock(),
      text: said.text,
      words: said.words,
    });
    return said;
  };

  /** A note asked before: its words, or busy while its send is under way; none when new, or heard before word times were kept. */
  const replayOf = (
    claimed: Hearing | undefined
  ): VoiceNoteHearing | undefined => {
    if (!claimed) {
      return;
    }
    if (claimed.doneAt) {
      return claimed.words
        ? { text: claimed.text ?? "", words: claimed.words }
        : undefined;
    }
    // A lost answer or a crash mid-send: never sent again, its local words stand, untimed.
    return clock().getTime() - claimed.claimedAt.getTime() < IN_FLIGHT_MS
      ? busy("this note is being heard")
      : settle(claimed.key, { text: claimed.localText, words: [] });
  };

  /**
   * The claim before a Scribe send: a new row, or a note heard before word times were kept (`again`) claimed anew, once.
   * True when this ask holds it.
   */
  const claim = (key: string, localText: string, again: Hearing | undefined) =>
    again
      ? claimOldHearing(db, key, { claimedAt: clock(), doneAt: null })
          .length === 1
      : claimNewHearing(db, { key, localText }).length === 1;

  /**
   * A new note: heard first (`hearFirst`), then Scribe for its routed turns, claimed first. Its
   * answer is stored (or a claim Scribe surely did not bill dropped) while it holds its Scribe slot.
   * `signal`: the caller left, so nothing more is sent for it.
   */
  async function hearNote(
    bytes: Uint8Array,
    {
      again,
      at,
      key,
      seconds,
      signal,
    }: {
      again: Hearing | undefined;
      at: string;
      key: string;
      seconds: number;
      signal: AbortSignal;
    }
  ): Promise<VoiceNoteHearing> {
    const said = await hearFirst({ config, db }, bytes, seconds, {
      at: new Date(at),
      priority: "ordinary",
      signal,
    });
    if ("error" in said) {
      return said.error === "invalid_audio"
        ? { invalid: true, message: said.message }
        : busy("the speech service is busy or off");
    }
    const { heard: firstHeard, route, routed, text: localText } = said;
    if (routed.length === 0 && said.transcript) {
      record(db, "voice_note.heard", { route: "local", seconds });
      // A note heard before word times were kept, heard on this Mac alone this time: its times are kept now.
      return again
        ? settle(key, wordsOf(said.transcript), { route })
        : wordsOf(said.transcript);
    }
    const heard = await hearRouted({ config, db }, bytes, firstHeard, routed, {
      keyterms: blockKeyterms(db),
      ref: { voiceNote: key.slice(0, 12) },
      send: (post) =>
        worker.paidSend(
          `voice-note:${randomUUID()}`,
          { priority: "ordinary", signal, waitMs: SLOT_WAIT_MS },
          () =>
            claim(key, localText, again) ? null : "this note is being heard",
          post
        ),
      settle: (outcome) => {
        if (outcome.kind === "later") {
          // Nothing was taken or billed: the claim goes (a note heard before stays as it was), it may be sent again.
          if (again) {
            restoreHeardNote(db, key, { doneAt: again.doneAt });
          } else {
            deleteUnsentHearing(db, key);
          }
          return;
        }
        // A send Scribe may have billed without saying: its seconds are not known to be billed.
        const billed = outcome.maybeBilled ? null : outcome.billableSeconds;
        const spent = {
          // ponytail: a note heard again adds its seconds to its first hearing's, dated now; one row per note.
          billableSeconds:
            again && billed !== null
              ? (again.billableSeconds ?? 0) + billed
              : billed,
          route,
          seconds,
        };
        record(db, "voice_note.heard", {
          ...spent,
          billableSeconds: outcome.billableSeconds,
        });
        settle(key, wordsOf(outcome.transcript), spent);
      },
    });
    return heard.kind === "heard"
      ? wordsOf(heard.transcript)
      : busy(heard.error);
  }

  return async (
    bytes: Uint8Array,
    ask: { at: string; key: string; seconds: number; signal: AbortSignal }
  ): Promise<VoiceNoteHearing> => {
    const stored = readHeardNote(db, ask.key);
    return (
      replayOf(stored) ?? (await hearNote(bytes, { ...ask, again: stored }))
    );
  };
}
