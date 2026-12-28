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
import { captureRange, singleFlight } from "../shared/index";
import {
  match,
  type ProfilesByModel,
  readProfiles,
  sampleRange,
} from "../speakers/index";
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
  isPartReleased,
  keepsOnlyAgreed,
  markHeldChecked,
  modelKey,
  pendingPressesForSource,
  record,
  releaseHeld,
  reportError,
  saveHeldVoices,
  settleHeld,
  touchesQuiet,
  waitingRecordings,
  withdrawHeld,
} from "../store/index";
import type { TranscriptionConfig, Unanswered } from "../transcribe/index";
import {
  captureMillis,
  embedRanges,
  parseTranscript,
  transcribeBlock,
  transcriptOf,
} from "../transcribe/index";

const HOUR_MS = 3_600_000;
const HEARD_MS = 24 * HOUR_MS;
const UNHEARD_MS = 7 * 24 * HOUR_MS;

type KeepingConfig = TranscriptionConfig & {
  IDENTITY_RECOGNITION?: "off" | "on";
};
type Answer = "no" | "not checked" | "yes";

/** Whether the owner speaks among a block's voices, by the rules and thresholds that name any voice (never a nearby guess). */
export function hasOwner(
  voices: HeldVoice[],
  profiles: ProfilesByModel
): Answer {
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
    return "not checked";
  }
  const isOwner = [...Map.groupBy(voices, (v) => v.speakerLabel).values()].some(
    (samples) => {
      const { personId, turns } = match(samples, profiles);
      const owner = ownerIn(
        modelKey(samples[0] ?? { modelId: "", modelRevision: "" })
      );
      return (
        personId === owner || turns.some((turn) => turn.personId === owner)
      );
    }
  );
  return isOwner ? "yes" : "no";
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
    const wanted = transcript.turns.flatMap(({ speakerId }, turnIndex) => {
      const range = sampleRange(transcript, turnIndex);
      return range && speakerId !== null
        ? [{ range, speakerLabel: speakerId, turnIndex }]
        : [];
    });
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
  ): Answer {
    const answer = voices ? hasOwner(voices, profiles) : "not checked";
    return answer === "yes" || block?.refusedAt === null
      ? answer
      : "not checked";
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
      if (!own) {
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

  const placesOf = (r: HeldRecording): Place[] => {
    const over = conversationsOver(db, r.sourceId, rangeOf([r]));
    return over.length > 0 ? over : [{ ...rangeOf([r]), id: r.id }];
  };
  // Where conversations part is known for this time, or never will be.
  const isGrouped = ({ sourceId }: HeldRecording, end: number) => {
    const source = groupingSource(db, sourceId);
    return (
      !source ||
      (source.dirtyFrom === null &&
        (source.heardThrough?.getTime() ?? 0) >= end)
    );
  };

  // What becomes of each waiting recording now: which times of it enter the archive, none of it (it is deleted), or null
  // (it waits).
  function decide(now: number) {
    const profiles = readProfiles(db);
    const since = heldSince(db);
    // The 24 hours run from the first check that could tell.
    for (const block of heldBlocks(db)) {
      if (
        !block.checkedAt &&
        block.refusedAt === null &&
        answerOf(block, block.voices, profiles) !== "not checked"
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
        const places = new Map(
          recordings.flatMap(placesOf).map((place) => [place.id, place])
        );
        return partsOf([...places.values()]).map(
          ({ id, range: [from, to] }) => ({
            answer: answerOf(
              block,
              block?.voices?.filter(({ at }) => at >= from && at < to),
              profiles
            ),
            checkedAt: block?.checkedAt?.getTime() ?? now,
            id,
            key,
          })
        );
      }
    );
    const byPlace = Map.groupBy(said, ({ id }) => id);
    const verdictOf = (sourceId: string, place: Place) => {
      const all = byPlace.get(place.id) ?? [];
      if (
        all.some(({ answer }) => answer === "yes") ||
        isPartReleased(db, sourceId, place)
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
      const range = rangeOf([recording]);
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
      // Of a recording for people who agreed only each voice may enter, never a conversation: it waits.
      const canEnter =
        kept.length === 0 ||
        (!keepsOnlyAgreed(range) && (isGrouped(recording, range.end) || isOld));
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

  // Whether something of it entered.
  async function release(
    recording: HeldRecording,
    kept: Interval[] | "all",
    isOld: boolean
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
    if (isQuiet(recording)) {
      // It came while the audio was read: the next round takes the recording back.
      poke();
      return false;
    }
    const isIn = await releaseHeld(db, audio, recording, part);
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
    for (const { isOld, kept, recording } of decided) {
      const entersNow =
        kept !== null &&
        kept.length > 0 &&
        (await release(recording, kept, isOld));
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
  return {
    pass,
    poke,
    stop: () => round.idle().then(() => clearTimeout(timer)),
  };
}
export type HeldVoices = ReturnType<typeof heldVoices>;
