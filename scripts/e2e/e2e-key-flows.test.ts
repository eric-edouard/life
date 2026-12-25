import { describe, expect, mock, setSystemTime, spyOn, test } from "bun:test";
import { join } from "node:path";

import { HOUR } from "@life/server/src/core/clock";
import { gitOut } from "@life/server/src/core/git";
import { OWNER_DATA_DIR } from "@life/server/src/core/paths";
import { setSettings } from "@life/server/src/core/settings";
import { recordCorrections } from "@life/server/src/memory/corrections/record-corrections";
import { episodesStep } from "@life/server/src/memory/episodes/episodes";
import { loadTruth } from "@life/server/src/memory/identity/read-truth";
import { answerSubmittedRequest } from "@life/server/src/memory/needs-owner/answer-submitted-request";
import { submitOwnerRequest } from "@life/server/src/memory/needs-owner/submit-owner-request";
import { extract } from "@life/server/src/memory/observations/extract";
import { resolveDraft } from "@life/server/src/memory/owner-requests/draft-ask";
import { sendDraft } from "@life/server/src/memory/owner-requests/draft-send";
import { agentQuestionsNow } from "@life/server/src/memory/owner-requests/submitted-requests";
import { pages } from "@life/server/src/memory/pages/pages";
import { pagePath } from "@life/server/src/memory/store/memory-paths";
import { gather } from "@life/server/src/memory/units/gather";
import { readUnitDays } from "@life/server/src/memory/units/read-units";
import { sourceUnitsOf } from "@life/server/src/memory/units/unit-rules";
import type { AskOnceOptions } from "@life/server/src/models/contract/model-call";
import { ana, source } from "@life/server/src/test-data/draft-sources";
import { unit, verdict } from "@life/server/src/test-data/record-fixtures";
import { z } from "zod";

// Real validators/writers and answer/send gates; only source, model and transport boundaries are fake.
const NOW = new Date("2026-10-20T12:00:00.000Z");
const words = "I painted the garden shed blue today.";
const absent: ReturnType<typeof verdict>["when"] = verdict(unit()).when;
const spoken = {
  unit: unit({
    id: "unit_00000000eeef",
    date: "2026-10-20",
    start: NOW.toISOString(),
    end: NOW.toISOString(),
    stats: { chars: words.length, items: 1, fromMe: 1 },
  }),
  messages: [],
  text: words,
};
const ModelInput = z.object({
  episodes: z
    .array(z.object({ units: z.array(z.object({ id: z.string() })) }))
    .optional(),
  observations: z.array(z.object({ id: z.string() })).optional(),
  units: z.array(z.object({ id: z.string() })).optional(),
});
const episodeReply = (units: { id: string }[]): unknown => {
  const ids = units.map((u) => u.id);
  return {
    verdicts: ids.map((id) => ({
      id,
      area: "garden",
      importance: 2,
      reason: "A completed repair",
      type: "news",
      topics: [],
    })),
    episodes: [
      {
        id: "new",
        title: "Shed repaired",
        what: words,
        importance: 2,
        people: [],
        units: ids,
        start: "2026-10-20 12:00",
        end: absent,
      },
    ],
  };
};
const extractionReply = (episodes: { units: { id: string }[] }[]): unknown => ({
  observations: episodes.flatMap((e) =>
    e.units.map((u) => ({
      unit: u.id,
      quote: words,
      text: words,
      type: "news",
      importance: 2,
      confidence: 1,
      area: "garden",
      subjects: [],
      when: absent,
      validFrom: absent,
      validTo: absent,
    }))
  ),
});
const modelReply = (input: z.infer<typeof ModelInput>): unknown => {
  if (input.units !== undefined) {
    return episodeReply(input.units);
  }
  if (input.episodes !== undefined) {
    return extractionReply(input.episodes);
  }
  return {
    now: (input.observations ?? []).map((o) => ({
      text: words,
      cites: [o.id],
    })),
  };
};
const isolateTransports = async (): Promise<void> => {
  spyOn(globalThis, "fetch").mockRejectedValue(
    new Error("No external transport in headless flows")
  );
  const proc = await import("@life/server/src/core/proc");
  spyOn(proc, "exec").mockRejectedValue(
    new Error("No external process in headless flows")
  );
  spyOn(proc, "execOk").mockRejectedValue(
    new Error("No external process in headless flows")
  );
};
const installModel = async (): Promise<void> => {
  const voice = await import("@life/server/src/memory/units/unit-words");
  spyOn(voice, "voiceText").mockImplementation((units) =>
    Promise.resolve(units)
  );
  spyOn(voice, "spokenLines").mockResolvedValue(
    new Map([
      [
        spoken.unit.id,
        [
          {
            at: NOW.toISOString(),
            ref: "synthetic-turn",
            speaker: "person:me",
            text: words,
          },
        ],
      ],
    ])
  );
  const llm = await import("@life/server/src/models/llm");
  spyOn(llm, "hasQuota").mockReturnValue(false);
  const textCalls: { askOnce: (opts: AskOnceOptions) => Promise<unknown> } =
    llm;
  spyOn(textCalls, "askOnce").mockImplementation(({ input }) =>
    Promise.resolve(modelReply(ModelInput.parse(input)))
  );
};
const capture = async (): Promise<{
  page: string;
  stages: unknown[];
  storedUnits: string[];
}> => {
  setSettings({ sources: [] });
  gitOut(OWNER_DATA_DIR, ["init", "-q"]);
  await Bun.write(
    join(OWNER_DATA_DIR, "truth/areas.yaml"),
    "schemaVersion: 1\nareas:\n  - { id: garden, name: Garden }\n"
  );
  const chat = sourceUnitsOf(
    [
      {
        at: NOW.toISOString(),
        source: "whatsapp",
        chat: "synthetic-chat",
        id: "synthetic-1",
        sender: "me",
        fromMe: true,
        text: words,
      },
    ],
    () => absent
  );
  const evidence = {
    ...(await gather(
      { from: "2026-10-20", to: "2026-10-20" },
      { truth: await loadTruth(), resolve: () => absent },
      { files: false, voice: false }
    )),
    built: [...chat, spoken],
    skipped: [],
    failed: [],
    read: { whatsapp: 1, voice: 1 },
    conversations: [
      {
        id: spoken.unit.key,
        startedAt: NOW.toISOString(),
        endedAt: NOW.toISOString(),
        closed: true,
        turns: [],
      },
    ],
  };
  const stages = [
    await episodesStep(evidence),
    await extract(evidence, {
      endStepsOnRecords: () => [],
      mattersSince: () => [],
    }),
    await pages({ only: "garden", recordCorrections }),
  ];
  return {
    stages,
    page: await Bun.file(pagePath("area:garden")).text(),
    storedUnits: readUnitDays(["2026-10-20"]).map((u) => u.id),
  };
};
const submitRequestForOwner = (
  net: ReturnType<typeof source>
): ReturnType<typeof submitOwnerRequest> =>
  submitOwnerRequest(
    "planner",
    {
      title: "Arrange repair",
      question: "Send this reply?",
      context: "A made-up repair",
      deadline: "2026-10-22T12:00:00Z",
      draft: {
        channel: "whatsapp",
        to: "!ana:life.local",
        text: "Can you come Friday?",
        styleDigest: "none",
      },
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "wait", label: "Wait" },
      ],
      onSilence: "wait",
    },
    NOW,
    (draft, now) => resolveDraft(draft, now, [net])
  );

