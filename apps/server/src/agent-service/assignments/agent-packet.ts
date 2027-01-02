import type {
  AgentRow,
  AssignmentRow,
  EventRow,
} from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  intentionOf,
  queuedEvents,
} from "../../agent-service-reads/agent-service-read";
import { activeConnectedLifeNames } from "../../agent-service-reads/peer-reads";
import type { AgentPower } from "../../core/agent-role";
import { asDataOf } from "../../core/data-tag";
import { DEVELOPER_CONTACT } from "../../core/life-names";
import {
  LIFE_CODE_DIR,
  LIFE_STATE_DIR,
  OWNER_DATA_DIR,
  selfCommandOf,
} from "../../core/paths";
import type { Party } from "../../memory/identity/party";
import type { Truth } from "../../memory/identity/read-truth";
import {
  loadTruth,
  PROJECT_NOTES_MAX,
  projectHeaderOf,
} from "../../memory/identity/read-truth";
import { renderMatterDocument } from "../../memory/matters/matter-document";
import {
  readMatterById,
  readMergedInto,
} from "../../memory/matters/matter-index-reads";
import { readPacketMatter } from "../../memory/needs-owner/matter-list";
import { RECIPIENT_RULE } from "../../memory/owner-requests/requests-for-owner";
import { notConnected } from "../../memory/units/sources";
import { clip } from "../../memory/units/units";
import { briefText } from "../../models/prompt-parts";
import { BLOCKS } from "../../wire/answer-blocks";
import { eventsDataOf } from "../contracts/wake-rule";
import type { AgentService } from "../store/agent-service-writes";
import { chatContextLinesOf } from "./chat-context";
import { firstTurnOf } from "./first-turns";
import { forwardedWordsOf, priorAsksOf } from "./forwarded-ask";
import { MAIN_BRIEF_PROMPT } from "./main-brief-prompt";
import {
  handStepsTo,
  hisDraftChangesOf,
  pendingCardsOf,
  readAssignmentWaitSchedule,
  waitLinesOf,
  saidLineOf,
  intentionLineOf,
  readPacketRecords,
} from "./packet-records";

// What a fresh session of a registered agent starts from (`read_agent_turn_context`) and what every one of its sessions must always
// hold (`rulesOf`): its brief, then the agent tool contract.

/**
 * What every session of a registered agent is told after its brief (the agent service spec, 5.4; `prompts/agent-service-brief.v34.md`): the
 * agent tool contract, when to ask him first, where it may write and how it
 * waits; on his own Life, the send guard (`send-guard.ts`). Read-only turns get the `reads` part instead, and no line about a tool they lack.
 */
function contractOf(id: string, isOwn: boolean, power: AgentPower = "full") {
  const accessParts =
    power === "reads"
      ? ["reads"]
      : ["fullPower", isOwn ? "ownLife" : "otherLife"];
  return briefText(
    "agent-service-brief.v34",
    [...accessParts, "workerSubject"],
    { id, recipientRule: RECIPIENT_RULE }
  );
}

/** Field rules and examples are available on demand through the main session's reads server. */
const BLOCK_GUIDE = Object.keys(BLOCKS).join(", ");

/**
 * The main session's brief (`main-brief-prompt.ts` names its file): what it is, how it answers and acts, read at each call so his
 * name stays current. His words come in each message after it. Its `answerFirst` (`prompts/answer-first.v3.md`) is how
 * an answer opens; regression (4 Dec 2026): asked who his usual taxi was, the answer drafted the card first, then
 * retold the draft at length instead of naming her.
 */
export const readMainBrief = (isolated = false) =>
  briefText(MAIN_BRIEF_PROMPT, [], {
    answerFirst: briefText("answer-first.v3"),
    blockGuide: BLOCK_GUIDE,
    designHelper: isolated
      ? "Unavailable in Isolated mode"
      : JSON.stringify({
          argv: selfCommandOf(["design", "list"]),
          env: {
            BUN_BE_BUN: "",
            LIFE_CODE_DIR,
            LIFE_OWNER_DATA_DIR: OWNER_DATA_DIR,
            LIFE_STATE_DIR,
          },
        }),
    developerContact: DEVELOPER_CONTACT,
    recipientRule: RECIPIENT_RULE,
  });

