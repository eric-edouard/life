// Whose voices the recordings waiting in the holding store are (docs/plans/2026-12-28-recording-privacy.md, D3 and D4). They
// close into blocks by the cutter's own rule, the speech service on this computer hears each block once, and only what
// each turn sounds like is kept, never its words. Whether the owner is among them is judged again from that every time,
// against today's profiles. A conversation without the owner goes 24 hours after all of it was heard, a recording nobody
// could hear or judge after 7 days, and a conversation with the owner in it stays.
import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";

import { blockFrom, joinOggOpus, spanOf } from "../cut/index";
import { captureRange, singleFlight } from "../shared/index";
import {
  match,
  type ProfilesByModel,
  readProfiles,
  sampleRange,
} from "../speakers/index";
import type {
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
  pendingPressesForSource,
  record,
  reportError,
  saveHeldVoices,
  settleHeld,
  touchesQuiet,
  waitingRecordings,
  withdrawHeld,
} from "../store/index";
import type { TranscriptionConfig, Unanswered } from "../transcribe/index";
import {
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

export function heldVoices(
  db: Db,
  config: KeepingConfig,
  { onSettled, wakes }: { onSettled: () => void; wakes: () => WakeMark[] }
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
              durationSeconds: Math.min(e.durationSeconds, range[1] - range[0]),
            },
          ]
        : [];
    });
    return { isComplete: voices.length === wanted.length, voices };
  }

  // Whether the owner is in a block. A voice nobody could read may be theirs, so without it only a yes is an answer.
  function answerOf(
    block: HeldBlock | undefined,
    profiles: ProfilesByModel
  ): Answer {
    const answer = block?.voices
      ? hasOwner(block.voices, profiles)
      : "not checked";
    return answer === "yes" || block?.refusedAt === null
      ? answer
      : "not checked";
  }

  // Each block not heard yet, one at a time. One that was refused, or some of its voices, is tried again each hour until
  // the owner is found in it.
  async function hearBlocks() {
    if (config.IDENTITY_RECOGNITION === "off") {
      return;
    }
    const recordings = Map.groupBy(waitingRecordings(db), (r) => r.blockId);
    const profiles = readProfiles(db);
    for (const block of heldBlocks(db)) {
      const { id, refusedAt, voices } = block;
      const isDue = refusedAt
        ? clock().getTime() - refusedAt.getTime() >= HOUR_MS &&
          answerOf(block, profiles) !== "yes"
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

  // The recordings to delete now. A block may lie over two conversations: it stays while either has the owner in it, or
  // may still turn out to.
  function dueForDeletion(now: number) {
    const profiles = readProfiles(db);
    const since = heldSince(db);
    // The 24 hours run from the first check that could tell.
    for (const block of heldBlocks(db)) {
      if (!block.checkedAt && answerOf(block, profiles) !== "not checked") {
        markHeldChecked(db, block.id);
      }
    }
    const blocks = new Map(heldBlocks(db).map((b) => [b.id, b]));
    const items = [
      ...Map.groupBy(waitingRecordings(db), (r) => r.blockId ?? r.id),
    ].map(([key, recordings]) => {
      const sourceId = recordings[0]?.sourceId ?? "";
      const over = conversationsOver(db, sourceId, rangeOf(recordings));
      return {
        answer: answerOf(blocks.get(key), profiles),
        checkedAt: blocks.get(key)?.checkedAt?.getTime() ?? null,
        conversations: over.length > 0 ? over : [key],
        ids: recordings.map((r) => r.id),
        since: Math.max(
          ...recordings.map((r) => since.get(r.id)?.getTime() ?? now)
        ),
      };
    });
    const over = Map.groupBy(
      items.flatMap((item) => item.conversations.map((id) => ({ id, item }))),
      ({ id }) => id
    );
    return items.flatMap((item) => {
      const all = item.conversations.flatMap((id) =>
        (over.get(id) ?? []).map((other) => other.item)
      );
      if (all.some((other) => other.answer === "yes")) {
        return [];
      }
      const isOver =
        item.answer === "not checked"
          ? now - item.since >= UNHEARD_MS
          : all.every(
              (other) =>
                other.answer === "no" &&
                now - (other.checkedAt ?? now) >= HEARD_MS
            );
      return isOver ? item.ids : [];
    });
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
    const due = dueForDeletion(clock().getTime());
    if (due.length > 0) {
      await settleHeld(db, due, "deleted");
      record(db, "held.deleted", { recordings: due.length });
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
