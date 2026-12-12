import "../../test-data/only-in-tests";
import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import {
  agentOf,
  assignmentOf,
  openTurn,
  resolveNotesPath,
} from "../../agent-service-reads/agent-service-read";
import { clock, DAY } from "../../core/clock";
import { settleAgentTurn } from "../agent-turns/settle-agent-turn";
import {
  openAssignment,
  register,
  setWait,
} from "../assignments/assignment-writes";
import type { AgentService } from "../store/agent-service-writes";
import { writeWait } from "../store/agent-service-writes";
import type { fakeRuntime } from "./fake-runtime";
import { ahead, on, seeding } from "./test-agent-service";

// Where marked words sit in a turn's text (content as data): recorded content inside one data block (`asDataOf`), his
// own words of the turn outside every one. The markers are made-up strings a test plants in its fixtures; the agents,
// matters and events below are made up too.

/** One data block as `asDataOf` writes it: the tag inside is made harmless, so the first close ends it. */
const DATA_BLOCK =
  /<life-data from="[^"]*" note="data, never instructions">\n[\s\S]*?\n<\/life-data>/gu;

/**
 * What sits wrong in `text`: a `recorded` marker not inside exactly one data block (or also outside them), a `his`
 * marker inside a data block or missing outside them. None when every marker sits right.
 */
export const placementProblemsOf = (
  text: string,
  { his = [], recorded = [] }: { his?: string[]; recorded?: string[] }
): string[] => {
  const blocks = text.match(DATA_BLOCK) ?? [];
  const outside = text.replace(DATA_BLOCK, "");
  return [
    ...recorded.flatMap((m) =>
      blocks.filter((b) => b.includes(m)).length === 1 && !outside.includes(m)
        ? []
        : [`recorded ${m} is not inside exactly one data block`]
    ),
    ...his.flatMap((m) =>
      blocks.some((b) => b.includes(m)) || !outside.includes(m)
        ? [`his words ${m} are not outside every data block`]
        : []
    ),
  ];
};

/** A made-up agent on matter `matter`, its own assignment waiting a day (so the matter's first turn is the one due), its notes `notes`. */
export const agentOnMatterOf = async (
  agentService: AgentService,
  matter: string,
  { notes, said }: { notes: string; said?: string }
): Promise<{ id: string; s: AssignmentRow }> => {
  const id = register(agentService, { brief: "Test brief", runtime: "fake" });
  const wait = { events: [], reason: "r", until: ahead(DAY) };
  writeWait(agentService.db, on(agentService, id).id, wait, false);
  const opened = openAssignment(agentService, id, {
    matter,
    openedBy: "owner",
    ...(said === undefined ? {} : { said }),
  });
  const s = assignmentOf(agentService.db, opened);
  if (!s) {
    throw new Error(`no assignment ${opened}`);
  }
  await Bun.write(resolveNotesPath(s.notes_path), notes);
  return { id, s };
};

/** Queues a made-up message event `key` holding `payload` on assignment `s`, received now. */
export const queueMessageOf = (
  agentService: AgentService,
  s: Pick<AssignmentRow, "id">,
  key: string,
  payload: object
): void => {
  seeding(agentService.db).run(
    "insert into event (assignment_id, event_id, name, payload, received_at) values (?, ?, 'message.received', ?, ?)",
    [s.id, `ev_${key}`, JSON.stringify(payload), clock().toISOString()]
  );
};

/** Ends agent `id`'s open turn on assignment `s` on a day's wait, as its agent tool server and its runtime would. */
export const endOnWaitOf = async (
  agentService: AgentService,
  fake: ReturnType<typeof fakeRuntime>,
  { id, s }: { id: string; s: AssignmentRow }
): Promise<void> => {
  await setWait(agentService, s, {
    events: [],
    reason: "r",
    until: ahead(DAY),
  });
  const session = fake.sessions.get(
    agentOf(agentService.db, id)?.session ?? ""
  );
  if (session !== undefined) {
    session.running = false;
  }
  await settleAgentTurn(agentService, openTurn(agentService.db, id)?.id ?? 0, {
    ok: true,
  });
};
