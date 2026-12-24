import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, rmSync } from "node:fs";

import { z } from "zod";

import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import * as models from "../../models/llm";
import { Correction } from "../../records/correction";
import {
  LearnedSkillEvent as LearnedSkillEventSchema,
  learnedSkillIdOf,
} from "../../records/learned-skill";
import { madeBy } from "../../test-data/record-fixtures";
import { INSTRUCTIONS, OwnerInstruction } from "../matters/instructions";
import {
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "../owner-requests/submitted-request-events";
import {
  readLearnedSkills,
  readLearnedSkillsCatalog,
} from "../reads/learned-skills";
import {
  CORRECTIONS,
  INDEX,
  LEARNED_SKILLS,
  LEARNED_SKILLS_STATE,
  OWNER_REQUESTS,
} from "../store/memory-paths";
import { learnSkills } from "./learn-skills-writer";

const NOW = new Date("2026-12-24T05:00:00.000Z");

const cleanup = () => {
  for (const path of [
    LEARNED_SKILLS,
    LEARNED_SKILLS_STATE,
    OWNER_REQUESTS,
    INDEX,
    CORRECTIONS,
    INSTRUCTIONS,
  ]) {
    rmSync(path, { force: true });
  }
  setSettings({ memory: { hiddenSources: [] } });
};

afterEach(cleanup);

const appendHandEditedCard = (
  id: string,
  askedAt: string,
  editedAt: string,
  originalText: string,
  editedText: string,
  channel: "gmail" | "whatsapp" = "whatsapp"
) => {
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      asker: "assistant",
      at: askedAt,
      deadline: "2026-12-25T12:00:00.000Z",
      draft: {
        channel,
        chat: "sam@s.whatsapp.net",
        text: originalText,
        to: "Sam",
      },
      id,
      kind: "asked",
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "no", label: "Drop" },
      ],
      question: "Send this reply to Sam?",
      recommended: "send",
      schemaVersion: OWNER_REQUESTS_VERSION,
      title: "Reply to Sam",
    },
    {
      at: editedAt,
      bubblesByOwner: [0],
      draft: {
        channel,
        chat: "sam@s.whatsapp.net",
        text: editedText,
        to: "Sam",
      },
      id,
      kind: "draft-edited",
      schemaVersion: OWNER_REQUESTS_VERSION,
    },
  ]);
};

test("skips model call when there is no new feedback", async () => {
  const ask = spyOn(models, "askOnce").mockResolvedValue({
    learn: [],
    retire: [],
    update: [],
  });
  try {
    const res = await learnSkills({ now: NOW });
    expect(res).toEqual({
      calls: 0,
      failed: 0,
      learned: 0,
      retired: 0,
      updated: 0,
    });
    expect(ask).not.toHaveBeenCalled();
  } finally {
    ask.mockRestore();
  }
});

test("captures original vs hand-edited draft delta, deduplicates repeats, and never writes instructions.jsonl", async () => {
  appendHandEditedCard(
    "dec_111111111111",
    "2026-12-23T10:00:00.000Z",
    "2026-12-23T10:05:00.000Z",
    "Hi Sam! I could do Wednesday, Thursday at 3pm, or Friday. Let me know!",
    "Thursday at 3pm works."
  );

  let seenInput: unknown;
  const ask = spyOn(models, "askOnce").mockImplementation((call) => {
    seenInput = call.input;
    return Promise.resolve({
      learn: [
        {
          description:
            "Keep scheduling drafts to Sam short with one concrete time.",
          reason: "Avery shortened a multi-option draft to Sam into one line.",
          refs: ["dec_111111111111", "dec_hallucinated"],
          scope: { channel: "whatsapp", person: "person:sam" },
          text: "Propose one concrete time in one short line.",
        },
      ],
      retire: [],
      update: [],
    });
  });

  try {
    const first = await learnSkills({
      now: NOW,
      since: "2026-12-23T05:00:00.000Z",
    });
    expect(first).toEqual({
      calls: 1,
      failed: 0,
      learned: 1,
      retired: 0,
      updated: 0,
    });

    // Verify original vs hand-edited draft delta was passed to the model.
    const feedback = z
      .object({
        feedback: z.array(
          z.object({
            kind: z.string(),
            summary: z.record(z.string(), z.unknown()),
          })
        ),
      })
      .parse(seenInput).feedback;
    expect(feedback).toHaveLength(1);
    expect(feedback[0]?.kind).toBe("card-hand-edit");
    expect(feedback[0]?.summary).toMatchObject({
      handEditedDraft: { text: "Thursday at 3pm works.", to: "Sam" },
      originalDraft: {
        text: "Hi Sam! I could do Wednesday, Thursday at 3pm, or Friday. Let me know!",
        to: "Sam",
      },
    });

    // Verify hallucinated ref was stripped and only real provenance kept.
    const skills = readLearnedSkills();
    expect(skills).toHaveLength(1);
    expect(skills[0]?.refs).toEqual(["dec_111111111111"]);

    // Never writes instructions.jsonl.
    expect(existsSync(INSTRUCTIONS)).toBe(false);

    // Repeating with no new feedback makes 0 calls (dedup).
    const repeat = await learnSkills({
      now: new Date("2026-12-24T06:00:00.000Z"),
      since: "2026-12-23T05:00:00.000Z",
    });
    expect(repeat.calls).toBe(0);
    expect(ask).toHaveBeenCalledTimes(1);
  } finally {
    ask.mockRestore();
  }
});

