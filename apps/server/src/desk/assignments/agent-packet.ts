import { apifyToken } from "../../apify/backend";
import { AGENT_POST_SIGNATURE } from "../../core/names";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  selfCommandOf,
} from "../../core/paths";
import { settings } from "../../core/settings";
import {
  type AgentRow,
  type AssignmentRow,
  agentOf,
  agentWaitOf,
  type EventRow,
  intentionOf,
  queuedEvents,
  readNotes,
} from "../../desk-store/desk-read";
import { RECIPIENT_RULE } from "../../memory/decisions/decision-request";
import { lifeVoice } from "../../memory/instructions";
import { readPacketMatter } from "../../memory/matters/matter-list";
import {
  loadTruth,
  PROJECT_NOTES_MAX,
  projectHeaderOf,
  type Truth,
} from "../../memory/read-truth";
import { clip } from "../../memory/units";
import { briefText } from "../../models/prompt-parts";
import { BLOCKS, blockGuideOf } from "../../records/answer-blocks";
import { pendingDecisionsOf } from "../decisions/decision-asks";
import { isSecondLifeReading } from "../runtimes/connector-reads";
import type { Desk } from "../store/desk-writes";
import { readLifeWork } from "../t3/life-work";
import { eventLineOf } from "../wakes/wake-rule";
import { firstTurnOf } from "./first-turns";
import {
  handStepsTo,
  intentionLineOf,
  marksLinesOf,
  othersOnProjectsOf,
} from "./packet-records";
import { caretakerBriefOf } from "./role-agents";

// What a fresh session of a registered agent starts from (`read_packet`) and what every one of its sessions must always
// hold (`rulesOf`): its brief, then the door's contract.

/**
 * What every session of a registered agent is told after its brief (the desk spec, 5.4; `prompts/desk-brief.v3.md`): the
 * door's contract, his one gate (what waits on his yes), Life's voice for its cards, where it may write and how it
 * waits; on his own Life, the send guard (`send-guard.ts`) and the repos it may post to itself; while he connected Apify
 * (his word of 22 Nov 2026), how to use it.
 */
function contractOf(id: string, isOwn: boolean) {
  const repos = settings().desk?.agentPostRepos ?? [];
  const on = [
    isOwn ? "ownLife" : "otherLife",
    ...(isOwn && repos.length > 0 ? ["agentPostRepos"] : []),
    ...(!isOwn && isSecondLifeReading() ? ["secondLifeReading"] : []),
    ...(apifyToken() ? ["apify"] : []),
  ];
  return briefText("desk-brief.v3", on, {
    id,
    lifeVoice: lifeVoice(),
    recipientRule: RECIPIENT_RULE,
    repos: repos.join(", "),
    signature: AGENT_POST_SIGNATURE,
  });
}

/** The catalog as the main session writes it: each kind, its guide and an example (`BLOCKS`, the one source). */
const BLOCK_GUIDE = Object.entries(BLOCKS)
  .map(([kind, block]) => blockGuideOf(kind, block))
  .join(", ");

/**
 * How an answer to his ask opens (the main brief's `answerFirst`). Regression (4 Dec 2026): asked who his usual taxi was,
 * the answer drafted the card first, then retold the draft at length instead of naming her.
 */
const ANSWER_FIRST =
  'An ask is a conversation. A question with one short answer (a time, a date, an amount, a name, yes or no) opens with that answer alone as a heading ("# 12:00"), then any explanation, then where it comes from as a link: what Life holds as `[words](life:<ref>)`, or the web page it was read on. ' +
  'Find it before you hedge: Life\'s reads first (more than one, `search` included), then the web for a public fact (a hotel\'s checkout, opening hours, a policy); "probably" or "ask them" only once both found nothing, saying what you looked at. ' +
  'Any other question: open with the answer to the question he asked, in a line or two ("Yes, it\'s [Sam](life:person:sam)."), linking what Life holds as `[words](life:<ref>)`, the ref or id its reads give, so he can tap it. ' +
  'What you did or can do comes after, in one line: when his words ask for something done for someone else (book, tell, reply), ask its card at once and link it ("I\'ve drafted [a message to Sam](life:dec_…)."); when they only ask a question, offer it ("Want me to draft a message to Sam?"). ' +
  "Never restate what a card shows (its draft, translation or options): the card says it. A `life:<ref>` link or row already opens it full screen: never add a `life://` link.";

/** The main session's brief (`prompts/main-session.v2.md`): what it is, how it answers and acts, read at each call so his name stays current. His words come in each message after it. */
export const readMainBrief = () =>
  briefText("main-session.v2", [], {
    answerFirst: ANSWER_FIRST,
    blockGuide: BLOCK_GUIDE,
    designHelper: JSON.stringify({
      argv: selfCommandOf(["design", "list"]),
      env: {
        BUN_BE_BUN: "",
        LIFE_CODE_DIR,
        LIFE_OWNER_DATA_DIR: OWNER_DATA_DIR,
        LIFE_STATE_DIR,
      },
    }),
    recipientRule: RECIPIENT_RULE,
  });

