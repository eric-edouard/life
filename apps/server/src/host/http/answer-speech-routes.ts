import { Hono } from "hono";
import { z } from "zod";

import { readAgentServiceStore } from "../../agent-service-reads/agent-service-read";
import {
  isGoneOf,
  threadEntriesShownOf,
  wakeCandidatesOf,
} from "../../agent-service-reads/thread-reads";
import { clock, MIN, SECOND } from "../../core/clock";
import { foldersOf, onFileChange } from "../../core/file-trigger";
import { AGENT_SERVICE_STORE } from "../../core/paths";
import { WAKE_TOLERANCE_MS } from "../../core/quiet";
import { deletionsNow } from "../../memory/corrections/corrections";
import { soleVoice } from "../../plugins/voice-backend";
import { isoDateTime } from "../../records/fields";
import { blockSplitter } from "../../wire/answer-blocks";
import { HEADERS, liftIdleLimit, text } from "../connector/connector-http";
import { isPairedToken } from "../connector/oauth-store";
import {
  rootWakeOf,
  spokenAsksOf,
  threadErrorOf,
} from "../life-thread/life-thread";
import type { Admitted } from "./auth";
import { requireOwnerRoute } from "./auth";

const Query = z
  .object({
    wakeStart: isoDateTime,
    afterEntry: z.coerce.number().int().positive().optional(),
  })
  .strict();
type Answer = { entry: number; reply: number; words: string };
type State = Answer | "missing" | "wait" | "stop";

// A visual's HTML and the data behind interactive blocks are not spoken words.
function speechWordsOf(answer: string) {
  const parts: string[] = [];
  const splitter = blockSplitter({
    words: (text) => {
      parts.push(text);
    },
    block: () => {
      parts.push("\n");
    },
  });
  splitter.push(answer);
  splitter.end();
  return parts.join("").trim();
}

// The connector owns the plugin. Only the agent service writes the thread.
function readerOf({ wakeStart, afterEntry }: z.infer<typeof Query>) {
  const recorded: ReturnType<typeof spokenAsksOf> = new Map();
  const matches = (start?: string | null) =>
    start !== undefined &&
    start !== null &&
    Math.abs(Date.parse(start) - Date.parse(wakeStart)) <= WAKE_TOLERANCE_MS;
  return (): State => {
    const read = readAgentServiceStore<State>((db) => {
      const rows = wakeCandidatesOf(db);
      const direct = rows.findIndex((row) => matches(row.wakeStart));
      // Newest first: only a recorded follow-up newer than the phone's own entry can take its place.
      const newer = direct === -1 ? rows : rows.slice(0, direct);
      const missing = newer.filter(
        (row) =>
          row.wakeStart === null &&
          row.askKey !== null &&
          !recorded.has(row.askKey)
      );
      if (missing.length) {
        for (const [key, ask] of spokenAsksOf(missing, { busyMs: 0 }))
          recorded.set(key, ask);
      }
      const id = (
        newer.find((row) => matches(rootWakeOf(row, recorded))) ?? rows[direct]
      )?.id;
      if (id === undefined) return "missing";
      const shown = threadEntriesShownOf(
        db,
        afterEntry !== undefined ? [id, afterEntry] : [id]
      );
      const current = shown.find((r) => r.entry.id === id);
      if (!current?.reply) return "stop";
      const { entry, reply } = current;
      const gone = deletionsNow().refs;
      if (
        [entry, reply].some(
          (e) => isGoneOf(gone, e) || threadErrorOf(db, e, clock()) !== null
        )
      )
        return "stop";
      if (afterEntry !== undefined && id <= afterEntry) return "missing";
      if (entry.answered_at === null || reply.answered_at === null)
        return "wait";
      if (reply.answer === null || reply.answer.trim() === "") return "stop";
      if (
        afterEntry !== undefined &&
        shown.find((r) => r.entry.id === afterEntry)?.reply?.id === reply.id
      )
        return "missing";
      return { entry: id, reply: reply.id, words: reply.answer };
    }, "missing");
    return read.state === "ok" ? read.value : "stop";
  };
}

