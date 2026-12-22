import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { readStandingAskSourceOf } from "../../agent-service-reads/requested-work";
import { clock } from "../../core/clock";
import { effectOf, instructionsFor } from "../../memory/ledger/instructions";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { matterSubjectOf } from "../../memory/matters/matter-subject";
import { readPeople } from "../../memory/people/read-people";
import { titleOfMatter } from "../../records/matter-event";
import type { AgentService } from "../store/agent-service-writes";
import { oweThreadPush } from "../store/thread-push-queue";
import { insertNoticeEntry } from "../store/thread-writes";

// A standing ask (docs/glossary.md) whose work ends without a result: no words of his to answer under, so it is told as
// a notice of its own on his thread.

/** Tells him, once: call it in the transaction that closes the work. */
export type TellFailedAsk = (why: string) => void;

/** How to tell him should `s`, work his standing ask started, end now without a result; none on work he opened himself or once that ask no longer holds. */
export async function readFailedStandingAsk(
  db: AgentService["db"],
  s: AssignmentRow | null
): Promise<TellFailedAsk | undefined> {
  const from =
    s && s.opened_by !== "owner" ? readStandingAskSourceOf(db, s) : undefined;
  const matter = readMatterById(readMergedInto()(s?.matter_id ?? ""));
  if (from?.sender === undefined || !matter) {
    return undefined;
  }
  const { sender } = from;
  const asker = (await readPeople()).nameOf(sender);
  const of = matterSubjectOf(matter);
  const lines = instructionsFor({
    ...of,
    channels: [of.channels, from.chat, from.channel].flatMap((c) => c ?? []),
    people: [...(of.people ?? []), sender],
  });
  return (why) => {
    const now = clock();
    const entry = insertNoticeEntry(db, {
      answer: `Life couldn’t finish “${titleOfMatter(matter)}”, which ${asker} asked for. ${why}`,
      at: now.toISOString(),
      refs: [from.sourceRef].flatMap((r) => r ?? []),
    });
    // His `quiet` on it: on his thread, with no push.
    if (effectOf(lines, "interrupt", "quiet") !== false) {
      oweThreadPush(db, "thread.failed", entry, now);
    }
  };
}
