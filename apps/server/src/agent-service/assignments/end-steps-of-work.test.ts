import { afterEach, expect, mock, spyOn, test } from "bun:test";

import { assignmentOf } from "../../agent-service-reads/agent-service-read";
import { clock, DAY } from "../../core/clock";
import { readMatterById } from "../../memory/matters/matter-index-reads";
import { appendMatterEvents } from "../../memory/matters/matter-writer";
import * as sources from "../../memory/units/sources";
import { reconcileAgentService } from "../agent-turns/recover-agent-turns";
import { assignmentRecordOf } from "../main-session/main-session-handed-work";
import { openAgentServiceStore } from "../store/agent-service-writes";
import {
  ahead,
  on,
  setup,
  toDo,
  withBook,
} from "../test-support/test-agent-service";
import {
  endAgentsOnOverMatters,
  MATTER_DONE_OUTCOME,
} from "../wakes/close-over-matter-assignments";
import {
  endStepsOfWork,
  register,
  replaceMatterWorkNotes,
  setAssignmentWakeConditions,
} from "./assignment-writes";

// An agent closes the steps its work completed (the owner's ruling of 19 Dec 2026: no forced closing card), on raw
// proof only. Made-up matter, steps and refs.

afterEach(() => mock.restore());

const MATTER = "matter_00000000e5d1";
const PAY = "obs_00000000e5d1";
const TELL = "obs_00000000e5d2";
const PAID = "msg:whatsapp|paid-made-up";
const TOLD = "msg:whatsapp|told-sam";

test("an agent ends its matter's steps its work did, citing proof; the last one closes the matter; an unknown step writes nothing", async () => {
  spyOn(sources, "enabledSources").mockReturnValue(sources.SOURCES);
  await withBook(
    [toDo(PAY, "I'll pay the plumber"), toDo(TELL, "I'll tell Sam")],
    { id: MATTER, steps: [PAY, TELL] },
    () => {
      const s = { matter_id: MATTER };
      expect(endStepsOfWork(s, ["obs_00000000ffff"], [PAID])).toEqual({
        error: `Not done: ${MATTER} has no step obs_00000000ffff (\`read_matter\` lists its steps).`,
      });
      const first = endStepsOfWork(s, [PAY], [PAID]);
      expect(first).toMatchObject({ isMatterClosed: false });
      expect("ended" in first && first.ended).toHaveLength(1);
      // Again: already ended, nothing more to write.
      expect(endStepsOfWork(s, [PAY], [PAID])).toEqual({
        ended: [],
        isMatterClosed: false,
      });
      expect(endStepsOfWork(s, [TELL], [TOLD])).toMatchObject({
        isMatterClosed: true,
      });
      expect(readMatterById(MATTER)?.steps.map((x) => x.ending)).toEqual([
        "done",
        "done",
      ]);
      expect(endStepsOfWork({ matter_id: null }, [PAY], [PAID])).toEqual({
        error: "Not done: this assignment works no matter.",
      });
      return Promise.resolve();
    }
  );
});

test("a proof that is Life's own reading or a made-up string ends nothing", async () => {
  spyOn(sources, "enabledSources").mockReturnValue(sources.SOURCES);
  await withBook(
    [toDo(PAY, "I'll pay the plumber")],
    { id: MATTER, steps: [PAY] },
    () => {
      const s = { matter_id: MATTER };
      for (const proof of [TELL, "dec_00000000e5d1", "done", "c1"]) {
        expect(endStepsOfWork(s, [PAY], [proof])).toEqual({
          error: `Not done: ${proof} is no raw record (cite the message, mail, payment or to-do item that shows the step done, as \`read_*\` gave its ref).`,
        });
      }
      // One bad proof beside a good one still ends nothing.
      expect(endStepsOfWork(s, [PAY], [PAID, "done"])).toHaveProperty("error");
      expect(readMatterById(MATTER)?.steps.map((x) => x.ending)).toEqual([
        undefined,
      ]);
      return Promise.resolve();
    }
  );
});

test("a step he reopened stays his: the agent is told why, not a code", async () => {
  spyOn(sources, "enabledSources").mockReturnValue(sources.SOURCES);
  await withBook(
    [toDo(PAY, "I'll pay the plumber"), toDo(TELL, "I'll tell Sam")],
    { id: MATTER, steps: [PAY, TELL] },
    () => {
      const s = { matter_id: MATTER };
      endStepsOfWork(s, [PAY], [PAID]);
      const step = readMatterById(MATTER)?.steps[0]?.id ?? "";
      appendMatterEvents([
        {
          at: clock().toISOString(),
          by: "owner",
          kind: "step_reopened",
          matterId: MATTER,
          step,
        },
      ]);
      expect(endStepsOfWork(s, [PAY], [PAID])).toEqual({
        error:
          "Not done: the matter kept it open: a step he reopened stays his until a raw record newer than his reopen shows it done.",
      });
      return Promise.resolve();
    }
  );
});

