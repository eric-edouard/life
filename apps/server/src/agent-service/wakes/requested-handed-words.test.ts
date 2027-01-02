import { describe, expect, it } from "bun:test";

import { openAssignments } from "../../agent-service-reads/agent-service-read";
import { readForwardedOwnerAsk } from "../../agent-service-reads/forwarded-ask-reads";
import { selectQueuedEvents } from "../../agent-service-reads/turn-event-reads";
import { MIN } from "../../core/clock";
import { readSettings, setSettings } from "../../core/settings";
import { tellAssignment } from "../assignments/assignment-writes";
import { forwardedWordsOf } from "../assignments/forwarded-ask";
import {
  askAssignment,
  hasUnreadQuestion,
  readAssignmentQuestion,
} from "../main-session/main-questions";
import { readAssignmentOriginConversation } from "../main-session/main-session-handed-work";
import { receiveSpokenAndForwardedOwnerAsks } from "../main-session/spoken-and-told-ask-intake";
import { openEntry } from "../main-session/thread-entries";
import { closeOpenAssignment } from "../store/assignment-store-writes";
import { MATTER } from "../test-support/held-matter";
import type { Fixture } from "../test-support/requested-controls-fixture";
import {
  direct,
  point,
  registeredAfterActivation,
  restart,
} from "../test-support/requested-controls-fixture";
import {
  advance,
  seeding,
  finishAssignmentViaTool,
  on,
} from "../test-support/test-agent-service";

const handoff = (
  t: Fixture,
  agent: string,
  words: string
): { askId: string; entry: number } => {
  const service = t.agentService;
  const entry = openEntry(service.db, { words });
  const askId = tellAssignment(service, on(service, agent).id, words, {
    entry,
    ref: `handoff-${agent}-${entry}`,
  });
  return { askId, entry };
};

const switched = async (
  isQueued: boolean
): Promise<{
  fresh: ReturnType<typeof handoff>;
  old: ReturnType<typeof handoff>;
  packet: string | undefined;
  s: ReturnType<typeof on>;
  service: Fixture["agentService"];
}> => {
  const { t, agent } = await registeredAfterActivation();
  const old = handoff(t, agent, "first job");
  if (isQueued) {
    await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  }
  await point(t, agent);
  const fresh = handoff(t, agent, "new job");
  await receiveSpokenAndForwardedOwnerAsks(t.agentService);
  await restart(t);
  return {
    service: t.agentService,
    s: on(t.agentService, agent),
    old,
    fresh,
    packet: t.fake.said[1]?.message,
  };
};

const questionId = (id: string | undefined): string => {
  if (id === undefined) {
    throw new Error("test question was refused");
  }
  return id;
};

const enableTestRuntime = (t: Fixture): void => {
  t.agentService.runtimes.claude = t.fake.runtime;
  setSettings({
    agentService: {
      ...readSettings().agentService,
      defaultSelection: { instanceId: "claude", model: "default" },
    },
  });
};

const displaced = async (): Promise<{
  t: Fixture;
  askId: string;
  receiver: ReturnType<typeof on>;
}> => {
  const { t, agent } = await registeredAfterActivation();
  const { askId } = handoff(t, agent, "first job");
  const service = t.agentService;
  enableTestRuntime(t);
  closeOpenAssignment(service.db, on(service, agent).id, { outcome: "done" });
  await receiveSpokenAndForwardedOwnerAsks(service);
  const receiver = openAssignments(service.db).find((s) =>
    selectQueuedEvents(service.db, s.id).some((e) => e.eventId === askId)
  );
  if (!receiver) {
    throw new Error("no displaced handoff");
  }
  return { t, askId, receiver };
};

describe("requested-work-restart displaced words", () => {
  it("checks the receiving assignment again after displaced work changes subject", async () => {
    const { t, askId, receiver } = await displaced();
    const service = t.agentService;
    expect(readForwardedOwnerAsk(service, receiver, askId).words).toBe(
      "first job"
    );
    await point(t, receiver.agent_id);
    expect(on(service, receiver.agent_id).matter_id).toBe(MATTER.id);
    expect(() => readForwardedOwnerAsk(service, receiver, askId)).toThrow(
      "no told ask"
    );
  });
});

describe("requested-work-restart handed words", () => {
  it.each([true, false])(
    "isolates handoffs across re-point (already queued = %s)",
    async (queued) => {
      const { service, s, old, fresh, packet } = await switched(queued);
      expect(packet).toContain(fresh.askId);
      expect(packet).toContain('"words":"new job"');
      expect(packet).not.toContain("first job");
      expect(packet).not.toContain(old.askId);
      expect(() => readForwardedOwnerAsk(service, s, old.askId)).toThrow(
        "no told ask"
      );
      expect(readForwardedOwnerAsk(service, s, fresh.askId).words).toBe(
        "new job"
      );
      expect(
        readAssignmentOriginConversation(service, s, old.entry)
      ).toHaveProperty("error");
      const origin = readAssignmentOriginConversation(service, s, fresh.entry);
      expect(origin.entries?.map((e) => e.words)).toStrictEqual(["new job"]);
    }
  );

  it("a question on the new subject needs a read before the worker can finish", async () => {
    const { t, agent } = await direct("re_point");
    const service = t.agentService;
    const s = on(service, agent);
    const fresh = askAssignment(service, s.id, "new question");
    await restart(t);
    expect(hasUnreadQuestion(service.db, s)).toBe(true);
    expect(readAssignmentQuestion(service, s, questionId(fresh.id)).words).toBe(
      "new question"
    );
    await finishAssignmentViaTool(service, agent);
  });
  it("only a question for the new subject can hold the new turn open", async () => {
    const { t, agent } = await registeredAfterActivation();
    const service = t.agentService;
    const s = on(service, agent);
    advance(MIN);
    const old = askAssignment(service, s.id, "old question");
    await point(t, agent);
    await restart(t);
    expect(hasUnreadQuestion(service.db, s)).toBe(false);
    expect(() =>
      readAssignmentQuestion(service, s, questionId(old.id))
    ).toThrow("no question");
    await finishAssignmentViaTool(service, agent);
  });
});

it("only the receiving assignment sees a live quote, as data", async () => {
  const { service, s, fresh } = await switched(true);
  const events = [
    { name: "ask.told", payload: JSON.stringify({ ask: fresh.askId }) },
  ] as const;
  expect(forwardedWordsOf(service, s, events)[0]).toContain(
    'from="read_forwarded_owner_ask"'
  );
  expect(forwardedWordsOf(service, { id: "sibling" }, events)).toEqual([]);
  seeding(service.db).run(
    "update thread_entry set deleted_at=asked_at where id=?",
    [fresh.entry]
  );
  expect(forwardedWordsOf(service, s, events)).toEqual([]);
  expect(() => readForwardedOwnerAsk(service, s, fresh.askId)).toThrow(
    "no told ask"
  );
});
