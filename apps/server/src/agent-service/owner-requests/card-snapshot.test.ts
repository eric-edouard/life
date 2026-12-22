import type { Mock } from "bun:test";
import { describe, expect, it, onTestFinished, spyOn } from "bun:test";
import { appendFile, rm } from "node:fs/promises";

import type { AssignmentRow } from "../../agent-service-reads/agent-service-read";
import { queuedEvents } from "../../agent-service-reads/agent-service-read";
import { clock, HOUR } from "../../core/clock";
import { OWNER_REQUESTS } from "../../memory/owner-requests/submitted-request-events";
import type { SourceEvent } from "../../records/source";
import { TICK_PHASES, tick } from "../agent-service-cycle";
import { readAgentTurnContext } from "../assignments/agent-packet";
import { register } from "../assignments/assignment-writes";
import { writeWait } from "../store/agent-service-writes";
import {
  advance,
  chatSource,
  on,
  setup,
} from "../test-support/test-agent-service";

const cards: typeof import("../../memory/owner-requests/submitted-requests") =
  await import("../../memory/owner-requests/submitted-requests");
const state: typeof import("../../memory/owner-requests/submitted-request-state") =
  await import("../../memory/owner-requests/submitted-request-state");
const matters: typeof import("../../memory/needs-owner/matter-list") =
  await import("../../memory/needs-owner/matter-list");

const seed = async (
  context: ReturnType<typeof setup>,
  assignment: AssignmentRow
): Promise<void> => {
  await appendFile(
    OWNER_REQUESTS,
    `${JSON.stringify({
      schemaVersion: 3,
      kind: "asked",
      id: "dec_0123456789ab",
      agent: assignment.agent_id,
      asker: "agent_service",
      at: new Date().toISOString(),
      title: "Test card",
      question: "Test question?",
      ask: "Test pick",
      context: "Test context.",
      deadline: new Date(clock().getTime() + HOUR).toISOString(),
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      onSilence: "wait",
      links: [],
    })}\n`
  );
  writeWait(
    context.agentService.db,
    assignment.id,
    {
      events: [{ chat: "Test Ana" }],
      reason: "Test",
      until: new Date(clock().getTime() + HOUR).toISOString(),
    },
    false
  );
  context.agentService.sources = [
    chatSource([
      {
        at: new Date().toISOString(),
        chat: "Test Ana",
        fromMe: true,
        id: "whatsapp:test",
        sender: "Test Owner",
        source: "whatsapp",
        text: "Test",
      },
    ]),
  ];
};

const fixture = async (): Promise<{
  context: ReturnType<typeof setup>;
  assignment: AssignmentRow;
  read: Mock<typeof cards.agentQuestionsNow>;
  fold: Mock<typeof state.readAll>;
}> => {
  const context = setup();
  await rm(OWNER_REQUESTS, { force: true });
  const assignment = on(
    context.agentService,
    register(context.agentService, {
      brief: "Test",
      folder: context.dir,
      runtime: "fake",
    })
  );
  await seed(context, assignment);
  // Exercise the real answers/messages phases without dispatching runtimes or unrelated polls.
  const phases = TICK_PHASES.filter(
    (phase) => phase.name !== "answers" && phase.name !== "messages"
  ).map((phase) => spyOn(phase, "run").mockImplementation(() => undefined));
  const read = spyOn(cards, "agentQuestionsNow");
  const fold = spyOn(state, "readAll");
  onTestFinished(async () => {
    read.mockRestore();
    fold.mockRestore();
    for (const phase of phases) {
      phase.mockRestore();
    }
    context.agentService.db.close();
    await rm(context.dir, { force: true, recursive: true });
  });
  return { context, assignment, read, fold };
};

describe("desk-card-snapshot-shared", () => {
  it("folds once for the tick's answer and own-send polls when requests are unchanged", async () => {
    const { context, read, fold } = await fixture();
    await tick(context.agentService);
    expect(read.mock.results[0]?.value).toHaveLength(1);
    expect(fold).toHaveBeenCalledTimes(1);
  });

  it("reuses unchanged folds across ticks and invalidates on new requests", async () => {
    const { context, read, fold } = await fixture();
    await tick(context.agentService);
    const first = read.mock.results[0]?.value;
    advance(1);
    await tick(context.agentService);
    expect(read.mock.results[1]?.value).toBe(first);
    expect(fold).toHaveBeenCalledTimes(1);
    await appendFile(OWNER_REQUESTS, "\n");
    await tick(context.agentService);
    expect(fold).toHaveBeenCalledTimes(2);
  });

  it("passes one snapshot through packet helpers and reuses the previous tick's fold", async () => {
    const { context, assignment, read, fold } = await fixture();
    const packetMatter = spyOn(matters, "readPacketMatter").mockResolvedValue({
      book: [],
      ids: ["test-project"],
      matter: undefined,
      situations: [],
    });
    onTestFinished(() => packetMatter.mockRestore());
    await tick(context.agentService);
    const first = read.mock.results[0]?.value;
    read.mockClear();
    await readAgentTurnContext(context.agentService, assignment, false);
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.results[0]?.value).toBe(first);
    expect(fold).toHaveBeenCalledTimes(1);
  });
});

describe("desk-card-snapshot-shared: mid-tick sends", () => {
  it("observes a sent line written after answers before polling own messages", async () => {
    const { context, assignment, fold } = await fixture();
    const messages: SourceEvent[] = [];
    context.agentService.sources = [chatSource(messages)];
    await tick(context.agentService);
    advance(1);
    messages.push({
      at: clock().toISOString(),
      chat: "Test Ana",
      fromMe: true,
      id: "whatsapp:late-send",
      sender: "Test Owner",
      source: "whatsapp",
      text: "Test",
    });
    TICK_PHASES.filter((phase) => phase.name === "gate").map((phase) =>
      spyOn(phase, "run").mockImplementation(() =>
        appendFile(
          OWNER_REQUESTS,
          `${JSON.stringify({
            schemaVersion: 3,
            kind: "sent",
            id: "dec_0123456789ab",
            at: clock().toISOString(),
            eventId: "whatsapp:late-send",
          })}\n`
        )
      )
    );
    await tick(context.agentService);
    expect(queuedEvents(context.agentService.db, assignment.id)).toHaveLength(
      0
    );
    expect(fold).toHaveBeenCalledTimes(2);
  });
});