// Case `goal-only-matter-rewoken`: an inferred matter opened with no step of its own shows its goal as a step on its
// raw source; its worker judged it done and ended that step, was refused ("has no step"), finished, and each of his
// later messages in the chat matched its watch and woke a fresh worker. Ending the shown step closes the matter and its watch.
test("ending the goal step a step-less matter shows closes it and its watch, never on the raising line alone", async () => {
  spyOn(sources, "enabledSources").mockReturnValue(sources.SOURCES);
  await withBook([], { id: MATTER, steps: [] }, () => {
    const s = { matter_id: MATTER };
    const at = clock().toISOString();
    appendMatterEvents([
      {
        at,
        by: "code",
        kind: "watch",
        matterId: MATTER,
        watch: {
          ends: false,
          expects: "He answers the plumber",
          triggers: [{ chat: "+15550100", from_me: true }],
        },
      },
    ]);
    expect(readMatterById(MATTER)?.steps).toEqual([]);
    expect(readMatterById(MATTER)?.watch).toBeDefined();
    // The line that raised it proves nothing.
    expect(
      endStepsOfWork(s, ["msg:whatsapp|plumber"], ["msg:whatsapp|plumber"])
    ).toEqual({
      error:
        "Not done: the matter kept it open: its close needs a raw record besides the line that raised it, newer than any reopen of his.",
    });
    expect(readMatterById(MATTER)?.lifecycle).toBe("open");
    expect(endStepsOfWork(s, ["msg:whatsapp|plumber"], [PAID])).toEqual({
      ended: ["msg:whatsapp|plumber"],
      isMatterClosed: true,
    });
    const closed = readMatterById(MATTER);
    expect(closed?.lifecycle).toBe("closed");
    expect(closed?.watch).toBeUndefined();
    // A second worker on the closed matter is told it is done.
    expect(endStepsOfWork(s, ["msg:whatsapp|plumber"], [PAID])).toEqual({
      ended: [],
      isMatterClosed: true,
    });
    return Promise.resolve();
  });
});

test("a reply leaves the unpaid bill and its wait alive across restart until proof of payment ends the work", async () => {
  spyOn(sources, "enabledSources").mockReturnValue(sources.SOURCES);
  const { agentService, path } = setup();
  await withBook(
    [toDo(TELL, "I'll tell Sam"), toDo(PAY, "I'll pay the plumber")],
    { id: MATTER, steps: [TELL, PAY] },
    async () => {
      const worker = register(agentService, {
        brief: "Pay the plumber",
        runtime: "fake",
        matter: MATTER,
      });
      const s = on(agentService, worker);
      const note = "Sam replied. Check the bill before paying.";
      const until = ahead(DAY);
      expect(replaceMatterWorkNotes(agentService, s, note)).toMatchObject({
        persisted: true,
      });
      const reason = "The plumber sends the final bill";
      await setAssignmentWakeConditions(agentService, s, {
        events: [{ chat: "chat-plumber", from_me: false }],
        reason,
        until,
      });
      expect(endStepsOfWork(s, [TELL], [TOLD])).toMatchObject({
        isMatterClosed: false,
      });
      const restarted = { ...agentService, db: openAgentServiceStore(path) };
      try {
        await reconcileAgentService(restarted);
        await endAgentsOnOverMatters(restarted);
        expect(on(restarted, worker).id).toBe(s.id);
        expect(assignmentRecordOf(restarted, s.id)).toMatchObject({
          waits: [
            {
              matter: MATTER,
              reason,
              until,
              triggers: [{ chat: "chat-plumber" }],
            },
          ],
        });
        expect(readMatterById(MATTER)).toMatchObject({
          lifecycle: "open",
          body: note,
          watch: { expects: reason, until },
        });
        expect(endStepsOfWork(s, [PAY], [PAID])).toMatchObject({
          isMatterClosed: true,
        });
        await endAgentsOnOverMatters(restarted);
        expect(assignmentOf(restarted.db, s.id)?.outcome).toBe(
          MATTER_DONE_OUTCOME
        );
        expect(assignmentRecordOf(restarted, s.id)).toMatchObject({
          waits: [],
        });
        expect(readMatterById(MATTER)?.watch).toBeUndefined();
      } finally {
        restarted.db.close();
      }
    }
  );
});