/** Live Connected Lives awareness for `main` and worker agents (`$unhobble`: expose verified capabilities and active peers). */
function connectedLivesRulesLine(): string {
  const names = activeConnectedLifeNames().join(", ");
  return names.length > 0
    ? `Connected Lives (${names}): you can ask a connected person's Life directly via \`ask_peer_life\` (their Life handles their own privacy check — asking them or answering directly — and their reply returns to the thread and wakes an open worker automatically via \`peer.reply\`; never poll).`
    : "Connected Lives: check `list_peers` to see if anyone's Life is connected; when connected, you can ask their Life via `ask_peer_life` (replies return to the thread and wake open workers automatically via `peer.reply`).";
}

/** What every session of `a` must always hold, its brief (main session's `readMainBrief`, else `a.brief`) then the agent tool contract (workers): every agent service runtime pins it natively as standing instructions; `read_agent_turn_context` includes it only for a standalone packet. */
export const rulesOf = (
  a: Pick<AgentRow, "brief" | "id" | "role">,
  isOwn: boolean,
  isolated = false,
  power: AgentPower = "full"
) => {
  if (isolated) return a.role === "main" ? readMainBrief(true) : a.brief;
  if (a.role === "main") {
    return `${readMainBrief()}\n\n${connectedLivesRulesLine()}`;
  }
  const base = `${a.brief}\n\n${contractOf(a.id, isOwn, power)}`;
  return a.role === null && power === "full"
    ? `${base}\n\n${connectedLivesRulesLine()}`
    : base;
};

/**
 * A project in a packet, read as data: its line and his notes from his directory (`projectHeaderOf`, clipped to
 * `PROJECT_NOTES_MAX`), then its situation (`readProjectSituationNow`), in one data block; its running matters are
 * `read_matters`'. Nothing for a project no longer in his directory.
 */
function projectContextOf(
  { projects }: Pick<Truth, "projects">,
  id: string,
  situation: string
) {
  const p = projects.find((x) => x.id === id);
  return p === undefined
    ? []
    : [
        [
          asDataOf(
            "project",
            [
              projectHeaderOf(p),
              clip(p.notes.trim(), PROJECT_NOTES_MAX),
              situation,
            ]
              .filter(Boolean)
              .join("\n")
          ),
          `Its running matters: \`read_matters\` with \`project: "${id}"\`.`,
        ].join("\n"),
      ];
}

/** A matter as `readPacketMatter` reads it now. */
type PacketMatter = NonNullable<
  Awaited<ReturnType<typeof readPacketMatter>>["matter"]
>;

/** `label: value` as one line, or nothing when there is no value. */
const fieldOf = (label: string, value: string | undefined) =>
  value !== undefined && value !== "" ? [`${label}: ${value}`] : [];

const ROLE_LABELS: Record<keyof NonNullable<PacketMatter["people"]>, string> = {
  owedTo: "Owed to",
  waitingOn: "Waiting on",
  with: "With",
};

/** A party as a person reads it: name, what they are to him, then the ref tools take. Its picture id is left out. */
const partyLineOf = (p: Party) =>
  `${p.name}${p.line !== undefined && p.line !== "" ? ` (${p.line})` : ""}${p.kind === "organization" ? ", an organization" : ""}, ${p.ref}`;

/** A style's head line names its digest, which no tool needs: left out; `none` says no writing was read yet. */
const NO_STYLE_HEAD = / \(styleDigest: none\):$/;
const STYLE_DIGEST = / \(styleDigest: [^)]*\)/;

type PacketStep = PacketMatter["steps"][number];