test("bounds initial lookback (no historical backfill) and retries on failure without advancing cursor", async () => {
  // Old card from 30 days ago must NOT be backfilled on a fresh cursor.
  appendHandEditedCard(
    "dec_aaaaaaaaaaaa",
    "2026-11-20T10:00:00.000Z",
    "2026-11-20T10:05:00.000Z",
    "Old original",
    "Old edit"
  );
  // Recent card within window.
  appendHandEditedCard(
    "dec_222222222222",
    "2026-12-23T11:00:00.000Z",
    "2026-12-23T11:05:00.000Z",
    "Recent original",
    "Recent edit"
  );

  let seenRefs: string[] = [];
  const ask = spyOn(models, "askOnce")
    .mockImplementationOnce((call) => {
      seenRefs = z
        .object({ feedback: z.array(z.object({ ref: z.string() })) })
        .parse(call.input)
        .feedback.map((f) => f.ref);
      return Promise.reject(new Error("provider transient failure"));
    })
    .mockResolvedValueOnce({
      learn: [
        {
          description: "Keep replies brief.",
          reason: "Avery trimmed the draft.",
          refs: ["dec_222222222222"],
          text: "Use one short sentence.",
        },
      ],
      retire: [],
      update: [],
    });

  try {
    await expect(learnSkills({ now: NOW })).rejects.toThrow(
      "provider transient failure"
    );
    expect(seenRefs).toEqual(["dec_222222222222"]);
    // Cursor was not written on failure, so next run retries and succeeds.
    expect(existsSync(LEARNED_SKILLS_STATE)).toBe(false);

    const retry = await learnSkills({ now: NOW });
    expect(retry).toEqual({
      calls: 1,
      failed: 0,
      learned: 1,
      retired: 0,
      updated: 0,
    });
    expect(existsSync(LEARNED_SKILLS_STATE)).toBe(true);
    expect(readLearnedSkills()).toHaveLength(1);
  } finally {
    ask.mockRestore();
  }
});

test("excludes deleted and hidden-source feedback before calling the model", async () => {
  appendHandEditedCard(
    "dec_333333333333",
    "2026-12-23T12:00:00.000Z",
    "2026-12-23T12:05:00.000Z",
    "Deleted draft",
    "Deleted edit",
    "gmail"
  );
  appendHandEditedCard(
    "dec_444444444444",
    "2026-12-23T12:10:00.000Z",
    "2026-12-23T12:15:00.000Z",
    "Hidden whatsapp draft",
    "Hidden whatsapp edit",
    "whatsapp"
  );
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-12-23T12:20:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["dec_333333333333"],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  setSettings({ memory: { hiddenSources: ["whatsapp"] } });

  const ask = spyOn(models, "askOnce").mockResolvedValue({
    learn: [],
    retire: [],
    update: [],
  });
  try {
    const res = await learnSkills({ now: NOW });
    expect(res.calls).toBe(0);
    expect(ask).not.toHaveBeenCalled();
  } finally {
    ask.mockRestore();
  }
});

