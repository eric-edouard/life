import { apifyToken } from "../../apify/backend";
import { AGENT_POST_SIGNATURE } from "../../core/names";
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
import { chatStylesOf } from "../../memory/communication-style-read";
import { sentDraftsNow } from "../../memory/decisions/agent-questions";
import { RECIPIENT_RULE } from "../../memory/decisions/decision-request";
import { lifeVoice } from "../../memory/instructions";
import { readPacketMatter } from "../../memory/matters/matter-list";
import {
  loadTruth,
  PROJECT_NOTES_MAX,
  projectHeaderOf,
  type Truth,
} from "../../memory/read-truth";
import { chatRefOf } from "../../memory/refs";
import { clip } from "../../memory/units";
import { briefText } from "../../models/prompt-parts";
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

/** What every session of `a` must always hold, its brief (a caretaker's read fresh, `caretakerBriefOf`) then the door's contract: every desk runtime pins it natively as standing instructions; `read_packet` still includes it for sessions opened outside the desk (`apps/claude-plugin/hooks/life.ts`). */
export const rulesOf = (
  a: Pick<AgentRow, "brief" | "id" | "role">,
  isOwn: boolean
) =>
  `${a.role === "caretaker" ? caretakerBriefOf(readLifeWork(isOwn)) : a.brief}\n\n${contractOf(a.id, isOwn)}`;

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

/** His starting words on a matter assignment when they differ from the matter's own goal (kept intact by `saveGoal`). */
const saidLineOf = (
  s: Pick<AssignmentRow, "matter_id" | "said">,
  goalText?: string
) =>
  s.said && s.matter_id && s.said !== goalText
    ? [`His words starting this work: ${JSON.stringify(s.said)}`]
    : [];

/**
 * The chats its waiting events name (a message's, an arrival's: `source` and `chat` in the payload), as chat refs: the
 * packet gives each one's communication style, a desk read of memory that only appends a style want (never the lock).
 */
function eventChatsOf(events: readonly Pick<EventRow, "payload">[]) {
  return [
    ...new Set(
      events.flatMap((e) => {
        try {
          const p = JSON.parse(e.payload) as {
            chat?: unknown;
            source?: unknown;
          };
          return typeof p.chat === "string" && typeof p.source === "string"
            ? [chatRefOf(p.source, p.chat)]
            : [];
        } catch {
          return [];
        }
      })
    ),
  ];
}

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
    ...(await chatStylesOf(eventChatsOf(queued), sentDraftsNow)),
    `Your open decisions: ${
      pendingDecisionsOf(db, s)
        .map((d) => d.id)
        .join(", ") || "none"
    }`,
    ...marksLinesOf(db, s, turn),
  ].join("\n\n");
}
