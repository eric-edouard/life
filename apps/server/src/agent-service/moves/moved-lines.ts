import { agentOf } from "../../agent-service-reads/agent-service-read";
import {
  runtimeWordOf,
  shortNameOf,
  unfinishedMoves,
} from "../../agent-service-reads/move-read";
import { briefText } from "../../models/prompt-parts";
import type { AgentService } from "../store/agent-service-writes";

// What a move's or a return's new holder is told (`agent-moves.ts` runs the move): its lines from Life's own record.

/**
 * One line an agent is told of a move (`prompts/move-lines.v1.md`): its part, `link` (a session's) joined when there is
 * one through `linkPart`. Every move's and return's last line is `workspaceFirst`: where it works in files, what is there
 * beats what it was told (Cindy's handoff).
 */
const moveLineOf = (
  part: string,
  fills: Record<string, string>,
  link?: string | null,
  linkPart = "lastSession"
) =>
  briefText(
    "move-lines.v1",
    typeof link === "string" && link !== "" ? [part, linkPart] : [part],
    {
      ...fills,
      ...(typeof link === "string" && link !== "" ? { link } : {}),
    }
  );

/** What a move's new holder's turn is told: move `ask`'s handover while its first turn hasn't begun; nothing on any other turn. */
export function movedLinesOf(agentService: AgentService, ask: string | null) {
  const { db } = agentService;
  if (typeof ask !== "string" || ask === "") {
    return [];
  }
  const m = unfinishedMoves(db).find((x) => x.ask === ask);
  const from = m && agentOf(db, m.agent_id);
  if (!(m && from)) {
    return [];
  }
  const line =
    (m.assignment_id ?? "") !== ""
      ? moveLineOf(
          "moved",
          { from: shortNameOf(from), runtime: runtimeWordOf(from.runtime) },
          from.link,
          "movedLink"
        )
      : moveLineOf(
          "runtimeSwitched",
          {
            from: runtimeWordOf(m.from_runtime ?? ""),
            runtime: runtimeWordOf(m.to_runtime ?? ""),
          },
          m.from_link
        );
  return [line, moveLineOf("workspaceFirst", {})];
}

/** A matter move's new holder's brief: the agent it moved from, `from`, and the matter's `name`. */
export const movedBriefOf = (from: string, name: string) =>
  moveLineOf("movedBrief", { from, name });
