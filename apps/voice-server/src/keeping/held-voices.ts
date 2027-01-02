// Whose voices the recordings waiting in the holding store are (docs/plans/2026-12-28-recording-privacy.md, D3 and D4). They
// close into blocks by the cutter's own rule, the speech service on this computer hears each block once, and only what
// each turn sounds like is kept, never its words. Whether the owner is among them is judged again from that every time,
// against today's profiles. Under "My conversations" a conversation with the owner in it enters the archive as if it had
// just come; one without goes 24 hours after all of it was heard, a recording nobody could hear or judge after 7 days.
// ponytail: a recording that crosses from one conversation to another waits until both are decided, then is cut once.
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import { blockFrom, cutToCapture, joinOggOpus, spanOf } from "../cut/index";
import type { Interval } from "../shared/index";
import {
  captureMillis,
  captureRange,
  singleFlight,
  startsOf,
} from "../shared/index";
import { match, readProfiles, sampleRange } from "../speakers/index";
import type { ProfilesByModel } from "../speakers/index";
import type {
  AudioStore,
  HeldBlock,
  HeldRecording,
  HeldVoice,
  WakeMark,
} from "../store/index";
import {
  closeHeldBlock,
  conversationsOver,
  eraseSettled,
  everKeptOnlySomeVoices,
  groupingSource,
  heldAudio,
  heldBlocks,
  heldSince,
  markHeldChecked,
  modelKey,
  ownerHeardAt,
  pendingPressesForSource,
  quietOf,
  record,
  releaseHeld,
  reportError,
  saveHeldVoices,
  saveLetGo,
  saveOwnerHeard,
  settleHeld,
  touchesQuiet,
  waitingRecordings,
  withdrawHeld,
} from "../store/index";
import type { TranscriptionConfig, Unanswered } from "../transcribe/index";
import {
  embedRanges,
  isSpeechServiceTranscribing,
  parseTranscript,
  transcribeBlock,
  transcriptOf,
} from "../transcribe/index";

const HOUR_MS = 3_600_000;
const HEARD_MS = 24 * HOUR_MS;
const UNHEARD_MS = 7 * 24 * HOUR_MS;
const CLIP_SECONDS = 10;

type KeepingConfig = TranscriptionConfig & {
  IDENTITY_RECOGNITION?: "off" | "on";
};
/** What this computer lacks to tell the owner's conversations from others': its own speech service, or the owner's voice. */
function myConversationsNeeds(db: Db, config: KeepingConfig) {
  if (
    !isSpeechServiceTranscribing(config) ||
    config.IDENTITY_RECOGNITION === "off"
  ) {
    return "local_speech" as const;
  }
  return [...readProfiles(db).values()].some(({ people }) =>
    people.some(({ isOwner }) => isOwner)
  )
    ? ("nothing" as const)
    : ("owner_voice" as const);
}

type Answer = "no" | "not checked" | "yes";

/**
 * Whether the owner speaks among a block's voices, by the rules and thresholds that name any voice (never a nearby guess),
 * and when.
 */
export function hasOwner(
  voices: HeldVoice[],
  profiles: ProfilesByModel
): { answer: Answer; at: number[] } {
  const ownerIn = (model: string) =>
    profiles.get(model)?.people.find((p) => p.isOwner)?.personId;
  const models =
    voices.length > 0 ? voices.map(modelKey) : [...profiles.keys()];
  const known = models.filter((model) => ownerIn(model) !== undefined);
  // Not taught yet, or by another version of the model: nobody can say it isn't the owner.
  if (
    known.length === 0 ||
    (voices.length > 0 && known.length < voices.length)
  ) {
    return { answer: "not checked", at: [] };
  }
  const at = [...Map.groupBy(voices, (v) => v.speakerLabel).values()].flatMap(
    (samples) => {
      const { personId, turns } = match(samples, profiles);
      const owner = ownerIn(
        modelKey(samples[0] ?? { modelId: "", modelRevision: "" })
      );
      const own = new Set(
        turns.flatMap((turn) =>
          turn.personId === owner ? [turn.turnIndex] : []
        )
      );
      return samples.flatMap((sample) =>
        personId === owner || own.has(sample.turnIndex) ? [sample.at] : []
      );
    }
  );
  return { answer: at.length > 0 ? "yes" : "no", at };
}

