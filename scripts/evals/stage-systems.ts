import { readFileSync } from "node:fs";
import { join } from "node:path";

import { LIFE_CODE_DIR } from "@life/server/src/core/paths";
import type { Tier } from "@life/server/src/models/contract/model-call";
import { TIERS } from "@life/server/src/models/contract/model-call";
import { z } from "zod";

import context from "../../apps/server/src/test-data/agent-prompt-context.json" with { type: "json" };
import stageData from "../../apps/server/src/test-data/model-stage-fixtures.json" with { type: "json" };
import { readSessionMessage, SESSION_STAGES } from "./session-messages";

export interface StageCheck {
  path: string;
  /** Several right answers that differ in more than one field: one list of checks passes. */
  anyOf?: StageCheck[][];
  equals?: unknown;
  /** A pattern the text must not hold, letter case aside. */
  excludes?: string;
  includes?: string;
  /** Several right wordings: the text holds at least one. */
  includesOneOf?: string[];
  /** A value it must not be; left out passes. */
  not?: string;
  oneOf?: unknown[];
}

export interface StageCase {
  /** An owner's own Approvals wording, in place of the shipped default (stage `approvals-preference`). */
  approvals?: string;
  checks?: StageCheck[];
  id: string;
  input?: unknown;
  ownLife?: boolean;
  /** The `ask-pages` pages the agent opened, by name; the two a send needs otherwise. */
  pages?: string[];
  preview?: {
    ask: string;
    context: string;
    question: string;
    title: string;
    yes: string;
  };
}

export interface StageFixture {
  cases: StageCase[];
  composition: boolean;
  frozen: Record<string, string>;
  previousText?: string;
  suite: string;
  /** The tier its cases run on when it is the step's own; `main` otherwise. */
  tier?: Tier;
}

/** The one stage, suite and case inventory, shared by replay and live evaluation. */
export const STAGES: Record<string, StageFixture> = Object.fromEntries(
  Object.entries<Omit<StageFixture, "tier"> & { tier?: string }>(stageData).map(
    ([stage, { tier, ...fixture }]) => [
      stage,
      { ...fixture, tier: z.enum(TIERS).optional().parse(tier) },
    ]
  )
);

const MD_END = /\.md$/;
const SLOT = /\{\{(\w+)\}\}/g;

const readAssignmentMessage = async (
  stage: "first-turn" | "spending-stop"
): Promise<string> => {
  if (stage === "first-turn") {
    const { firstTurnOf } =
      await import("@life/server/src/agent-service/assignments/first-turns");
    return firstTurnOf({
      ...context.assignment,
      opened_by: "owner",
    });
  }

  const { spendingStopMessageOf } =
    await import("@life/server/src/agent-service/owner-requests/spending-stop");
  const { usd, stop, step } = context.spending;
  return spendingStopMessageOf(usd, stop, step).line;
};

const readAgentStageSystem = async (
  stage: string,
  item: StageCase
): Promise<string | undefined> => {
  if (stage === "send-guard-t3-refusal") {
    const { sendRefusalOf } =
      await import("@life/server/src/agent-service/runtimes/tool-guard");
    const { readOwnerName } =
      await import("@life/server/src/models/prompt-parts");
    return (
      sendRefusalOf(
        { tool_input: {}, tool_name: "mcp__t3-code__t3_thread_launch" },
        { owner: readOwnerName() }
      ) ?? ""
    );
  }
  if (stage === "host-access") {
    const { briefText } = await import("@life/server/src/models/prompt-parts");
    const isMainCase =
      item.id.includes("main-session") ||
      item.id.includes("-live-") ||
      item.id.includes("steps-in-order") ||
      item.id.includes("typed-part");
    return briefText("host-access.v5", [isMainCase ? "main" : "worker"], {
      host: "macOS",
    });
  }
  if (stage === "reminder-judge") {
    const { briefText } = await import("@life/server/src/models/prompt-parts");
    const { REMINDER_PROMPT } =
      await import("@life/server/src/agent-service/assignments/reminder-packet");
    return briefText(REMINDER_PROMPT);
  }
  if (stage === "spending-stop-waiting") {
    const { spendingStopWaitingMessage } =
      await import("@life/server/src/agent-service/owner-requests/spending-stop");
    return spendingStopWaitingMessage();
  }
  if (
    stage === "agent-service-brief" ||
    stage === "answer-first" ||
    stage === "main-session"
  ) {
    const { readMainBrief, rulesOf } =
      await import("@life/server/src/agent-service/assignments/agent-packet");
    return stage === "agent-service-brief"
      ? rulesOf(
          context.worker,
          item.ownLife ?? false,
          false,
          item.id.includes("read-only") ? "reads" : "full"
        )
      : readMainBrief();
  }
  if (stage === "worker-brief") {
    const { rulesOf } =
      await import("@life/server/src/agent-service/assignments/agent-packet");
    const { readWorkerBrief } =
      await import("@life/server/src/agent-service/assignments/role-agents");
    return rulesOf(
      { ...context.worker, brief: readWorkerBrief() },
      item.ownLife ?? false
    );
  }
  if (stage === "first-turn" || stage === "spending-stop") {
    return await readAssignmentMessage(stage);
  }
  return SESSION_STAGES.has(stage)
    ? await readSessionMessage(stage, item)
    : undefined;
};