/** How step `x` ended, as its record says: by his word or a record (why), off his list, or only probably (a later step). */
const endingOf = ({ ending }: PacketStep) => {
  if (ending === undefined) {
    return undefined;
  }
  const dropped = "dropped" in ending && ending.dropped ? "dropped" : "ended";
  if (ending.by === "link") {
    return `probably ended ${ending.at} (a later step says so, not yet his word)`;
  }
  return ending.by === "todo_item"
    ? `${dropped} ${ending.at} on his to-do list`
    : `${dropped} ${ending.at}${ending.why !== null && ending.why !== "" ? `: ${ending.why}` : ""}${ending.replacedBy !== undefined && ending.replacedBy !== "" ? `, replaced by ${ending.replacedBy}` : ""}`;
};

/**
 * Matter `m` as readable lines (his ask: "make their first prompt more digestible for human", 19 Dec 2026): what it is,
 * its goal and next step, its people, how he writes to them and its steps; ids the tools take kept, picture ids, icons and
 * style digests left out.
 */
const roleLabels = new Map<string, string>(Object.entries(ROLE_LABELS));

function matterLinesOf(m: PacketMatter) {
  const next = m.nextStep;
  const people = Object.entries(m.people ?? {}).flatMap(([role, list]) =>
    list.map((p) => `- ${roleLabels.get(role) ?? role}: ${partyLineOf(p)}`)
  );
  const styles = m.communicationStyles
    .map((l) =>
      l
        .replace(NO_STYLE_HEAD, ": no writing read yet")
        .replace(STYLE_DIGEST, "")
    )
    .filter(Boolean);
  return [
    `${m.name} (${m.id}): ${m.status}${m.important ? ", important" : ""}`,
    ...fieldOf("Goal", m.goal && `${m.goal.text} (set by ${m.goal.by})`),
    ...fieldOf(
      "Next step",
      next &&
        `${next.text} (${[next.kind, next.by && `by ${next.by}`, next.waitsOn !== undefined && next.waitsOn !== "" ? `waits on ${next.waitsOn}` : undefined].filter(Boolean).join(", ")})`
    ),
    ...fieldOf(
      "Next step's context",
      next && "context" in next ? next.context : undefined
    ),
    ...fieldOf("Due", m.dueOn),
    ...fieldOf(
      "Outcome",
      m.outcome &&
        `${m.outcome}${m.endedAt !== undefined && m.endedAt !== "" ? ` (${m.endedAt})` : ""}`
    ),
    ...fieldOf(
      "Project",
      m.project && `${m.project.name} (${m.project.id}, ${m.project.status})`
    ),
    ...fieldOf("Projects", m.projects?.join(", ")),
    ...fieldOf("Areas", m.areas?.join(", ")),
    ...fieldOf("Opened", m.openedAt),
    ...(people.length > 0 ? ["", "People:", ...people] : []),
    ...(styles.length > 0 ? ["", ...styles] : []),
    "",
    "Steps so far, oldest first:",
    ...m.steps.map((x) => {
      const tags = [
        x.kind,
        x.by !== undefined && x.by !== "" ? `from ${x.by}` : undefined,
        x.channel !== undefined && x.channel !== ""
          ? `on ${x.channel}`
          : undefined,
        x.with !== undefined && x.with !== ""
          ? typeof x.with === "string"
            ? `with ${x.with}`
            : `with ${x.with.name}, ${x.with.ref}`
          : undefined,
        x.when !== undefined && x.when !== "" ? `when ${x.when}` : undefined,
        x.priority !== undefined && x.priority !== ""
          ? `priority ${x.priority}`
          : undefined,
        x.urgent === true ? "urgent" : undefined,
        x.askAgainAt !== undefined && x.askAgainAt !== ""
          ? `ask again ${x.askAgainAt}`
          : undefined,
        endingOf(x),
      ].filter(Boolean);
      return `- ${x.at} ${x.ref} (${tags.join(", ")}): ${x.text}${x.quote ? ` "${x.quote}"` : ""}`;
    }),
  ];
}