export const answerSpeechRoutes = () =>
  new Hono<Admitted>().get(
    "/life-answer-speech",
    requireOwnerRoute("phone", { macLink: true }),
    (c) => {
      const query = Query.safeParse(c.req.query());
      if (!query.success) return text("invalid wake", 400);
      const speak = soleVoice();
      if (!speak) return new Response(null, { status: 204, headers: HEADERS });
      liftIdleLimit(c);
      const auth = c.get("auth");
      const request = c.req.raw.signal;
      const read = readerOf(query.data);
      const call = new AbortController();
      const encoder = new TextEncoder();
      let cancel: () => void;
      const body = new ReadableStream<Uint8Array>(
        {
          cancel() {
            cancel();
          },
          start(controller) {
            let answer: Answer | undefined;
            let heard = false;
            let unwatch: (() => void) | undefined;
            let timer: ReturnType<typeof setTimeout>;
            let noNews: ReturnType<typeof setTimeout>;
            const emit = (kind: string, pcm?: string) =>
              controller.enqueue(
                encoder.encode(
                  `${JSON.stringify({ kind, entry: answer?.entry, pcm })}\n`
                )
              );
            const finish = (kind?: "stop" | "end") => {
              if (call.signal.aborted) return;
              call.abort();
              clearTimeout(timer);
              clearTimeout(noNews);
              unwatch?.();
              request.removeEventListener("abort", cancel);
              if (kind) {
                emit(kind);
                controller.close();
              }
            };
            cancel = () => finish();
            request.addEventListener("abort", cancel, { once: true });
            if (request.aborted) {
              cancel();
              return;
            }
            const check = (): boolean | void => {
              if (call.signal.aborted) return false;
              try {
                if (
                  soleVoice() !== speak ||
                  !isPairedToken(auth.clientId, auth.extra ?? {})
                )
                  return finish("stop");
                const state = read();
                if (state === "stop") return finish("stop");
                if (answer) {
                  if (
                    typeof state !== "object" ||
                    state.entry !== answer.entry ||
                    state.reply !== answer.reply ||
                    state.words !== answer.words
                  )
                    return finish("stop");
                  return true;
                }
                if (state === "missing") return false;
                clearTimeout(noNews);
                if (state === "wait") return false;
                const words = speechWordsOf(state.words);
                if (!words) return finish("stop");
                answer = state;
                void speak(words, call.signal, (pcm) => {
                  if (
                    check() !== true ||
                    (controller.desiredSize ?? 0) < pcm.length + 128
                  )
                    return false;
                  emit("sound", pcm);
                  heard = true;
                  return true;
                })
                  .then(() => {
                    if (check() === true) finish(heard ? "end" : "stop");
                  })
                  .catch(() => finish("stop"));
              } catch {
                finish("stop");
              }
              return false;
            };
            // SpokenAskState.noNewsAfter until the entry arrives, answeringStaleAfter overall.
            const remaining = Math.min(
              10 * MIN,
              (auth.expiresAt ?? Infinity) * SECOND - clock().getTime()
            );
            if (remaining <= 0) {
              finish("stop");
              return;
            }
            timer = setTimeout(() => finish("stop"), remaining);
            noNews = setTimeout(() => finish("stop"), 3 * MIN);
            const [store] = foldersOf([
              AGENT_SERVICE_STORE,
              `${AGENT_SERVICE_STORE}-wal`,
            ]);
            if (!store) {
              finish("stop");
              return;
            }
            unwatch = onFileChange({
              ...store,
              job: "answer-speech",
              debounceMs: 20,
              statEveryMs: 100,
              fallbackMs: 5 * SECOND,
              run: () => {
                check();
              },
            });
            if (call.signal.aborted) unwatch();
          },
        },
        new ByteLengthQueuingStrategy({ highWaterMark: 512 * 1024 })
      );
      return new Response(body, {
        headers: {
          ...HEADERS,
          "content-type": "application/x-ndjson",
        },
      });
    }
  );