const answerCard = async () => {
  const sent: { text?: string; chat: string }[] = [];
  const net = source(
    "whatsapp",
    [ana({ at: "2026-10-19T12:00:00Z" })],
    false,
    undefined,
    (message) => {
      sent.push(message);
      return Promise.resolve(["$synthetic-event"]);
    }
  );
  const { id } = await submitRequestForOwner(net);
  const shown = agentQuestionsNow(NOW).find((card) => card.id === id);
  const deliver: typeof sendDraft = (draft, txn, steps) =>
    sendDraft(draft, txn, steps, [net]);
  const options = {
    now: new Date(NOW.getTime() + HOUR),
    via: "connector" as const,
    deliver,
  };
  setSystemTime(options.now);
  await answerSubmittedRequest(id, ["send"], undefined, options);
  return { sent, shown, id, options };
};

describe("e2e-key-flows 1", () => {
  test("e2e-capture-memory-page: source words become cited observations and a real page", async () => {
    await isolateTransports();
    try {
      setSystemTime(NOW);
      await installModel();
      const { page, stages, storedUnits } = await capture();
      expect({ page, stages, storedUnits }).toMatchObject({
        page: expect.stringContaining(words),
        stages: [
          { failed: 0 },
          { failed: 0, added: 2 },
          { failed: 0, pages: 1 },
        ],
        storedUnits: expect.arrayContaining([spoken.unit.id]),
      });
      expect(storedUnits).toHaveLength(2);
      expect(page).toContain("obs_");
    } finally {
      mock.restore();
      setSystemTime();
    }
  });
});
describe("e2e-key-flows 2", () => {
  test("e2e-ask-card-answer-send: the actual shown draft reaches only the fake sink, once", async () => {
    await isolateTransports();
    try {
      setSystemTime(NOW);
      const { sent, shown, id, options } = await answerCard();
      await expect(
        answerSubmittedRequest(id, ["send"], undefined, options)
      ).rejects.toThrow();
      expect(sent).toHaveLength(1);
      expect(sent[0]).toMatchObject({
        text: shown?.draft?.text,
        chat: "!ana:life.local",
      });
    } finally {
      mock.restore();
      setSystemTime();
    }
  });
});
