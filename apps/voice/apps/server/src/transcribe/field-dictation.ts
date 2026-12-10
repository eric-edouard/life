// A field's dictation on the phone: the owner's words, heard while he waits at the field, ahead of
// every other request. The speech service hears it where one is set (its interactive place), Scribe
// only the turns it routes as Thai; with no speech service set, all of it goes to Scribe. The voice server
// keeps no audio and no words, only operational events (its length, route, billable seconds, turns
// left unheard, Scribe's outcome); Scribe keeps what it is sent under its ordinary policy (zero
// retention is enterprise-only). Its words are whole or not given: a lost or partial answer is said
// again (the phone shows "Not written. Please say it again."), never asked of Scribe twice. An
// answer the phone stopped waiting for (a stalled Mac) is kept in memory ten minutes by the
// recording's hash: his Try again sends the same bytes and gets it, never a second hearing.
import { randomUUID } from "node:crypto";
import { clock } from "@life/server/src/core/clock";
import { digest } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import type { Config } from "../shared/config";
import { record } from "../store/events";
import { blockKeyterms } from "../store/vocabulary";
import { hearFirst, hearRouted, textFrom } from "./hear-routed";
import type { JobWorker } from "./jobs";

// The owner waits at the field: a Scribe slot frees when any send ends, and dictation goes first.
const SLOT_WAIT_MS = 60_000;
// How long a hearing answers the same recording again: past the phone's own wait, in memory only.
const ANSWER_KEPT_MS = 10 * 60_000;
export type Said =
  | { text: string }
  | {
      error: "identity_busy" | "invalid_audio" | "transcription_failed";
      message: string;
    };

/** A field's dictation heard, once per recording: made once with the routes, its hearings are kept in memory. */
export function fieldDictation({
  config,
  db,
  worker,
}: {
  config: Config;
  db: Db;
  worker: JobWorker;
}) {
  const hearings = new Map<string, Promise<Said>>();
  // One hearing per recording: run to its end even when the phone hung up, so a repeat of the same
  // bytes joins it or gets its answer; one that billed nothing (busy) or threw is forgotten at once.
  function hearOnce(bytes: Uint8Array, seconds: number, since: number) {
    const key = digest("sha256", bytes, 64);
    const kept = hearings.get(key);
    if (kept) {
      return kept;
    }
    const hearing = hear(bytes, {
      seconds,
      signal: new AbortController().signal,
      since,
    });
    hearings.set(key, hearing);
    const forget = () => hearings.delete(key);
    hearing.then(
      (said) =>
        "error" in said && said.error === "identity_busy"
          ? forget()
          : setTimeout(forget, ANSWER_KEPT_MS).unref(),
      forget
    );
    return hearing;
  }

  async function hear(
    bytes: Uint8Array,
    {
      seconds,
      signal,
      since,
    }: { seconds: number; signal: AbortSignal; since: number }
  ): Promise<Said> {
    const sentAt = performance.now();
    const said = await hearFirst({ config, db }, bytes, seconds, {
      at: clock(),
      priority: "interactive",
      signal,
    });
    if ("error" in said) {
      return said.error === "invalid_audio"
        ? { error: "invalid_audio", message: said.message }
        : {
            error: "identity_busy",
            message: "the speech service is busy or off",
          };
    }
    // Where the wait went: `totalMs` the request's arrival (its body read included), `speechMs` the
    // speech service's part, so a slow dictation shows its stage (the Mac's load or the phone's upload).
    const timings = {
      speechMs: Math.round(performance.now() - sentAt),
      totalMs: Math.round(performance.now() - since),
    };
    if (said.routed.length === 0) {
      record(db, "dictation.heard", { route: "local", seconds, ...timings });
      return { text: said.text };
    }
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
            { priority: "interactive", signal, waitMs: SLOT_WAIT_MS },
            () => null,
            post
          ),
        settle: (outcome) => {
          if (outcome.kind === "heard") {
            record(db, "dictation.heard", {
              billableSeconds: outcome.billableSeconds,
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
    // A failed Scribe send, or a routed turn left without its words (answered nothing for it, or its
    // audio could not be cut), is never filled in later: the owner says it again.
    return heard.error !== null || heard.unheard > 0
      ? {
          error: "transcription_failed",
          message: "some of its words are missing",
        }
      : { text: textFrom(heard.transcript) };
  }

  return hearOnce;
}
