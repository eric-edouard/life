import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import type { CallReads } from "../../models/contract/model-call";
import { MAY_KEEP, promptText } from "../../models/prompt-parts";
import type { AskedRead } from "../../records/model-analysis-result";
import { ModelAnalysisResult } from "../../records/model-analysis-result";
import { refuseIfDeletedSince } from "../corrections/corrections";
import type { Step } from "../runs/run";
import { inBatches } from "../runs/run";
import { READ_REPLIES, readReplyPath } from "../store/memory-paths";
import { promptDigestOf, READS } from "./read-replies";

/** One call: what the model is shown (`input`), the key of each message its lines are, the instant of the first, and where each item starts in them. */
interface Call<I extends object = object> {
  /** What a reply must pass before it is stored (the voice naming's `checkedVoices`); it may throw, so nothing is stored. */
  checked?: (reply: unknown) => unknown;
  /** The local day its lines are of, for the reads that store it (the day record's). */
  day?: string;
  firstAt: string;
  input: I;
  /** The digest of what it was shown, for the reads that store it (the day record's): its evidence's refs. */
  inputs?: string;
  keys: string[];
  /** Who wrote its lines, for the read that stores it (the arrival confirm). */
  people?: string[];
  /** When its lines were read: once he deletes or cuts something after that, it is neither sent nor its reply stored. */
  readAt: Date;
  /** What the call is shown, counted per source (`readsOf`). */
  reads: CallReads;
  starts: number[];
  /** The unit its lines are of, for the reads that store it (the arrival reader's). */
  unit?: string;
}

/**
 * Stores one reply line in the month file of its batch's first message (`firstAt`): the one writer of
 * memory/read-replies/ (or of a trial folder).
 */
export const storeReply = (
  line: ModelAnalysisResult,
  firstAt: string,
  where = READ_REPLIES
) => appendJsonl(readReplyPath(firstAt, where), ModelAnalysisResult, [line]);

/** A call to make, with the instant of its newest exchange (the night asks the newest first). */
export interface Asked<I extends object = object> {
  at: string;
  call: Call<I>;
  read: AskedRead;
}

/**
 * Makes each call, a few at a time, and stores its reply as given (except the voice naming, stored after `checkedVoices`), with what made it (`madeBy`), the
 * digest of the prompt's text and the keys of the messages it read. A call that fails, or a reply that is not one (an
 * object with its `exchanges` or its `summary`), stores nothing, is returned in `failed` and is asked again at the next pass.
 * So does a call whose words were read before his last deletion: neither sent nor stored.
 */
export async function makeReplies(
  asked: Asked[],
  step: Pick<
    Step,
    "ask" | "attempt" | "dir" | "keeps" | "llm" | "madeBy" | "run"
  >,
  where = READ_REPLIES
) {
  const wordings = Object.fromEntries(
    [...new Set(asked.map((a) => a.read))].map((r) => [
      r,
      promptDigestOf(
        promptText(
          READS[r].prompt,
          step.keeps(READS[r].prompt) ? [MAY_KEEP] : []
        )
      ),
    ])
  );
  let stored = 0;
  const failed: Asked[] = [];
  await inBatches(asked, step, async (one, dir) => {
    const { call, read } = one;
    const ok = await step.attempt(
      async () => {
        const { prompt } = READS[read];
        refuseIfDeletedSince(call.readAt);
        const answer = await step.ask({
          dir,
          input: call.input,
          prompt,
          reads: call.reads,
        });
        const reply = call.checked ? call.checked(answer) : answer;
        refuseIfDeletedSince(call.readAt);
        const at = clock().toISOString();
        storeReply(
          ModelAnalysisResult.parse({
            at,
            madeBy: step.madeBy(prompt),
            messages: call.keys,
            promptDigest: wordings[read] ?? "",
            read,
            reply,
            schemaVersion: 1,
            starts: call.starts,
            ...(typeof call.unit === "string" &&
              call.unit !== "" && { unit: call.unit }),
            ...(call.people && { people: call.people }),
            ...(typeof call.day === "string" &&
              call.day !== "" && { day: call.day }),
            ...(typeof call.inputs === "string" &&
              call.inputs !== "" && { inputs: call.inputs }),
          }),
          call.firstAt,
          where
        );
        stored += 1;
        return true;
      },
      { read }
    );
    if (ok !== true) {
      failed.push(one);
    }
  });
  return { failed, stored };
}