// Busy or not running: every block waits. Any other answer is about this audio, which steps aside for the next.
const refusalOf = (said: Unanswered | null) =>
  said === null || said.error === "identity_busy" || "unreached" in said
    ? null
    : ("refused" as const);

const rangeOf = (recordings: HeldRecording[]) => {
  const ranges = recordings.flatMap(({ map }) => captureRange(map) ?? []);
  return {
    end: Math.max(...ranges.map((r) => r.end)),
    start: Math.min(...ranges.map((r) => r.start)),
  };
};

const byCapture = (recordings: HeldRecording[]) =>
  recordings.toSorted((a, b) => rangeOf([a]).start - rangeOf([b]).start);

// A conversation, or a recording no conversation holds.
interface Place {
  end: number;
  id: string;
  start: number;
}
// The time each of these places has: two part in the middle of the silence between them.
const partsOf = (places: Place[]) =>
  places
    .toSorted((a, b) => a.start - b.start)
    .map(({ id }, i, all) => {
      const between = (a?: Place, b?: Place) => a && b && (a.end + b.start) / 2;
      return {
        id,
        range: [
          between(all[i - 1], all[i]) ?? Number.NEGATIVE_INFINITY,
          between(all[i], all[i + 1]) ?? Number.POSITIVE_INFINITY,
        ] satisfies Interval,
      };
    });

// Where a moment falls in a mapped audio, in seconds: the next kept one, or its end.
const secondsAt = (map: HeldRecording["map"], at: number) => {
  const i = map.segments.findIndex(([, to]) => to > at);
  const [from = 0] = map.segments[i] ?? [];
  return i === -1
    ? Number.POSITIVE_INFINITY
    : ((startsOf(map)[i] ?? 0) + Math.max(0, at - from)) / 1000;
};

