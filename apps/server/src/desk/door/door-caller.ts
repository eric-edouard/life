import { OWNER_ASKER } from "../../core/life-names";
import { Refused } from "../../core/refused";
import type {
  AgentRow,
  AssignmentRow,
  openTurn,
} from "../../desk-store/desk-read";
import { agentOf } from "../../desk-store/desk-read";
import { shortNameOf } from "../../desk-store/move-read";
import type { Caller } from "../../host/connector/tool-call";
import { withdrawOrKeepOf } from "../../host/http/tools/request-decision";
import type { WriteCaller } from "../../host/http/tools/shared-write";
import { requestDecision } from "../../memory/decisions/decision-ask";
import { askedOrPreviewOf } from "../../memory/decisions/decision-preview";
import { TYPED_ONLY_REFUSAL } from "../../memory/decisions/decision-request";
import { complaintWordsIn } from "../caretaker/complaint-intake";
import { askDecision } from "../decisions/decision-asks";
import {
  askLifeRefOf,
  changedOn,
  hisWordsIn,
  isSpokenWords,
  keepAct,
} from "../main-session/main-session-turn-state";
import type { Desk } from "../store/desk-writes";

/** Whose word a desk agent acts on, by its role: the main session on his, the caretaker on his complaint's. */
const WORD_OF_ROLE: Record<string, WriteCaller["word"]> = {
  caretaker: "complaint",
  main: "his",
};

/**
 * Who calls a door tool (`WriteCaller`), resolved once per call: agent `a` on assignment `s`, in its desk turn `turn`
 * (none outside one). The main session acts on his words of its turn, the caretaker on his complaint's; its acts are
 * kept as the main session's answer (`keepAct`). The door reports no step of a call: its agent reads the answer alone.
 */
export function doorCallerOf(
  desk: Desk,
  a: AgentRow | null,
  s: AssignmentRow,
  turn: ReturnType<typeof openTurn> | undefined,
  call: Caller
): WriteCaller {
  const word = WORD_OF_ROLE[a?.role ?? ""] ?? "agent";
  const hisWords = (said: string | undefined) =>
    word === "complaint"
      ? complaintWordsIn(desk, s, said ?? "").words
      : hisWordsIn(desk, turn?.id, said ?? "");
  const isSpoken = (said: string) => isSpokenWords(desk, turn?.id, said);
  const acted: WriteCaller["acted"] = (act) => {
    if (turn) {
      keepAct(desk, turn.id, act);
    }
  };
  return {
    ...call,
    acted,
    agentNameOf: (agent) => {
      const named = agent ? agentOf(desk.db, agent) : null;
      return named ? shortNameOf(named) : "A new agent";
    },
    askCard: async (ask, previewed) => {
      // His typed card is his phone's alone: never asked through the door, even forced past its input.
      if (ask.typed) {
        throw new Refused("not_asked", TYPED_ONLY_REFUSAL);
      }
      if (word !== "his") {
        // Every card is previewed first: the agent reads it as he will, then asks it (his word of 22 Nov 2026).
        return await askedOrPreviewOf(
          askDecision(desk, s, ask, previewed ?? null)
        );
      }
      const settled = withdrawOrKeepOf(ask);
      if (settled) {
        return await requestDecision(OWNER_ASKER, settled);
      }
      const asked = await requestDecision(OWNER_ASKER, {
        ...ask,
        changed: changedOn(desk, turn?.id, ask.changed),
      });
      acted({ decision: asked.id, kind: "decision" });
      return asked;
    },
    askedVia: { via: "session", why: "asked through Ask Life" },
    askLifeRefOf: (tool, detail) => askLifeRefOf(desk, turn?.id, tool, detail),
    byOf: (said) => ({
      from: isSpoken(said ?? "") ? "spoken" : "typed",
      said: hisWords(said),
    }),
    canContinueOnMac: false,
    hisWords,
    isSpoken,
    needsTapConfirm: false,
    report: () => undefined,
    word,
  };
}