const readOwnerRequestAskSystem = async (
  stage: string,
  item: StageCase
): Promise<string> => {
  const { readAskPage } =
    await import("@life/server/src/memory/owner-requests/owner-request-pages");
  if (stage === "owner-request-rules") {
    return readAskPage("ask/owner_request") ?? "";
  }
  if (stage === "ask-pages") {
    return (item.pages ?? ["draft", "options"])
      .map((page) => {
        const text = readAskPage(`ask/${page}`);
        if (text === undefined) {
          throw new Error(`No page ask/${page} for ${item.id}`);
        }
        return text;
      })
      .join("\n\n");
  }
  return readAskPage(`ask/${stage.slice(4, -5).replaceAll("-", "")}`) ?? "";
};

const readOwnerRequestSelfCheckSystem = async (
  item: StageCase
): Promise<string> => {
  const { requestShownOf } =
    await import("@life/server/src/memory/owner-requests/owner-request-preview");
  const { OWNER_REQUEST_SELF_CHECK } =
    await import("@life/server/src/memory/owner-requests/owner-request-pages");
  const { readOwnerName } =
    await import("@life/server/src/models/prompt-parts");
  const { Ask } =
    await import("@life/server/src/memory/owner-requests/request-submission");
  if (!item.preview) {
    throw new Error(`Missing preview for ${item.id}`);
  }
  const { yes, ...preview } = item.preview;
  return [
    requestShownOf(
      Ask.parse({
        ...preview,
        deadline: "2027-01-01T12:00:00Z",
        onSilence: null,
        options: [
          { id: "yes", label: yes },
          { id: "no", label: "No" },
        ],
        recommended: "yes",
      }),
      undefined
    ),
    OWNER_REQUEST_SELF_CHECK.replaceAll("{{owner}}", readOwnerName()),
  ].join("\n");
};

/** Render changed fragments through their real consumers; no model gets executable tools. */
export async function readStageSystem(
  stage: string,
  file: string,
  item: StageCase
) {
  const { briefText, promptText } =
    await import("@life/server/src/models/prompt-parts");
  if (stage === "life-voice") {
    const { lifeVoice } =
      await import("@life/server/src/memory/matters/instructions");
    return lifeVoice([]);
  }
  if (stage === "approvals-preference") {
    // Judged where it is read: under a worker's whole rules on the owner's own Life.
    const { approvalsBlockOf } =
      await import("@life/server/src/memory/matters/approvals-preference");
    const { rulesOf } =
      await import("@life/server/src/agent-service/assignments/agent-packet");
    return `${rulesOf(context.worker, true)}\n\n${approvalsBlockOf(
      item.approvals ?? briefText("approvals-preference.v1").trim()
    )}`;
  }
  if (stage === "live-voice") {
    return briefText(file.replace(MD_END, ""));
  }
  const agentText = await readAgentStageSystem(stage, item);
  if (agentText !== undefined) {
    return agentText;
  }
  if (
    stage === "owner-request-rules" ||
    stage === "ask-pages" ||
    (stage.startsWith("ask-") && stage.endsWith("-page"))
  ) {
    return await readOwnerRequestAskSystem(stage, item);
  }
  if (stage === "owner-request-self-check") {
    return await readOwnerRequestSelfCheckSystem(item);
  }
  if (stage.startsWith("event-")) {
    // Evaluate the event brief, without eventTypes' unrelated live-account discovery.
    return briefText(file.replace(MD_END, ""));
  }
  const stageFixture = STAGES[stage];
  if (stageFixture?.composition !== true) {
    return promptText(file.replace(MD_END, ""));
  }
  // Unchanged standing texts replay their slots; changed ones require a production consumer above.
  if (
    stage !== "connector-instructions" &&
    stageFixture.frozen[file] === undefined
  ) {
    throw new Error(`no production composition for ${stage}`);
  }
  const promptSource = readFileSync(
    join(LIFE_CODE_DIR, "prompts", file),
    "utf-8"
  );
  const fills: Record<string, string> = {};
  for (const match of promptSource.matchAll(SLOT)) {
    const slot = match[1];
    if (slot !== undefined && slot !== "owner") {
      fills[slot] = `fabricated-${slot}`;
    }
  }
  return briefText(file.replace(MD_END, ""), [], fills);
}