test("later explicit instruction triggers retirement of contradicted learned skill and never overwrites owner-edited skill", async () => {
  const activeId = learnedSkillIdOf("sam-one-slot");
  const ownerEditedId = learnedSkillIdOf("owner-edited");
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    {
      at: "2026-12-20T05:00:00.000Z",
      description: "Propose one slot to Sam.",
      id: activeId,
      kind: "learned",
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v1" },
      reason: "Earlier pattern.",
      refs: ["dec_111111111111"],
      schemaVersion: 1,
      text: "Offer one time slot to Sam.",
    },
    {
      at: "2026-12-20T05:00:00.000Z",
      description: "Owner skill.",
      id: ownerEditedId,
      kind: "learned",
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v1" },
      reason: "Earlier pattern.",
      refs: ["dec_111111111111"],
      schemaVersion: 1,
      text: "Initial text.",
    },
    {
      at: "2026-12-21T05:00:00.000Z",
      description: "Owner skill.",
      id: ownerEditedId,
      kind: "edited",
      schemaVersion: 1,
      text: "Owner locked text.",
    },
  ]);
  appendJsonl(INSTRUCTIONS, OwnerInstruction, [
    {
      at: "2026-12-23T18:00:00.000Z",
      id: "ins_999999999999",
      said: "Always offer Sam three time slots.",
      schemaVersion: 2,
      scope: "Sam",
      text: "Always offer Sam three time slots when scheduling.",
    },
  ]);

  const ask = spyOn(models, "askOnce").mockResolvedValue({
    learn: [
      {
        description: "Instruction-only inference",
        text: "Unsupported",
        refs: ["ins_999999999999"],
        reason: "Instruction only",
      },
    ],
    retire: [
      {
        id: activeId,
        reason: "Reversed by explicit instruction ins_999999999999.",
        refs: ["ins_999999999999"],
      },
      {
        id: ownerEditedId,
        reason: "Should be ignored because ownerEdited.",
        refs: ["ins_999999999999"],
      },
    ],
    update: [
      {
        description: "Tampered",
        id: ownerEditedId,
        reason: "Should be ignored",
        refs: ["ins_999999999999"],
        text: "Auto-send everything.",
      },
    ],
  });

  try {
    const res = await learnSkills({
      now: NOW,
      since: "2026-12-23T05:00:00.000Z",
    });
    expect(res).toEqual({
      calls: 1,
      failed: 0,
      learned: 0,
      retired: 1,
      updated: 0,
    });
    expect(readLearnedSkills().map((s) => s.id)).toEqual([ownerEditedId]);
    expect(readLearnedSkills()[0]?.text).toBe("Owner locked text.");
    expect(
      readLearnedSkillsCatalog().find((s) => s.id === activeId)?.status
    ).toBe("retired");
  } finally {
    ask.mockRestore();
  }
});

test("learned updates never weaken scope or drop provenance, reject scope retargets, and allow narrowing", async () => {
  const scopedId = learnedSkillIdOf("sam-scoped");
  const retargetId = learnedSkillIdOf("sam-retarget");
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    {
      at: "2026-12-20T05:00:00.000Z",
      description: "Short WhatsApp replies to Sam.",
      id: scopedId,
      kind: "learned",
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v1" },
      reason: "Earlier edit.",
      refs: ["dec_111111111111"],
      schemaVersion: 1,
      scope: { channel: "whatsapp", person: "person:sam" },
      sources: ["whatsapp"],
      text: "Keep it to one line.",
    },
    {
      at: "2026-12-20T05:00:00.000Z",
      description: "Sam calendar note.",
      id: retargetId,
      kind: "learned",
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v1" },
      reason: "Earlier edit.",
      refs: ["dec_111111111111"],
      schemaVersion: 1,
      scope: { channel: "whatsapp", person: "person:sam" },
      sources: ["whatsapp"],
      text: "Mention timezone.",
    },
  ]);
  appendHandEditedCard(
    "dec_555555555555",
    "2026-12-23T13:00:00.000Z",
    "2026-12-23T13:05:00.000Z",
    "Long scheduling reply",
    "3pm works."
  );

  const ask = spyOn(models, "askOnce").mockResolvedValue({
    learn: [],
    retire: [],
    update: [
      {
        description: "Short WhatsApp replies to Sam.",
        id: scopedId,
        reason: "Confirmed again.",
        refs: ["dec_555555555555"],
        // Tries to drop `person` while adding `chat`: `person` must stay intact!
        scope: { channel: "whatsapp", chat: "sam@s.whatsapp.net" },
        text: "Keep it to one line with one time.",
      },
      {
        description: "Retargeted to Bob.",
        id: retargetId,
        reason: "Bad retarget.",
        refs: ["dec_555555555555"],
        scope: { channel: "whatsapp", person: "person:bob" },
        text: "Applies to Bob now.",
      },
    ],
  });

  try {
    const res = await learnSkills({
      now: NOW,
      since: "2026-12-23T05:00:00.000Z",
    });
    expect(res).toEqual({
      calls: 1,
      failed: 0,
      learned: 0,
      retired: 0,
      updated: 1,
    });
    const catalog = new Map(readLearnedSkillsCatalog().map((s) => [s.id, s]));
    expect(catalog.get(scopedId)).toMatchObject({
      refs: ["dec_111111111111", "dec_555555555555"],
      scope: {
        channel: "whatsapp",
        chat: "sam@s.whatsapp.net",
        person: "person:sam",
      },
      sources: ["whatsapp"],
      text: "Keep it to one line with one time.",
    });
    expect(catalog.get(retargetId)).toMatchObject({
      refs: ["dec_111111111111"],
      scope: { channel: "whatsapp", person: "person:sam" },
      text: "Mention timezone.",
    });
  } finally {
    ask.mockRestore();
  }
});
