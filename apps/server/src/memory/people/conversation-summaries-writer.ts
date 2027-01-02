import type { Engine } from "../../core/engine";
import { newestWithin } from "../../core/lists";
import { SUMMARY_READ } from "../../records/model-analysis-result";
import { readStore } from "../../voice-server/voice-store";
import type { Step } from "../runs/run";
import { begin, readsOf } from "../runs/run";
import { READ_REPLIES } from "../store/memory-paths";
import { turnRefOf } from "../units/voice-units";
import type { ConversationSummaryWork } from "./conversation-summaries";
import {
  currentSummaries,
  maxWordsOf,
  NIGHT_CALLS,
  summaryOfKeys,
} from "./conversation-summaries";
import { READS } from "./read-replies";
import type { SpokenPart } from "./spoken-conversations";
import { isSummarised } from "./spoken-conversations";
import type { Asked } from "./store-reply";
import { makeReplies } from "./store-reply";

// The night's conversation summaries (`conversation-summaries.ts` reads them): what is due asked and stored.

/**
 * The calls due now: for each long conversation (`isSummarised`) its first part with no stored summary (a part waits for the one before it,
 * whose summary it is given), except the `skipped` (a part that failed tonight), newest first up to `cap`.
 */
function pendingOf(
  conversations: SpokenPart[][],
  held: ReturnType<typeof summaryOfKeys>,
  cap: number,
  skipped: Set<string>,
  readAt: Date
) {
  const asked: Asked[] = [];
  for (const parts of conversations.filter(isSummarised)) {
    const k = parts.findIndex((p) => !held(p.keys));
    const part = parts[k];
    if (part && !skipped.has(part.ref)) {
      const before = parts[k - 1];
      const previous = before ? held(before.keys)?.summary : undefined;
      asked.push({
        at: part.at,
        call: {
          firstAt: part.at,
          input: {
            day: part.day,
            lines: part.lines,
            people: part.people,
            ...(typeof previous === "string" && previous !== ""
              ? { previous }
              : {}),
            words: maxWordsOf(part.chars),
          },
          keys: part.keys,
          readAt,
          reads: readsOf(part.units.map((unit) => ({ source: "voice", unit }))),
          starts: [0],
        },
        read: SUMMARY_READ,
      });
    }
  }
  return newestWithin(asked, cap, { at: (a) => a.at, size: () => 1 });
}

/**
 * The night's summaries: what is due (`readConversationSummaryWork`), asked and stored, again while a pass stores
 * something (a part waits for the one before it). `cap` bounds the calls of all the passes together, and a part that
 * failed is not asked again that night. A failure costs that call only.
 */
export async function conversationSummaries(
  found: ConversationSummaryWork,
  cap = NIGHT_CALLS,
  where = READ_REPLIES,
  step?: Pick<
    Step,
    "ask" | "attempt" | "dir" | "end" | "keeps" | "llm" | "madeBy" | "run"
  >,
  open = readStore,
  engine?: Engine
) {
  const run =
    step ??
    (await begin(
      "conversation-summaries",
      "main",
      { prompts: [READS.conversation_summary.prompt] },
      engine
    ));
  const failed = new Set<string>();
  let [calls, stored] = [0, 0];
  for (;;) {
    const work = pendingOf(
      found.parts,
      summaryOfKeys(await currentSummaries(open, where)),
      cap - calls,
      failed,
      found.readAt
    );
    const made = await makeReplies(work, run, where);
    calls += work.length;
    stored += made.stored;
    for (const f of made.failed) {
      const firstKey = f.call.keys[0];
      if (firstKey !== undefined) {
        failed.add(turnRefOf(firstKey));
      }
    }
    if (made.stored === 0) {
      break;
    }
  }
  return run.end({ calls, stored });
}
