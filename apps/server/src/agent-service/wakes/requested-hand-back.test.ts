import { describe, expect, it } from "bun:test";

import { listeningAssignments } from "../../agent-service-reads/requested-work";
import { recordMatterControl } from "../../memory/matters/matter-controls";
import { holding, MATTER, STEP } from "../test-support/held-matter";
import type { Fixture } from "../test-support/requested-controls-fixture";
import { enable } from "../test-support/requested-controls-fixture";
import { toDo, withBook } from "../test-support/test-agent-service";
import { pollHandBacks } from "./hand-back";
import { wakeDue } from "./wake-due";

const handBack = (t: Fixture, when: string): void => {
  recordMatterControl(MATTER.id, { kind: "take" });
  pollHandBacks(t.agentService);
  if (when === "after") {
    enable();
  }
  recordMatterControl(MATTER.id, { kind: "hand_back" });
  if (when === "before") {
    enable();
  }
};

describe("requested-work-restart", () => {
  it.each(["before", "after"])(
    "hand-back %s activation, polled late",
    async (when) => {
      await withBook([toDo(STEP, "Fix the boiler")], MATTER, async () => {
        const t = await holding();
        handBack(t, when);
        recordMatterControl(MATTER.id, { kind: "defer" });
        pollHandBacks(t.agentService);
        await wakeDue(t.agentService);
        expect(t.fake.said).toHaveLength(when === "after" ? 2 : 1);
        expect(listeningAssignments(t.agentService.db)).toHaveLength(0);
      });
    }
  );
});
