import { describe, expect, test as it, spyOn } from "bun:test";

import { setSettings, settings } from "../../core/settings";
import { isMatterRecordsCurrent } from "../../memory/matters/matters";
import {
  PROCESSING_STEPS,
  processingStepOf,
  runNightProcessing,
  stepContext,
} from "./processing-steps";

const runSpokenConversations = (now: Date) =>
  runNightProcessing(
    { at: "", step: (_name, work) => work() },
    { now },
    PROCESSING_STEPS.filter(
      (step): boolean =>
        step.name === "conversation-summaries" || step.name === "voice-naming"
    )
  );

describe("night voice naming", (): void => {
  it("nightly-voice-naming-without-lifelog, spoken-conversations-skip-when-not-listening: a voice naming that cannot read lifelog's voices is logged once under its step and the night goes on", async (): Promise<void> => {
    const [summaries, summaryWriter, naming, who, logs, sources] =
      await Promise.all([
        import("../../memory/people/conversation-summaries"),
        import("../../memory/people/conversation-summaries-writer"),
        import("../../memory/people/voice-naming"),
        import("../../memory/people/read-people"),
        import("../../core/log"),
        import("../../memory/units/sources"),
      ]);
    const listening = spyOn(sources, "listening").mockReturnValue(false);
    const people = await who.readPeople();
    const spies = [
      listening,
      spyOn(who, "readPeople").mockResolvedValue(people),
      spyOn(summaries, "readConversationSummaryWork").mockResolvedValue({
        counts: { conversations: 0, parts: 0 },
        parts: [],
        readAt: new Date("2026-10-20T00:00:00.000Z"),
      }),
      spyOn(summaryWriter, "conversationSummaries").mockResolvedValue({
        calls: 0,
        failed: 0,
        model: "test",
        ms: 0,
        run: "r1",
        stored: 0,
      }),
      spyOn(naming, "readVoiceNamingWork").mockRejectedValue(
        new Error("voice naming needs a newer voice server")
      ),
    ];
    const logged = spyOn(logs, "log").mockImplementation(
      (): undefined => undefined
    );
    const before = settings().voiceNaming;
    setSettings({ voiceNaming: true });
    try {
      await runSpokenConversations(new Date());
      expect(spies[1]).not.toHaveBeenCalled();
      listening.mockReturnValue(true);
      await runSpokenConversations(new Date());
      expect(logged.mock.calls).toStrictEqual([
        [
          "run.error",
          {
            error: "voice naming needs a newer voice server",
            errorType: "Error",
            step: "memory.voice-naming",
          },
        ],
      ]);
    } finally {
      setSettings({ voiceNaming: before });
      logged.mockRestore();
      for (const spy of spies) {
        spy.mockRestore();
      }
    }
  });
});

describe("night phase inventory", (): void => {
  it("a pause in an optional step still stops the night without a failed outcome", async () => {
    const paused = Object.assign(new Error("waiting"), {
      name: "model_paused",
    });
    const rows = PROCESSING_STEPS.filter(
      (s) => s.name === "project-situations"
    ).map((s) => ({
      ...s,
      nightWhen: undefined,
      run: () => Promise.reject(paused),
    }));
    await expect(
      runNightProcessing(
        { at: "", step: (_name, work) => work() },
        { now: new Date("2026-12-10T10:00:00Z") },
        rows
      )
    ).rejects.toBe(paused);
  });

  it("host-phase-inventory: replacing a phase preserves order and a logged failure remains an outcome", async (): Promise<void> => {
    const visited: string[] = [];
    const rows: typeof PROCESSING_STEPS = PROCESSING_STEPS.map((step) => ({
      ...step,
      nightWhen: undefined,
      run: () => {
        visited.push(step.name);
        if (step.name === "project-situations") {
          return Promise.reject(new Error("made-up failure"));
        }
        return Promise.resolve({ failed: 0 });
      },
    }));
    const result = await runNightProcessing(
      { at: "", step: (_name, work) => work() },
      { now: new Date("2026-12-10T10:00:00Z") },
      rows
    );
    expect(visited).toStrictEqual(
      PROCESSING_STEPS.filter((s): boolean => s.inNight === true).map(
        (s) => s.name
      )
    );
    expect(result["project-situations"]).toStrictEqual({
      error: "made-up failure",
      state: "failed",
    });
    expect(result.index?.state).toBe("ok");
    expect(visited.indexOf("matters")).toBeGreaterThan(
      visited.indexOf("extract")
    );
  });

  it("matter-records-stamp-before-people: the night rejects a change between its shared people and records reads", async (): Promise<void> => {
    using read = spyOn(
      await import("../../memory/people/read-people"),
      "readPeople"
    );
    using stamp = spyOn(
      await import("../../memory/people/people-stamp"),
      "readPeopleStamp"
    );
    stamp.mockImplementation((): "before" | "after" =>
      read.mock.calls.length === 0 ? "before" : "after"
    );
    const ctx = stepContext();
    const records = processingStepOf("matter-records");
    await records.run(ctx);
    expect(stamp.mock.invocationCallOrder[0]).toBeLessThan(
      read.mock.invocationCallOrder[0] ?? 0
    );
    await records.run(ctx);
    expect(read).toHaveBeenCalledTimes(1);
    expect(ctx.records && isMatterRecordsCurrent(ctx.records)).toBe(false);
  });
});

it("reserve leaves current evidence and local processing active and rechecks optional work", async () => {
  const visited: string[] = [];
  const inventory = PROCESSING_STEPS.map((step) => ({
    ...step,
    nightWhen: undefined,
    run: (): Promise<{ failed: number }> => {
      visited.push(step.name);
      return Promise.resolve({ failed: 0 });
    },
  }));
  let checks = 0;
  await runNightProcessing(
    { at: "", step: (_name, work) => work() },
    { now: new Date(), mayEnrich: () => Promise.resolve(++checks === 1) },
    inventory
  );
  expect(visited).toContain("icons");
  expect(visited).toContain("extract");
  expect(visited).toContain("index");
  expect(visited).not.toContain("pages");
  expect(visited).not.toContain("conversation-summaries");
});

it("learned-skills is registered as an enrichment nightly step only", () => {
  const step = processingStepOf("learned-skills");
  expect(step.inNight).toBe(true);
  expect(step.enrichment).toBe(true);
  expect(step.logStep).toBe("memory.learned-skills");
  expect(step.perNight).toBeTruthy();
});