/** An assignment's subject as its packet opens: its intention, else its matter as read now. */
function subjectLineOf(
  matter: PacketMatter | undefined,
  steps: readonly string[],
  intention: string | undefined
) {
  const intentionLine = intentionLineOf(intention);
  if (intentionLine !== undefined) {
    return intentionLine;
  }
  const body =
    matter === undefined
      ? `No matter holds ${steps.join(", ")} now.`
      : asDataOf("matter", matterLinesOf(matter).join("\n"));
  return `## Your matter, as read now\n\`read_matter\` with ${matter?.id ?? steps[0] ?? "its step"} reads it whole, every field.\n${body}`;
}

/**
 * `read_agent_turn_context`: what a fresh session starts from: its one matter as read now (`oneMatter`: where it stands, its goal and
 * next step, its steps so far); then each of its projects' context (`projectContextOf`), the brief, the
 * contract, its notes, its agent wait, its queued events (facts only) and its open request. When it starts turn `turn`'s
 * fresh session, that turn is handed every step of the matter this one read holds (`handStepsTo`). The brief and the contract (`rulesOf`) are left out when its runtime pins them.
 */
export async function readAgentTurnContext(
  agentService: AgentService,
  s: AssignmentRow,
  isOwn: boolean,
  turn?: number,
  selectedEvents?: readonly Pick<EventRow, "name" | "payload">[],
  hasPinnedRules = turn !== undefined,
  power?: AgentPower
) {
  const { db } = agentService;
  const a = agentOf(db, s.agent_id);
  if (a === null) {
    return "";
  }

  const queued = selectedEvents ?? queuedEvents(db, s.id);
  const intention = s.matter_id === null ? intentionOf(db, s.id) : undefined;
  const subject = s.matter_id ?? intention;
  const steps = subject === undefined ? [] : [subject];
  const truth = await loadTruth();
  const { ids, matter, situations } = await readPacketMatter(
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
  const storedMatter =
    s.matter_id === null
      ? undefined
      : readMatterById(readMergedInto()(s.matter_id));
  const workingDocument = storedMatter
    ? renderMatterDocument(storedMatter)
    : "";
  const { cards, earlier, hidden, pending, marks } = readPacketRecords(db, s, {
    power,
    turn,
  });
  const chat = await chatContextLinesOf(db, s, cards, power);
  const connect = isOwn ? notConnected() : [];
  const draftChanges =
    matter && power === "full"
      ? hisDraftChangesOf(db, matter.id, s.id, cards)
      : [];
  return [
    subjectLineOf(matter, steps, intention),
    ...saidLineOf(s, matter?.goal?.text),
    ...projects.flat().map((p) => `## Project\n${p}`),
    // A tool read can have pinned rules without acknowledging any steps.
    ...(hasPinnedRules ? [] : [rulesOf(a, isOwn, false, power)]),
    `## Your first turn\n${firstTurnOf(s).trim()}`,
    `## Working document\n${workingDocument ? asDataOf("notes", workingDocument) : "(none yet)"}`,
    ...waitLinesOf(
      a,
      s,
      false,
      readAssignmentWaitSchedule(db, s, storedMatter)
    ),
    ...(power === "full" ? priorAsksOf(agentService, s) : []),
    ...draftChanges,
    ...(connect.length > 0
      ? [
          `## Not connected on this Life\nA step that needs one waits for the owner to connect it. Each connectAt opens the page for it in his Life app.\n${asDataOf("not_connected", JSON.stringify(connect))}`,
        ]
      : []),
    `## Events waiting\n${eventsDataOf(queued)[0] ?? "(none)"}`,
    ...forwardedWordsOf(agentService, s, queued),
    `## Your pending requests for the owner\n${pendingCardsOf(pending) ?? "none"}`,
    ...hidden,
    ...earlier,
    ...chat,
    ...marks,
  ].join("\n\n");
}