export function heldVoices(
  db: Db,
  config: KeepingConfig,
  {
    audio,
    onReleased,
    onSettled,
    wakes,
  }: {
    audio: AudioStore;
    onReleased: () => void;
    onSettled: () => void;
    wakes: () => WakeMark[];
  }
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const isQuiet = (r: HeldRecording) => touchesQuiet(db, r.map, r.sourceId);

  // Whether the owner was heard in it before, but for what a later quiet range covers: a voice note played, say.
  const isOwnerIn = (sourceId: string, place: Place) =>
    ownerHeardAt(db, sourceId, place).some(
      (at) => quietOf(db, sourceId, [at, at + 1]).length === 0
    );
  const quietened = () => waitingRecordings(db).filter(isQuiet);
  // A quiet range that came late: nothing of what it touches is heard, or stays heard.
  async function withdrawQuiet() {
    const touched = quietened();
    for (const recording of touched) {
      await withdrawHeld(db, recording);
      record(db, "held.withdrawn", { recording: recording.id });
    }
    if (touched.length > 0) {
      onSettled();
    }
  }

  const placesOf = (r: HeldRecording): Place[] => {
    const over = conversationsOver(db, r.sourceId, rangeOf([r]));
    return over.length > 0 ? over : [{ ...rangeOf([r]), id: r.id }];
  };
  const allPlacesOf = (recordings: HeldRecording[]) => [
    ...new Map(recordings.flatMap(placesOf).map((p) => [p.id, p])).values(),
  ];
  // Whether it is known where conversations part among these: a phone sends speech before the timeline it is in.
  const isGrouped = (recordings: HeldRecording[]) => {
    const source = groupingSource(db, recordings[0]?.sourceId ?? "");
    return (
      source?.dirtyFrom === null &&
      (source.heardThrough?.getTime() ?? 0) >= rangeOf(recordings).end
    );
  };

  // Closes what is due, and says when the clock may close the next.
  function closeBlocks(now: number) {
    const wakeAts: number[] = [];
    const open = waitingRecordings(db).filter((r) => r.blockId === null);
    for (const [sourceId, own] of Map.groupBy(open, (r) => r.sourceId)) {
      const source = groupingSource(db, sourceId);
      const presses = pendingPressesForSource(db, sourceId);
      const greetings = wakes().filter((w) => w.sourceId === sourceId);
      let rest = byCapture(own);
      while (rest.length > 0) {
        const { last, wakeAt } = blockFrom(
          rest.map((r) => spanOf(r.map)),
          0,
          source?.sentThrough?.getTime() ?? null,
          source?.heardThrough?.getTime() ?? null,
          now,
          presses,
          greetings
        );
        if (last === null) {
          wakeAts.push(...(wakeAt === null ? [] : [wakeAt]));
          break;
        }
        closeHeldBlock(
          db,
          rest.slice(0, last + 1).map((r) => r.id)
        );
        rest = rest.slice(last + 1);
      }
    }
    return wakeAts.length > 0 ? Math.min(...wakeAts) : null;
  }

  // What each clean turn of a block sounds like, as far as it could be read. "refused": this audio can't be heard; null:
  // not now.
  async function hear(
    held: HeldRecording[]
  ): Promise<{ isComplete: boolean; voices: HeldVoice[] } | "refused" | null> {
    const recordings = byCapture(held);
    const parts = await Promise.all(
      recordings.map(async (r) => ({
        audio: (await heldAudio(db, r)) ?? new Uint8Array(),
        map: r.map,
      }))
    );
    const joined = joinOggOpus(parts);
    if (!joined) {
      return "refused";
    }
    const isHeldBack = () => recordings.some(isQuiet);
    if (isHeldBack()) {
      return null;
    }
    const said = await transcribeBlock(
      config,
      joined.audio,
      undefined,
      "ordinary",
      { languages: false, localOnly: true }
    );
    if ("error" in said) {
      return refusalOf(said);
    }
    const { transcript } = parseTranscript(transcriptOf(said.heard, [], null));
    // A turn that goes on across two conversations is measured in each on its own.
    const talks = partsOf(allPlacesOf(recordings)).map(
      ({ range: [from, to] }): Interval => [
        secondsAt(joined.map, from),
        secondsAt(joined.map, to),
      ]
    );
    const wanted = transcript.turns
      .flatMap(({ speakerId }, i) =>
        talks.flatMap((talk) => {
          const range = sampleRange(transcript, i, undefined, talk);
          return range && speakerId !== null
            ? [{ range, speakerLabel: speakerId }]
            : [];
        })
      )
      .map((turn, turnIndex) => ({ ...turn, turnIndex }));
    const result = await embedRanges(
      config,
      joined.audio,
      wanted.map(({ range }) => range),
      isHeldBack,
      "ordinary",
      { keepsPartial: true }
    );
    if (!(result && "embeddings" in result)) {
      return refusalOf(result);
    }
    // It may have come while the last voices were read.
    if (isHeldBack()) {
      return null;
    }
    const voices = wanted.flatMap(({ range, ...turn }, i) => {
      const e = result.embeddings[i];
      return e
        ? [
            {
              ...turn,
              ...e,
              at: captureMillis(joined.map, (range[0] + range[1]) / 2) ?? 0,
              durationSeconds: Math.min(e.durationSeconds, range[1] - range[0]),
            },
          ]
        : [];
    });
    return { isComplete: voices.length === wanted.length, voices };
  }

  // Whether the owner is among these voices of a block. One nobody could read may be theirs, so without it only a yes is
  // an answer.
  function answerOf(
    block: HeldBlock | undefined,
    voices: HeldVoice[] | null | undefined,
    profiles: ProfilesByModel
  ): ReturnType<typeof hasOwner> {
    const said = voices ? hasOwner(voices, profiles) : null;
    return said && (said.answer === "yes" || block?.refusedAt === null)
      ? said
      : { answer: "not checked", at: [] };
  }

  // Each block not heard yet, one at a time. One that was refused, or some of its voices, is tried again each hour.
  async function hearBlocks() {
    if (config.IDENTITY_RECOGNITION === "off") {
      return;
    }
    const recordings = Map.groupBy(waitingRecordings(db), (r) => r.blockId);
    for (const block of heldBlocks(db)) {
      const { id, refusedAt, voices } = block;
      const isDue = refusedAt
        ? clock().getTime() - refusedAt.getTime() >= HOUR_MS
        : voices === null;
      if (!isDue) {
        continue;
      }
      const own = recordings.get(id);
      if (!own || !isGrouped(own)) {
        continue;
      }
      const said = await hear(own);
      if (said === null) {
        return;
      }
      if (said === "refused") {
        saveHeldVoices(db, id, null, false);
      } else {
        saveHeldVoices(db, id, said.voices, said.isComplete);
      }
      record(db, said === "refused" ? "held.refused" : "held.heard", {
        block: id,
      });
    }
  }

  // What becomes of each waiting recording now: which times of it enter the archive, none of it (it is deleted), or null
  // (it waits).
  function judge(now: number) {
    const profiles = readProfiles(db);
    // The 24 hours run from the first check that could tell.
    for (const block of heldBlocks(db)) {
      if (
        !block.checkedAt &&
        block.refusedAt === null &&
        answerOf(block, block.voices, profiles).answer !== "not checked"
      ) {
        markHeldChecked(db, block.id);
      }
    }
    const blocks = new Map(heldBlocks(db).map((b) => [b.id, b]));
    const waiting = waitingRecordings(db);
    // What each block says of each place it lies over.
    const said = [...Map.groupBy(waiting, (r) => r.blockId ?? r.id)].flatMap(
      ([key, recordings]) => {
        const block = blocks.get(key);
        return partsOf(allPlacesOf(recordings)).map(
          ({ id, range: [from, to] }) => {
            const voices = block?.voices?.filter(
              ({ at }) => at >= from && at < to
            );
            const own = recordings.filter((r) =>
              placesOf(r).some((p) => p.id === id)
            );
            const heard = answerOf(block, voices, profiles);
            // Deleted on the owner's word: as one heard long ago, unless the owner turns out to speak in it.
            const isLetGo =
              heard.answer !== "yes" &&
              own.every((r) => r.letGo.some((at) => at >= from && at < to));
            return {
              ...heard,
              ...(isLetGo && { answer: "no" as const }),
              checkedAt: isLetGo ? 0 : (block?.checkedAt?.getTime() ?? now),
              id,
              key,
              range: [from, to] satisfies Interval,
              recordings: own,
              sourceId: recordings[0]?.sourceId ?? "",
              voices: voices ?? [],
            };
          }
        );
      }
    );
    return { said, waiting };
  }

  function decide(now: number) {
    const { said, waiting } = judge(now);
    const since = heldSince(db);
    for (const { at, sourceId } of said.filter((one) => one.at.length > 0)) {
      saveOwnerHeard(db, sourceId, at);
    }
    const byPlace = Map.groupBy(said, ({ id }) => id);
    const verdictOf = (sourceId: string, place: Place) => {
      const all = byPlace.get(place.id) ?? [];
      if (
        all.some(({ answer }) => answer === "yes") ||
        isOwnerIn(sourceId, place)
      ) {
        return "kept";
      }
      return all.every(
        ({ answer, checkedAt }) =>
          answer === "no" && now - checkedAt >= HEARD_MS
      )
        ? "gone"
        : null;
    };
    return waiting.map((recording) => {
      const places = placesOf(recording);
      const verdicts = new Map(
        places.map((p) => [p.id, verdictOf(recording.sourceId, p)])
      );
      const isUnheard = said.some(
        ({ answer, id, key }) =>
          key === (recording.blockId ?? recording.id) &&
          verdicts.has(id) &&
          answer === "not checked"
      );
      const isOld =
        now - (since.get(recording.id)?.getTime() ?? now) >= UNHEARD_MS;
      const kept = partsOf(places).filter(
        ({ id }) => verdicts.get(id) === "kept"
      );
      const isDecided =
        [...verdicts.values()].every((v) => v !== null) || (isUnheard && isOld);
      const canEnter = kept.length === 0 || isGrouped([recording]);
      return {
        isOld,
        kept:
          isDecided && canEnter
            ? kept.length === places.length
              ? ("all" as const)
              : kept.map((part) => part.range)
            : null,
        recording,
      };
    });
  }

  // The conversations that wait with a voice in them that isn't known as the owner's, newest first, and those nobody could
  // check for an hour. Each part of one is a block's.
  function strangers() {
    const now = clock().getTime();
    const { said } = judge(now);
    const since = heldSince(db);
    return [...Map.groupBy(said, ({ id }) => id)]
      .flatMap(([id, parts]) => {
        const recordings = parts.flatMap((part) => part.recordings);
        const { end, start } = rangeOf(recordings);
        const isUnheard = parts.some(({ answer }) => answer === "not checked");
        const cameAt = recordings.map((r) => since.get(r.id)?.getTime() ?? now);
        const [from, to] = parts[0]?.range ?? [start, end];
        const place = {
          end: Math.min(end, to),
          id,
          start: Math.max(start, from),
        };
        const isShown = isUnheard
          ? now - Math.min(...cameAt) >= HOUR_MS
          : parts.some(({ voices }) => voices.length > 0);
        return !isShown ||
          parts.some(
            ({ answer, checkedAt, sourceId }) =>
              answer === "yes" || checkedAt === 0 || isOwnerIn(sourceId, place)
          )
          ? []
          : [
              {
                ...place,
                goesAt: isUnheard
                  ? Math.max(...cameAt) + UNHEARD_MS
                  : Math.max(...parts.map((part) => part.checkedAt)) + HEARD_MS,
                isUnheard,
                parts,
              },
            ];
      })
      .toSorted((a, b) => b.start - a.start);
  }
  const strangerOf = (id: string) => strangers().find((one) => one.id === id);

  // Whether something of it entered.
  async function release(
    { isOld, recording }: ReturnType<typeof decide>[number],
    kept: Interval[] | "all"
  ) {
    const bytes = await heldAudio(db, recording);
    if (!bytes) {
      // Its audio stays unreadable: whoever still has its pages sends them again.
      if (isOld) {
        await withdrawHeld(db, recording);
      }
      return false;
    }
    const whole = { audio: bytes, map: recording.map };
    const part = kept === "all" ? whole : cutToCapture(whole, kept);
    if (!part) {
      await settleHeld(db, [recording.id], "deleted");
      return false;
    }
    // Anything may come while its audio is read and written (a quiet range, a regroup): it enters only if it still would.
    const isStillKept = () =>
      quietened().length === 0 &&
      Bun.deepEquals(
        decide(clock().getTime()).find((d) => d.recording.id === recording.id)
          ?.kept,
        kept
      );
    const isIn = await releaseHeld(db, audio, recording, part, isStillKept);
    if (isIn) {
      record(db, "held.released", { recording: recording.id });
    }
    return isIn;
  }

  const round = singleFlight(async () => {
    await eraseSettled(db);
    await withdrawQuiet();
    const wakeAt = closeBlocks(clock().getTime());
    clearTimeout(timer);
    if (wakeAt !== null) {
      timer = setTimeout(poke, wakeAt - clock().getTime());
      timer.unref();
    }
    await hearBlocks();
    // One came meanwhile: another round takes back what it touches, and hears the rest of its block, before anything goes.
    // No wait from here to the ledger, so none can come between.
    if (quietened().length > 0) {
      poke();
      return;
    }
    const decided = decide(clock().getTime());
    const due = decided.flatMap(({ kept, recording }) =>
      kept?.length === 0 ? [recording.id] : []
    );
    if (due.length > 0) {
      await settleHeld(db, due, "deleted");
      record(db, "held.deleted", { recordings: due.length });
      onSettled();
    }
    let entered = 0;
    for (const one of decided) {
      const entersNow =
        one.kept !== null &&
        one.kept.length > 0 &&
        (await release(one, one.kept));
      if (entersNow) {
        entered += 1;
      }
    }
    if (entered > 0) {
      await eraseSettled(db);
      onReleased();
      onSettled();
    }
  });
  // Everyone's voice kept since ever: nothing can wait, and nothing is looked up.
  const pass = () => (everKeptOnlySomeVoices() ? round() : Promise.resolve());
  function poke() {
    pass().catch((error: unknown) => reportError(db, "held voices", error));
  }
  // A few seconds of the longest voice of a waiting conversation, or its beginning when nobody could be heard in it, and
  // the words in them: read here now, kept nowhere. Null when it waits no more or can't be read.
  async function listen(id: string) {
    const parts = strangerOf(id)?.parts ?? [];
    const recordings = parts.flatMap((part) => part.recordings);
    const longest = parts
      .flatMap(({ voices }) => voices)
      .toSorted((a, b) => b.durationSeconds - a.durationSeconds)[0];
    const from =
      longest === undefined
        ? Math.max(
            rangeOf(recordings).start,
            Math.min(...parts.map(({ range }) => range[0]))
          )
        : longest.at - (longest.durationSeconds * 1000) / 2;
    const length = Math.min(
      (longest?.durationSeconds ?? CLIP_SECONDS) * 1000,
      CLIP_SECONDS * 1000
    );
    const middle = longest?.at ?? from;
    const recording = recordings.find(({ map }) =>
      map.segments.some(([start, end]) => middle >= start && middle < end)
    );
    const bytes = recording && (await heldAudio(db, recording));
    const clip =
      bytes &&
      cutToCapture({ audio: bytes, map: recording.map }, [
        [from, from + length],
      ]);
    if (!clip) {
      return null;
    }
    const heard = await transcribeBlock(
      config,
      clip.audio,
      undefined,
      "ordinary",
      { languages: false, localOnly: true }
    );
    // It may have been taken back, or decided, while it was read.
    if (strangerOf(id) === undefined) {
      return null;
    }
    return {
      audio: clip.audio,
      words:
        "error" in heard
          ? null
          : parseTranscript(transcriptOf(heard.heard, [], null))
              .transcript.turns.map(({ text }) => text)
              .join(" ")
              .trim() || null,
    };
  }

  // The owner's word on a waiting conversation: kept as one they spoke in, or deleted now. False when it waits no more.
  async function answer(id: string, isKept: boolean) {
    const one = strangerOf(id);
    if (!one) {
      return false;
    }
    for (const { range, recordings, sourceId, voices } of one.parts) {
      const moments = recordings.map((recording) => {
        const { end, start } = rangeOf([recording]);
        return {
          at: (Math.max(start, range[0]) + Math.min(end, range[1])) / 2,
          recording,
        };
      });
      if (isKept) {
        saveOwnerHeard(db, sourceId, [
          ...moments.map(({ at }) => at),
          ...voices.map(({ at }) => at),
        ]);
      } else {
        for (const { at, recording } of moments) {
          saveLetGo(db, recording.id, at);
        }
      }
    }
    record(db, isKept ? "held.kept" : "held.let_go", {
      recordings: one.parts.flatMap((part) => part.recordings).length,
    });
    await pass();
    return true;
  }
  return {
    answer,
    listen: (id: string) =>
      everKeptOnlySomeVoices() ? listen(id) : Promise.resolve(null),
    pass,
    poke,
    /** What this computer lacks to keep only his conversations. */
    needs: () => myConversationsNeeds(db, config),
    strangers: () => (everKeptOnlySomeVoices() ? strangers() : []),
    stop: () => round.idle().then(() => clearTimeout(timer)),
  };
}
export type HeldVoices = ReturnType<typeof heldVoices>;
