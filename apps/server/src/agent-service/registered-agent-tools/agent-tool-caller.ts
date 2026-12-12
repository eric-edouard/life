import type {
  AgentRow,
  AssignmentRow,
  openTurn,
} from "../../agent-service-reads/agent-service-read";
import { agentOf } from "../../agent-service-reads/agent-service-read";
import { shortNameOf } from "../../agent-service-reads/move-read";
import { OWNER_ASKER } from "../../core/life-names";
import type { Caller } from "../../host/connector/tool-call";
import type { WriteCaller } from "../../host/http/tools/shared-write";
import { requestSubmitterOf } from "../../host/http/tools/submit-request-for-owner";
import { askedOrPreviewOf } from "../../memory/owner-requests/owner-request-preview";
import { submitOwnerRequest } from "../../memory/owner-requests/submit-owner-request";
import { complaintWordsIn } from "../caretaker/complaint-intake";
import {
  askLifeRefOf,
  changedOn,
  hisWordsIn,
  isSpokenWords,
  keepAct,
} from "../main-session/main-session-turn-state";
import { submitAgentRequest } from "../owner-requests/owner-request-asks";
import type { AgentService } from "../store/agent-service-writes";
import { agentToolCapabilitiesOf } from "./registered-agent-tool";

/**
 * Who calls a registered agent tool (`WriteCaller`), resolved once per call: agent `a` on assignment `s`, in its agent service turn `turn`
 * (none outside one). The main session acts on his words of its turn, the caretaker on his complaint's; its acts are
 * kept as the main session's answer (`keepAct`). The agent tool server reports no step of a call: its agent reads the answer alone.
 */
export function agentToolCallerOf(
  agentService: AgentService,
  a: AgentRow | null,
  s: AssignmentRow,
  turn: ReturnType<typeof openTurn> | undefined,
  call: Caller
): WriteCaller {
  const can = agentToolCapabilitiesOf(a);
  const { word } = can;
  const hisWords = (said: string | undefined): string =>
    word === "complaint"
      ? complaintWordsIn(agentService, s, said ?? "").words
      : hisWordsIn(agentService, turn?.id, said ?? "");
  const isSpoken = (said: string): boolean =>
    isSpokenWords(agentService, turn?.id, said);
  const acted: WriteCaller["acted"] = (act) => {
    if (turn) {
      keepAct(agentService, turn.id, act);
    }
  };
  return {
    ...call,
    acted,
    agentNameOf: (agent) => {
      const named = agent ? agentOf(agentService.db, agent) : null;
      return named ? shortNameOf(named) : "A new agent";
    },
    // Every agent's card is previewed first: the agent reads it as he will, then asks it (his word of 22 Nov 2026).
    submitRequestForOwner: requestSubmitterOf({
      addedTo: (asked, settled): Record<string, unknown> => {
        if (word === "his" && !settled) {
          acted({ decision: String(asked.id), kind: "decision" });
        }
        return {};
      },
      ask: (ask, previewed, settled): Promise<Record<string, unknown>> => {
        if (word !== "his") {
          return askedOrPreviewOf(
            submitAgentRequest(agentService, s, ask, previewed ?? null)
          );
        }
        return submitOwnerRequest(
          OWNER_ASKER,
          settled
            ? ask
            : {
                ...ask,
                changed: changedOn(agentService, turn?.id, ask.changed),
              }
        );
      },
    }),
    askedVia: { via: "session", why: "asked through Ask Life" },
    askLifeRefOf: (tool, detail) =>
      askLifeRefOf(agentService, turn?.id, tool, detail),
    byOf: (said) => ({
      from: isSpoken(said ?? "") ? "spoken" : "typed",
      said: hisWords(said),
    }),
    canContinueOnMac: false,
    hisWords,
    isSpoken,
    needsTapConfirm: false,
    can,
    report: () => undefined,
  };
}