/** What every session of `a` must always hold, its brief (main session's `readMainBrief`, a caretaker's read fresh via `caretakerBriefOf`, else `a.brief`) then the door's contract (workers & caretaker): every desk runtime pins it natively as standing instructions; `read_packet` still includes it for sessions opened outside the desk (`apps/claude-plugin/hooks/life.ts`). */
export const rulesOf = (
  a: Pick<AgentRow, "brief" | "id" | "role">,
  isOwn: boolean
) =>
  a.role === "main"
    ? readMainBrief()
    : `${a.role === "caretaker" ? caretakerBriefOf(readLifeWork(isOwn)) : a.brief}\n\n${contractOf(a.id, isOwn)}`;

/**
 * A project in a packet, read as data: its line and his notes from his directory (`projectHeaderOf`, clipped to
 * `PROJECT_NOTES_MAX`), then its situation (`readProjectSituationNow`); its running matters are `read_matters`'. Nothing for a project no longer in his directory.
 */
function projectContextOf(
  { projects }: Pick<Truth, "projects">,
  id: string,
  situation: string
) {
  const p = projects.find((x) => x.id === id);
  return p
    ? [
        [
          projectHeaderOf(p),
          clip(p.notes.trim(), PROJECT_NOTES_MAX),
          situation,
          `Its running matters: \`read_matters\` with \`project: "${id}"\`.`,
        ]
          .filter(Boolean)
          .join("\n"),
      ]
    : [];
}

/** An assignment's subject as its packet opens: a standing role's (the caretaker's: Life's data, never a matter), else its intention, else its matter as read now. */
function subjectLineOf(
  a: Pick<AgentRow, "role">,
  matter: { id: string } | undefined,
  steps: readonly string[],
  intention: string | undefined
) {
  if (a.role === "caretaker") {
    return "Your subject: Life's data. Your work is his complaints, each a `complaint.received` event naming one (`read_complaint`); you hold no matter.";
  }
  const intentionLine = intentionLineOf(intention);
  if (intentionLine) {
    return intentionLine;
  }
  return `Your subject, the matter as read now (\`read_matter\` with ${matter?.id ?? steps[0] ?? "its step"} reads it again):\n${JSON.stringify(matter ?? `No matter holds ${steps.join(", ")} now.`)}`;
}

/** His starting words on a matter assignment when they differ from the matter's own goal. */
const saidLineOf = (
  s: Pick<AssignmentRow, "matter_id" | "said">,
  goalText?: string
) =>
  s.said && s.matter_id && s.said !== goalText
    ? [`His words starting this work: ${JSON.stringify(s.said)}`]
    : [];

/**
 * `read_packet`: what a fresh session starts from: its one matter as read now (`oneMatter`: where it stands, its goal and
 * next step, its steps so far); then each of its projects' context (`projectContextOf`), the brief, the
 * contract, its notes, its agent wait, its queued events (facts only) and its open decision. When it starts turn `turn`'s
 * fresh session, that turn is handed every step of the matter this one read holds (`handStepsTo`). The brief and the contract (`rulesOf`) are left out when its runtime pins them.
 */
export async function readPacket(
  desk: Desk,
  s: AssignmentRow,
  isOwn: boolean,
  turn?: number,
  selectedEvents?: readonly Pick<EventRow, "name" | "payload">[]
) {
  const { db } = desk;
  const a = agentOf(db, s.agent_id);
  if (!a) {
    return "";
  }
  const held = agentWaitOf(a, s);
  const queued = selectedEvents ?? queuedEvents(db, s.id);
  const events = queued.map(eventLineOf);
  const intention = s.matter_id ? undefined : intentionOf(db, s.id);
  const subject = s.matter_id ?? intention;
  const steps = subject ? [subject] : [];
  const truth = await loadTruth();
  const { book, ids, matter, situations } = await readPacketMatter(
    steps,
    truth,
    s.matter_id ?? undefined
  );
  if (turn !== undefined && steps.length > 0) {
    handStepsTo(
      db,
      turn,
      (matter?.steps ?? []).map((x) => x.ref)
    );
  }
  const projects = ids.map((p, i) =>
    projectContextOf(truth, p, situations[i] ?? "")
  );
  const others = othersOnProjectsOf(db, s, ids, book);
  return [
    subjectLineOf(a, matter, steps, intention),
    ...saidLineOf(s, matter?.goal?.text),
    ...projects.flat(),
    ...(others.length > 0
      ? [
          `The other work under the same project, read-only (never their sessions):\n${others.join("\n")}`,
        ]
      : []),
    // Every desk runtime pins `rulesOf` natively (`turn !== undefined`); keep it in `read_packet` (`turn === undefined`)
    // for sessions opened outside the desk (`apps/claude-plugin/hooks/life.ts`).
    ...(turn === undefined ? [rulesOf(a, isOwn)] : []),
    firstTurnOf(a, s).trim(),
    `Your notes:\n${readNotes(s) || "(none yet)"}`,
    ...(held
      ? [
          `Your wait${held.isDefault ? " (the default: the desk set it, replace it with set_wait)" : ""}: ${JSON.stringify({ events: held.events, reason: held.reason, until: held.until })}`,
        ]
      : []),
    `Events waiting:\n${events.join("\n") || "(none)"}`,
    `Your open decisions: ${
      pendingDecisionsOf(db, s)
        .map((d) => d.id)
        .join(", ") || "none"
    }`,
    ...marksLinesOf(db, s, turn),
  ].join("\n\n");
}
