import { z } from "zod";

import { AccountPlanUsage } from "../../../agent-service-reads/agent-choices";
import { log } from "../../../core/log";
import { errorOf } from "../../../core/log-line";
import { notDone } from "../../../core/refused";
import { callProviderSetup } from "../../connector/provider-setup-call";
import { isOwnersApp } from "../../connector/tool-call";
import type { Caller } from "../../connector/tool-call";
import { recordOwnerChange } from "../../health/owner-changes";
import type { ConnectorTool, LifeServer } from "../mcp-tool";
import { connectorTool } from "../mcp-tool";

// His phone's three acts on one AI account (each after "Are you sure?"): use a reset saved on it or let the embedded T3
// read its usage (his yes of 22 Dec 2026), or turn on T3's OpenRouter runtime (his ask of 24 Dec 2026), which runs on
// the key his computer's Pi already holds, never Life's memory key. The agent service runs them (`runAccountAct`), asked once: a spent
// reset can't be put back, so an answer that is lost is told as unsure, never as failed.

/** T3's instance that runs on OpenRouter. */
const OPENROUTER_INSTANCE = "pi";

const Ask = z.object({
  act: z
    .enum(["use_saved_reset", "allow_usage_access", "turn_on"])
    .describe(
      "Spend one saved reset, let Life read this account's usage, or turn this account on"
    ),
  confirmed: z
    .literal(true)
    .describe(
      'His "Are you sure?" on the phone: a used reset can\'t be undone'
    ),
  creditId: z
    .string()
    .min(1)
    .optional()
    .describe(
      "The reset he chose (`savedResets.options`), when there are several"
    ),
  instanceId: z
    .string()
    .min(1)
    .describe("The one account, as `aiOverview.accounts` names it"),
  savedCount: z
    .number()
    .int()
    .positive()
    .optional()
    .describe(
      "`use_saved_reset` needs it: `savedResets.count` as he saw it. Refused when it changed, so a second tap spends nothing"
    ),
});
type Ask = z.infer<typeof Ask>;

/** What the act came to: `unsure` when it may have happened, with why; the account's fresh usage when it can be read. */
export type AIAccountChanged = {
  note?: string;
  result: "done" | "unsure";
  usage?: AccountPlanUsage;
};

const ACT_WORDS = {
  turn_on: {
    done: "turned on an AI account",
    unsure:
      "This account may be on now. Check your accounts before trying again.",
  },
  allow_usage_access: {
    done: "allowed usage access",
    unsure:
      "Usage access may have been allowed. Check this account before trying again.",
  },
  use_saved_reset: {
    done: "used a saved reset",
    unsure:
      "Your saved reset may have been used. Check this account's usage before trying again.",
  },
} as const;

const setupAskOf = ({ act, creditId, instanceId, savedCount }: Ask) => {
  if (act === "turn_on") {
    return JSON.stringify({ instanceId, op: "enable" });
  }
  return JSON.stringify(
    act === "use_saved_reset"
      ? {
          confirmed: true,
          creditId,
          instanceId,
          op: "use-saved-reset",
          savedCount,
        }
      : { confirmed: true, instanceId, op: "allow-usage-access" }
  );
};

/** His tap in his app: one act on the one account named, asked once. */
export const CHANGE_AI_ACCOUNT = connectorTool({
  access: "write",
  input: Ask,
  isHisOnly: true,
  name: "change_ai_account",
  ownerAppOnly: "phoneOrMac",
  run: async (
    ask: Ask,
    caller: Caller<LifeServer>
  ): Promise<AIAccountChanged> => {
    if (!isOwnersApp(caller)) {
      throw notDone("only his phone or Mac app may change an AI account.");
    }
    if (ask.act === "use_saved_reset" && ask.savedCount === undefined) {
      throw notDone("look at your saved resets again, then choose one.");
    }
    // Only the one account Life's screen offers to turn on: another is set up on his computer.
    if (ask.act === "turn_on" && ask.instanceId !== OPENROUTER_INSTANCE) {
      throw notDone("turn that account on in Life on your computer.");
    }
    const reply = await callProviderSetup(setupAskOf(ask));
    if (reply.kind === "refused") {
      throw notDone(reply.why);
    }
    const { done, unsure } = ACT_WORDS[ask.act];
    try {
      recordOwnerChange({
        act: "host",
        allowedBy: "his tap in his app",
        from: "tap",
        ref: `ai-account:${ask.instanceId}`,
        what: reply.kind === "done" ? done : `may have ${done}`,
      });
    } catch (error) {
      // The act is over: a line that can't be written never turns it into a refusal.
      log("run.error", {
        step: "mcp.owner-change",
        tool: "change_ai_account",
        ...errorOf(error),
      });
    }
    if (reply.kind !== "done") {
      return {
        note: reply.kind === "unsure" ? reply.why : unsure,
        result: "unsure",
      };
    }
    const usage = z.object({ usage: AccountPlanUsage }).safeParse(reply.json)
      .data?.usage;
    // Another account's numbers are never shown as this one's.
    return usage?.instanceId === ask.instanceId
      ? { result: "done", usage }
      : { result: "done" };
  },
  says: "Uses one AI account's saved limit reset, allows reading its usage, or turns on OpenRouter, from his phone or Mac app.",
  surfaces: ["connector"],
});

export const AI_ACCOUNT_TOOLS: readonly ConnectorTool[] = [CHANGE_AI_ACCOUNT];
