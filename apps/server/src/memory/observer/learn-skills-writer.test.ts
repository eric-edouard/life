import { afterEach, expect, spyOn, test } from "bun:test";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

import { z } from "zod";

import { clock } from "../../core/clock";
import { appendJsonl } from "../../core/jsonl";
import { setSettings, settings } from "../../core/settings";
import * as models from "../../models/llm";
import { Correction } from "../../records/correction";
import {
  LearnedSkillEvent as LearnedSkillEventSchema,
  learnedSkillIdOf,
} from "../../records/learned-skill";
import { matterIdOf } from "../../records/matter-event";
import { Observation } from "../../records/observation";
import type { SourceEvent } from "../../records/source";
import { Unit } from "../../records/unit";
import { openGmail } from "../../sources/archive/archive-store";
import { buildIndex } from "../../test-data/build-index";
import { madeBy } from "../../test-data/record-fixtures";
import { writePassages } from "../../test-data/write-passages";
import { readCorrections } from "../corrections/corrections";
import { deleteFromMemory } from "../delete-from-memory";
import { INSTRUCTIONS, OwnerInstruction } from "../matters/instructions";
import { MATTER_INDEX } from "../matters/matter-index";
import { appendMatterEvent } from "../matters/matter-writer";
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
  EPISODES,
  INDEX,
  LEARNED_SKILLS,
  LEARNED_SKILLS_STATE,
  MATTER_LOG,
  OBSERVATIONS,
  OWNER_REQUESTS,
  PASSAGES,
  UNITS,
} from "../store/memory-paths";
import { SOURCES } from "../units/sources";
import { dayUnitId } from "../units/unit-ids";
import { learnSkills } from "./learn-skills-writer";

const NOW = new Date("2026-12-24T05:00:00.000Z");
const NO_ADD_ON_SHOWN = { addOnShownDerivedOf: () => Promise.resolve([]) };

const cleanup = () => {
  for (const path of [
    LEARNED_SKILLS,
    LEARNED_SKILLS_STATE,
    OWNER_REQUESTS,
    INDEX,
    CORRECTIONS,
    INSTRUCTIONS,
    MATTER_LOG,
    MATTER_INDEX,
    PASSAGES,
    OBSERVATIONS,
    UNITS,
    EPISODES,
  ]) {
    rmSync(path, { force: true, recursive: true });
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
  channel: "gmail" | "whatsapp" = "whatsapp",
  extra: {
    context?: string;
    matter?: string;
    onMessage?: string;
    subject?: string;
  } = {}
) => {
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      asker: "assistant",
      at: askedAt,
      context: extra.context ?? "",
      deadline: "2026-12-25T12:00:00.000Z",
      draft: {
        channel,
        chat: "sam@s.whatsapp.net",
        ...(extra.onMessage !== undefined
          ? { onMessage: extra.onMessage }
          : {}),
        text: originalText,
        to: "Sam",
      },
      id,
      kind: "asked",
      links: [],
      ...(extra.matter !== undefined ? { matter: extra.matter } : {}),
      onSilence: null,
      options: [
        { id: "send", label: "Send", outgoing: true },
        { id: "no", label: "Drop" },
      ],
      question: "Send this reply to Sam?",
      recommended: "send",
      schemaVersion: OWNER_REQUESTS_VERSION,
      ...(extra.subject !== undefined ? { subject: extra.subject } : {}),
      title: "Reply to Sam",
    },
    {
      at: editedAt,
      bubblesByOwner: [0],
      draft: {
        channel,
        chat: "sam@s.whatsapp.net",
        ...(extra.onMessage !== undefined
          ? { onMessage: extra.onMessage }
          : {}),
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

  const ask = spyOn(models, "askOnce").mockResolvedValue({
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
    const firstCall = ask.mock.calls[0]?.[0];
    const seenInput =
      firstCall !== undefined && "input" in firstCall
        ? firstCall.input
        : undefined;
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

  const ask = spyOn(models, "askOnce")
    .mockRejectedValueOnce(new Error("provider transient failure"))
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
    const failedCall = ask.mock.calls[0]?.[0];
    const seenRefs = z
      .object({ feedback: z.array(z.object({ ref: z.string() })) })
      .parse(
        failedCall !== undefined && "input" in failedCall
          ? failedCall.input
          : undefined
      )
      .feedback.map((f) => f.ref);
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
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v2" },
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
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v2" },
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
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v2" },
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
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v2" },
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

const seedWhatsappCascadeWorld = (opts: {
  cardId: string;
  day: string;
  msgId: string;
  obsId: string;
  text: string;
}) => {
  const { cardId, day, msgId, obsId, text } = opts;
  const firstEvent: SourceEvent = {
    at: `${day}T10:00:00.000Z`,
    chat: "sam@s.whatsapp.net",
    fromMe: false,
    id: msgId,
    sender: "sam",
    source: "whatsapp",
    text,
  };
  const events: SourceEvent[] = [firstEvent];
  const unitId = dayUnitId(firstEvent);
  const unit: Unit = {
    date: day,
    end: `${day}T10:00:00.000Z`,
    hash: "a".repeat(16),
    id: unitId,
    key: "sam@s.whatsapp.net",
    people: ["owner"],
    refs: [msgId],
    schemaVersion: 1,
    source: "whatsapp",
    start: `${day}T10:00:00.000Z`,
    stats: { chars: text.length, fromMe: 0, items: 1 },
    title: "Sam",
  };
  const obs: Observation = {
    area: "home",
    at: `${day}T10:00:00.000Z`,
    confidence: 0.95,
    date: day,
    id: obsId,
    importance: 3,
    madeBy: {
      engine: "claude",
      model: "test",
      prompt: "p",
      run: "2026-12-23T10-05-00Z",
      unitHash: unit.hash,
    },
    quote: text,
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: msgId },
    speaker: "person:sam",
    subjects: ["person:sam"],
    text: "Sam asked to confirm the slot.",
    type: "to_do",
    tz: "UTC",
    unit: unitId,
    validFrom: day,
    validTo: null,
    when: null,
  };
  const msgRef = `msg:whatsapp|${msgId}`;
  const matterId = matterIdOf(`reply:${msgId}`, msgRef);

  appendJsonl(join(UNITS, `${day}.jsonl`), Unit, [unit]);
  appendJsonl(join(OBSERVATIONS, `${day}.jsonl`), Observation, [obs]);
  mkdirSync(dirname(INDEX), { recursive: true });
  buildIndex(
    [obs],
    INDEX,
    {
      corrections: [],
      live: new Set([unitId]),
      retired: new Map(),
      standing: new Map(),
    },
    [{ unit }]
  );
  writePassages(
    events,
    { from: day, to: day },
    [],
    { whatsapp: () => events },
    PASSAGES
  );
  const opened = appendMatterEvent(
    {
      at: `${day}T10:05:00.000Z`,
      by: "model",
      goal: "Reply to Sam about Thursday",
      kind: "opened",
      matterId,
      matterKey: `reply:${msgId}`,
      origin: "inferred",
      people: ["person:sam"],
      primary: {
        at: `${day}T10:00:00.000Z`,
        channel: "whatsapp",
        quote: text,
        ref: msgRef,
      },
      projects: [],
    },
    {
      evidence: new Map([[msgRef, { at: `${day}T10:00:00.000Z`, text }]]),
      file: MATTER_LOG,
    }
  );
  if (!opened.event) {
    throw new Error(`failed to open matter: ${opened.refused}`);
  }
  const noted = appendMatterEvent(
    {
      at: `${day}T10:15:00.000Z`,
      by: "owner",
      kind: "owner_note",
      matterId,
      text: "Keep replies to Sam concise.",
    },
    { file: MATTER_LOG }
  );
  if (!noted.event) {
    throw new Error(`failed to add owner note: ${noted.refused}`);
  }
  const openEventId = opened.event.id;
  const noteEventId = noted.event.id;
  appendHandEditedCard(
    cardId,
    `${day}T10:10:00.000Z`,
    `${day}T10:12:00.000Z`,
    "Hi Sam! Wednesday, Thursday or Friday?",
    "Thursday 3pm works.",
    "whatsapp",
    {
      context: `Reply to [message](life:${msgRef}).`,
      matter: matterId,
      onMessage: msgId,
      subject: obsId,
    }
  );
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: `${day}T10:20:00.000Z`,
      kind: "wrong",
      note: "Do not assume afternoon slots without checking.",
      observations: [obsId],
      schemaVersion: 1,
    },
  ]);

  return { events, matterId, msgRef, noteEventId, obsId, openEventId, unitId };
};

const withMockedWhatsappSource = async <T>(
  events: SourceEvent[],
  run: () => Promise<T>
): Promise<T> => {
  const prevSources = settings().sources;
  const waSource = SOURCES.find((s) => s.name === "whatsapp" && "read" in s);
  if (!(waSource && "read" in waSource)) {
    throw new Error("missing whatsapp descriptor");
  }
  const saved = {
    messageAt: waSource.messageAt,
    missing: waSource.missing,
    read: waSource.read,
  };
  waSource.missing = () => undefined;
  waSource.messageAt = (id) => {
    const at = events.find((e) => e.id === id)?.at;
    return at !== undefined && at !== "" ? { first: at, last: at } : undefined;
  };
  waSource.read = () => events;
  setSettings({ sources: ["whatsapp"] });
  const embed = spyOn(
    await import("../search/vectors"),
    "embedQuery"
  ).mockResolvedValue({});
  try {
    return await run();
  } finally {
    embed.mockRestore();
    waSource.messageAt = saved.messageAt;
    waSource.missing = saved.missing;
    waSource.read = saved.read;
    setSettings({ sources: prevSources });
  }
};

test("real deleteFromMemory on underlying message cascades card, matter, and correction skills at read and collection", async () => {
  const cardId = "dec_777777777777";
  const obsId = "obs_777777777777";
  const world = seedWhatsappCascadeWorld({
    cardId,
    day: "2026-12-23",
    msgId: "m-cascade-1",
    obsId,
    text: "secret beacon code for Thursday",
  });

  await withMockedWhatsappSource(world.events, async () => {
    const ask = spyOn(models, "askOnce").mockResolvedValue({
      learn: [
        {
          description: "Short replies to Sam from card edit.",
          reason: "Hand edit on Sam's draft.",
          refs: [cardId],
          text: "Use one concrete time.",
        },
        {
          description: "Concise replies from matter note.",
          reason: "Owner note on Sam's matter.",
          refs: [world.matterId],
          text: "Keep Sam updates brief.",
        },
        {
          description: "Check calendar before afternoon slots.",
          reason: "Owner correction on observation.",
          refs: [obsId],
          text: "Verify availability before offering afternoon times.",
        },
      ],
      retire: [],
      update: [],
    });

    try {
      const learned = await learnSkills({
        now: NOW,
        since: "2026-12-23T00:00:00.000Z",
      });
      expect(learned.learned).toBe(3);

      // Stored skills preserve actual underlying source/mev/obs/unit refs + sources.
      const catalog = readLearnedSkillsCatalog();
      expect(catalog).toHaveLength(3);
      for (const skill of catalog) {
        expect(skill.refs).toContain(world.msgRef);
        expect(skill.sources).toContain("whatsapp");
      }
      const cardSkill = catalog.find((s) => s.refs[0] === cardId);
      expect(cardSkill?.refs).toContain(world.matterId);
      expect(cardSkill?.refs).toContain(world.openEventId);
      expect(cardSkill?.refs).toContain(obsId);
      expect(cardSkill?.refs).toContain(world.unitId);
      const matterSkill = catalog.find((s) => s.refs[0] === world.matterId);
      expect(matterSkill?.refs).toContain(world.openEventId);
      expect(matterSkill?.refs).toContain(world.noteEventId);
      const correctionSkill = catalog.find((s) => s.refs[0] === obsId);
      expect(correctionSkill?.refs).toContain(world.unitId);

      // Run REAL deleteFromMemory on the message alone (writes source + mev_ refs, NOT dec_/matter_ IDs).
      const preview = await deleteFromMemory(
        { refs: [world.msgRef], said: "delete that message" },
        NO_ADD_ON_SHOWN
      );
      expect("confirm" in preview).toBe(true);
      const confirm = "confirm" in preview ? preview.confirm : "";
      await deleteFromMemory(
        { confirm, refs: [world.msgRef], said: "delete that message" },
        NO_ADD_ON_SHOWN
      );
      const deletedRow = readCorrections().findLast(
        (c) => c.kind === "deleted"
      );
      if (deletedRow?.kind !== "deleted") {
        throw new Error("expected deleted correction row");
      }
      expect(deletedRow.refs).toContain(world.msgRef);
      expect(deletedRow.refs).toContain(world.openEventId);
      expect(deletedRow.refs).not.toContain(cardId);
      expect(deletedRow.refs).not.toContain(world.matterId);

      // All 3 skills vanish at read time even though dec_ and matter_ IDs were never written to corrections.jsonl.
      expect(readLearnedSkills()).toEqual([]);
      expect(readLearnedSkillsCatalog()).toEqual([]);

      // Fresh collection also excludes card, matter, and correction feedback before calling the model.
      rmSync(LEARNED_SKILLS_STATE, { force: true });
      ask.mockClear();
      const afterDelete = await learnSkills({
        now: NOW,
        since: "2026-12-23T00:00:00.000Z",
      });
      expect(afterDelete.calls).toBe(0);
      expect(ask).not.toHaveBeenCalled();
    } finally {
      ask.mockRestore();
    }
  });
});

test("real deleteFromMemory cut cascades card, matter, and correction skills at read and collection", async () => {
  const cardId = "dec_888888888888";
  const obsId = "obs_888888888888";
  const world = seedWhatsappCascadeWorld({
    cardId,
    day: "2026-12-23",
    msgId: "m-cut-1",
    obsId,
    text: "meet at secret beacon pier at 3pm",
  });

  await withMockedWhatsappSource(world.events, async () => {
    const ask = spyOn(models, "askOnce").mockResolvedValue({
      learn: [
        {
          description: "Card lesson.",
          reason: "Hand edit.",
          refs: [cardId],
          text: "Shorten replies.",
        },
        {
          description: "Matter lesson.",
          reason: "Matter note.",
          refs: [world.matterId],
          text: "Keep matter concise.",
        },
        {
          description: "Correction lesson.",
          reason: "Correction note.",
          refs: [obsId],
          text: "Verify slot.",
        },
      ],
      retire: [],
      update: [],
    });

    try {
      const learned = await learnSkills({
        now: NOW,
        since: "2026-12-23T00:00:00.000Z",
      });
      expect(learned.learned).toBe(3);

      // Real cut on the underlying message (no dec_/matter_/obs_ IDs in deletion refs).
      const cuts = [{ quote: "secret beacon pier", ref: world.msgRef }];
      const preview = await deleteFromMemory(
        { cuts, said: "cut those words" },
        NO_ADD_ON_SHOWN
      );
      expect("confirm" in preview).toBe(true);
      const confirm = "confirm" in preview ? preview.confirm : "";
      await deleteFromMemory(
        { confirm, cuts, said: "cut those words" },
        NO_ADD_ON_SHOWN
      );

      expect(readLearnedSkills()).toEqual([]);
      expect(readLearnedSkillsCatalog()).toEqual([]);

      rmSync(LEARNED_SKILLS_STATE, { force: true });
      ask.mockClear();
      const afterCut = await learnSkills({
        now: NOW,
        since: "2026-12-23T00:00:00.000Z",
      });
      expect(afterCut.calls).toBe(0);
      expect(ask).not.toHaveBeenCalled();
    } finally {
      ask.mockRestore();
    }
  });
});

test("hiddenSources excludes card, matter, and correction feedback (including observation-backed corrections) and restores reversibly", async () => {
  const cardId = "dec_999999999999";
  const obsId = "obs_999999999999";
  const world = seedWhatsappCascadeWorld({
    cardId,
    day: "2026-12-23",
    msgId: "m-hidden-1",
    obsId,
    text: "ping me on whatsapp about Thursday",
  });

  const ask = spyOn(models, "askOnce").mockResolvedValue({
    learn: [
      {
        description: "Card lesson without channel scope.",
        reason: "Hand edit.",
        refs: [cardId],
        text: "One slot.",
      },
      {
        description: "Matter lesson without channel scope.",
        reason: "Matter note.",
        refs: [world.matterId],
        text: "Brief note.",
      },
      {
        description: "Correction lesson without channel scope.",
        reason: "Correction on whatsapp observation.",
        refs: [obsId],
        text: "Check calendar first.",
      },
    ],
    retire: [],
    update: [],
  });

  try {
    const learned = await learnSkills({
      now: NOW,
      since: "2026-12-23T00:00:00.000Z",
    });
    expect(learned.learned).toBe(3);

    // Hiding whatsapp hides all 3 skills at read time AND skips all 3 at collection.
    setSettings({ memory: { hiddenSources: ["whatsapp"] } });
    expect(readLearnedSkills()).toEqual([]);
    expect(readLearnedSkillsCatalog()).toEqual([]);

    rmSync(LEARNED_SKILLS_STATE, { force: true });
    ask.mockClear();
    const whileHidden = await learnSkills({
      now: NOW,
      since: "2026-12-23T00:00:00.000Z",
    });
    expect(whileHidden.calls).toBe(0);
    expect(ask).not.toHaveBeenCalled();

    // Unhiding restores all 3 skills reversibly.
    setSettings({ memory: { hiddenSources: [] } });
    expect(readLearnedSkills()).toHaveLength(3);
  } finally {
    ask.mockRestore();
  }
});

test("refuseIfDeletedSince discards in-flight model results and does not advance cursor when a deletion lands mid-call", async () => {
  appendHandEditedCard(
    "dec_666666666666",
    "2026-12-23T10:00:00.000Z",
    "2026-12-23T10:05:00.000Z",
    "Long reply to Sam",
    "Short reply."
  );

  const ask = spyOn(models, "askOnce").mockImplementation(() => {
    // Simulate a deletion recorded while the model call is in flight.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: new Date(clock().getTime() + 1).toISOString(),
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|m-in-flight"],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    return Promise.resolve(
      JSON.parse(
        JSON.stringify({
          learn: [
            {
              description: "Should never be written after mid-call deletion.",
              reason: "Stale in-flight model output.",
              refs: ["dec_666666666666"],
              text: "Do not persist this.",
            },
          ],
          retire: [],
          update: [],
        })
      )
    );
  });

  try {
    const paused = Object.assign(new Error("waiting"), {
      name: "model_paused",
    });
    ask.mockRejectedValueOnce(paused);
    await expect(
      learnSkills({ now: NOW, since: "2026-12-23T05:00:00.000Z" })
    ).rejects.toBe(paused);
    expect(existsSync(LEARNED_SKILLS_STATE)).toBe(false);
    await expect(
      learnSkills({ now: NOW, since: "2026-12-23T05:00:00.000Z" })
    ).rejects.toThrow("something was deleted during the call: read again");
    expect(readLearnedSkills()).toEqual([]);
    expect(existsSync(LEARNED_SKILLS_STATE)).toBe(false);
  } finally {
    ask.mockRestore();
  }
});

const DRAFT_ASK = {
  asker: "assistant",
  context: "",
  deadline: "2026-12-25T12:00:00.000Z",
  kind: "asked",
  links: [],
  onSilence: null,
  options: [
    { id: "send", label: "Send", outgoing: true },
    { id: "no", label: "Drop" },
  ],
  question: "Send this reply to Sam?",
  recommended: "send",
  schemaVersion: OWNER_REQUESTS_VERSION,
  title: "Reply to Sam",
} as const;

const draftAskOf = (
  id: string,
  at: string,
  text: string,
  more: { origin?: "typed"; revises?: string } = {}
) => ({
  ...DRAFT_ASK,
  ...more,
  at,
  draft: { channel: "whatsapp", chat: "sam@s.whatsapp.net", text, to: "Sam" },
  id,
});

const withdrawalOf = (
  id: string,
  at: string,
  more: { answeredInChatAt?: string; replacedBy?: string }
) => ({
  ...more,
  at,
  id,
  kind: "withdrawn",
  schemaVersion: OWNER_REQUESTS_VERSION,
  why: "test",
});

const sentLinesOf = (id: string, at: string) => [
  {
    at,
    id,
    kind: "answered",
    options: ["send"],
    schemaVersion: OWNER_REQUESTS_VERSION,
    via: "connector",
  },
  {
    at,
    eventId: `went-${id}`,
    id,
    kind: "sent",
    schemaVersion: OWNER_REQUESTS_VERSION,
  },
];

const appendCardLines = (lines: readonly unknown[]) =>
  appendJsonl(
    OWNER_REQUESTS,
    SubmittedRequestEvent,
    lines.map((l) => SubmittedRequestEvent.parse(l))
  );

/** A draft changed once and sent: `first` was turned down, `second` went. */
const appendChangedAndSent = (
  ids: { first: string; second: string },
  day: string,
  texts: { first: string; second: string }
) =>
  appendCardLines([
    draftAskOf(ids.first, `${day}T10:00:00.000Z`, texts.first),
    draftAskOf(ids.second, `${day}T10:01:00.000Z`, texts.second, {
      revises: ids.first,
    }),
    withdrawalOf(ids.first, `${day}T10:01:00.000Z`, { replacedBy: ids.second }),
    ...sentLinesOf(ids.second, `${day}T10:02:00.000Z`),
  ]);

const ownWordsOf = (id: string, at: string, text: string): SourceEvent => ({
  at,
  chat: "sam@s.whatsapp.net",
  chatName: "Sam",
  fromMe: true,
  id,
  sender: "me",
  source: "whatsapp",
  text,
});

const SeenInput = z.object({
  feedback: z.array(
    z.object({
      kind: z.string(),
      ref: z.string(),
      summary: z.record(z.string(), z.unknown()),
    })
  ),
  recentDrafts: z.array(z.object({ ref: z.string() })).optional(),
});

const NOTHING = { learn: [], retire: [], update: [] };

/** One night's run on `reply`, and what its call was shown. */
const learnOnce = async (now: Date, reply: unknown = NOTHING) => {
  const ask = spyOn(models, "askOnce").mockResolvedValue(reply);
  try {
    const result = await learnSkills({ now });
    const call = ask.mock.calls[0]?.[0];
    return {
      result,
      seen:
        call !== undefined && "input" in call
          ? SeenInput.parse(call.input)
          : undefined,
    };
  } finally {
    ask.mockRestore();
  }
};

test("a draft sent after changes shows every version turned down; one replaced but never sent shows nothing", async () => {
  appendCardLines([
    draftAskOf("dec_c10000000001", "2026-12-23T10:00:00.000Z", "First"),
    draftAskOf("dec_c10000000002", "2026-12-23T10:01:00.000Z", "Second", {
      revises: "dec_c10000000001",
    }),
    draftAskOf("dec_c10000000003", "2026-12-23T10:02:00.000Z", "Third", {
      revises: "dec_c10000000002",
    }),
    ...sentLinesOf("dec_c10000000003", "2026-12-23T10:03:00.000Z"),
    // Changed by its own asker and still waiting: no word of his.
    draftAskOf("dec_c20000000001", "2026-12-23T11:00:00.000Z", "Alpha"),
    draftAskOf("dec_c20000000002", "2026-12-23T11:01:00.000Z", "Beta", {
      revises: "dec_c20000000001",
    }),
    withdrawalOf("dec_c20000000001", "2026-12-23T11:01:00.000Z", {
      replacedBy: "dec_c20000000002",
    }),
    // Sent as first drafted, one of them naming a card that is gone, and one he typed himself.
    draftAskOf("dec_c30000000001", "2026-12-23T12:00:00.000Z", "As is"),
    ...sentLinesOf("dec_c30000000001", "2026-12-23T12:01:00.000Z"),
    draftAskOf("dec_c40000000001", "2026-12-23T12:05:00.000Z", "Alone", {
      revises: "dec_c4ffffffffff",
    }),
    ...sentLinesOf("dec_c40000000001", "2026-12-23T12:06:00.000Z"),
    draftAskOf("dec_c50000000001", "2026-12-23T12:10:00.000Z", "Typed", {
      origin: "typed",
      revises: "dec_c10000000001",
    }),
    ...sentLinesOf("dec_c50000000001", "2026-12-23T12:11:00.000Z"),
  ]);
  const { seen } = await learnOnce(NOW);
  expect(seen?.feedback).toEqual([
    {
      kind: "card-draft-sent-after-change",
      ref: "dec_c10000000003",
      summary: {
        earlierDrafts: [
          { text: "First", to: "Sam" },
          { text: "Second", to: "Sam" },
        ],
        question: DRAFT_ASK.question,
        sentDraft: { text: "Third", to: "Sam" },
        title: DRAFT_ASK.title,
      },
    },
  ]);
});

test("his own message over a draft is shown alone, and never one he deleted, a hidden chat's or an unclear one", async () => {
  const wrote = "2026-12-23T10:30:00.000Z";
  const card = "dec_d10000000001";
  appendCardLines([
    draftAskOf(card, "2026-12-23T10:00:00.000Z", "Dear Sam, it is fine."),
    withdrawalOf(card, "2026-12-23T10:30:20.000Z", { answeredInChatAt: wrote }),
  ]);
  const mine = ownWordsOf("own-1", wrote, "all good!");
  appendCardLines([
    {
      ...draftAskOf("dec_d20000000001", "2026-12-23T10:05:00.000Z", ""),
      draft: {
        channel: "whatsapp",
        chat: "sam@s.whatsapp.net",
        onMessage: "m-1",
        reaction: "👍",
        to: "Sam",
      },
    },
    withdrawalOf("dec_d20000000001", "2026-12-23T10:30:20.000Z", {
      answeredInChatAt: wrote,
    }),
  ]);
  const others: SourceEvent[] = [
    ownWordsOf("own-2", "2026-12-23T10:31:00.000Z", "and another thing"),
    { ...ownWordsOf("own-3", wrote, "elsewhere"), chat: "pat@s.whatsapp.net" },
    { ...ownWordsOf("theirs", wrote, "ok?"), fromMe: false, sender: "Sam" },
  ];
  const skill = {
    learn: [
      {
        description: "Keep it short with Sam.",
        reason: "Avery wrote one short line instead.",
        refs: [card],
        text: "One short line.",
      },
    ],
    retire: [],
    update: [],
  };
  // The source gives his one message twice, as when it is filed under two of the chat's keys.
  await withMockedWhatsappSource([mine, mine, ...others], async () => {
    const { seen } = await learnOnce(NOW, skill);
    expect(seen?.feedback).toMatchObject([
      {
        kind: "card-own-words",
        summary: {
          originalDraft: { text: "Dear Sam, it is fine." },
          ownWords: "all good!",
          wroteAt: wrote,
        },
      },
    ]);
    expect(readLearnedSkills()[0]?.refs).toContain("msg:whatsapp|own-1");

    setSettings({ memory: { hiddenSources: ["whatsapp"] } });
    rmSync(LEARNED_SKILLS_STATE, { force: true });
    expect((await learnOnce(NOW)).result.calls).toBe(0);
    setSettings({ memory: { hiddenSources: [] } });

    // What he deletes goes from the next reading, and what was learned from it with it.
    appendJsonl(CORRECTIONS, Correction, [
      {
        at: "2026-12-23T13:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        refs: ["msg:whatsapp|own-1"],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      },
    ]);
    expect(readLearnedSkills()).toEqual([]);
    expect((await learnOnce(NOW)).result.calls).toBe(0);
  });
  rmSync(CORRECTIONS, { force: true });
  await withMockedWhatsappSource(
    [mine, ownWordsOf("own-4", wrote, "same instant")],
    async () => {
      expect((await learnOnce(NOW)).result.calls).toBe(0);
    }
  );
});

test("earlier drafts come back beside a new one, and alone never write a skill", async () => {
  appendChangedAndSent(
    { first: "dec_e10000000001", second: "dec_e10000000002" },
    "2026-12-20",
    { first: "Dear Sam, thank you.", second: "Thanks Sam!" }
  );
  const first = await learnOnce(new Date("2026-12-21T05:00:00.000Z"));
  expect(first.seen?.feedback.map((f) => f.ref)).toEqual(["dec_e10000000002"]);
  expect(first.seen?.recentDrafts).toBeUndefined();

  // Nothing new: no call, however recent the earlier ones are.
  const quiet = await learnOnce(new Date("2026-12-22T05:00:00.000Z"));
  expect(quiet.result.calls).toBe(0);

  appendChangedAndSent(
    { first: "dec_e20000000001", second: "dec_e20000000002" },
    "2026-12-23",
    { first: "Dear Sam, see you.", second: "See you Sam!" }
  );
  const lessonOf = (description: string, refs: string[]) => ({
    description,
    reason: "Avery had it made shorter.",
    refs,
    text: "One short line.",
  });
  const second = await learnOnce(NOW, {
    learn: [
      lessonOf("From earlier drafts alone.", ["dec_e10000000002"]),
      lessonOf("Keep it short with Sam.", [
        "dec_e10000000002",
        "dec_e20000000002",
      ]),
    ],
    retire: [],
    update: [],
  });
  expect(second.seen?.feedback.map((f) => f.ref)).toEqual(["dec_e20000000002"]);
  expect(second.seen?.recentDrafts?.map((f) => f.ref)).toEqual([
    "dec_e10000000002",
  ]);
  const skills = readLearnedSkills();
  expect(skills.map((s) => s.description)).toEqual(["Keep it short with Sam."]);
  expect(skills[0]?.refs.toSorted()).toEqual([
    "dec_e10000000001",
    "dec_e10000000002",
    "dec_e20000000001",
    "dec_e20000000002",
    "msg:whatsapp|went-dec_e10000000002",
    "msg:whatsapp|went-dec_e20000000002",
  ]);

  // Other news brings no earlier draft back.
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-12-24T09:00:00.000Z",
      kind: "wrong",
      note: "That was Pat.",
      observations: ["obs_111111111111"],
      schemaVersion: 1,
    },
  ]);
  const other = await learnOnce(new Date("2026-12-25T05:00:00.000Z"));
  expect(other.result.calls).toBe(1);
  expect(other.seen?.recentDrafts).toBeUndefined();

  // Deleting what went takes the lesson, and its draft from any later reading.
  appendJsonl(CORRECTIONS, Correction, [
    {
      at: "2026-12-25T06:00:00.000Z",
      cuts: [],
      kind: "deleted",
      oldHashes: [],
      refs: ["msg:whatsapp|went-dec_e20000000002"],
      said: "0123456789abcdef",
      schemaVersion: 1,
      shown: [],
      withSources: false,
    },
  ]);
  expect(readLearnedSkills()).toEqual([]);
  rmSync(LEARNED_SKILLS_STATE, { force: true });
  const after = await learnOnce(new Date("2026-12-25T07:00:00.000Z"));
  expect(after.seen?.feedback.map((f) => f.ref)).not.toContain(
    "dec_e20000000002"
  );
});

test("a lesson resting on more than twenty refs is kept whole", async () => {
  const revised = Array.from({ length: 25 }, (_, i) =>
    draftAskOf(
      `dec_f${String(i).padStart(11, "0")}`,
      `2026-12-23T10:${String(i).padStart(2, "0")}:00.000Z`,
      `Version ${i}`,
      i > 0 ? { revises: `dec_f${String(i - 1).padStart(11, "0")}` } : {}
    )
  );
  const last = "dec_f00000000024";
  appendCardLines([
    ...revised,
    ...sentLinesOf(last, "2026-12-23T11:00:00.000Z"),
  ]);
  const { result } = await learnOnce(NOW, {
    learn: [
      {
        description: "Many versions.",
        reason: "Many.",
        refs: [last],
        text: "Ask first.",
      },
    ],
    retire: [],
    update: [],
  });
  expect(result.learned).toBe(1);
  expect(readLearnedSkills()[0]?.refs).toHaveLength(26);
});

test.each(["gmail", "mail"] as const)(
  "a sent %s draft teaches only once its message can be told, and deleting that message takes the lesson",
  async (channel) => {
    const first = "dec_d10000000001";
    const second = "dec_d10000000002";
    const draft = {
      channel,
      from: "me@example.com",
      subject: "Lunch",
      to: "sam@example.com",
    };
    const mailAskOf = (id: string, at: string, text: string) => {
      const ask = draftAskOf(id, at, text);
      return { ...ask, draft: { ...draft, text } };
    };
    const [answered, sent] = sentLinesOf(second, "2026-12-23T10:02:00.000Z");
    appendCardLines([
      mailAskOf(first, "2026-12-23T10:00:00.000Z", "Dear Sam, lunch?"),
      {
        ...mailAskOf(second, "2026-12-23T10:01:00.000Z", "Lunch?"),
        revises: first,
      },
      answered,
      { ...sent, eventId: `gmail:api-${channel}` },
    ]);
    // Its copy is not in yet: deleting the message could not reach a lesson.
    expect((await learnOnce(NOW)).seen).toBeUndefined();

    const db = openGmail();
    // Two of his accounts hold it: memory reads the first row, not the one the receipt names.
    for (const [eventId, chat, account] of [
      [`other-${channel}`, "thread-1", "sam@example.com"],
      [`api-${channel}`, "thread-2", "me@example.com"],
    ] as const) {
      db.run(
        `insert into messages (id, eventId, chat, account, fromMe, at, type, text, deleted, seenAt)
         values (?1, ?2, ?3, ?4, 1, ?5, 'mail', 'Lunch?', 0, ?5)`,
        [
          `${channel}@example.com`,
          eventId,
          chat,
          account,
          "2026-12-23T10:02:01.000Z",
        ]
      );
    }
    db.close();
    rmSync(LEARNED_SKILLS_STATE, { force: true });
    const { result } = await learnOnce(NOW, {
      ...NOTHING,
      learn: [
        {
          description: "Short mails to Sam.",
          reason: "The owner cut the greeting.",
          refs: [second],
          text: "Skip the greeting.",
        },
      ],
    });
    expect(result.learned).toBe(1);
    const message = `msg:gmail|gmail:thread-1/${channel}@example.com`;
    expect(readLearnedSkillsCatalog()[0]?.refs).toContain(message);

    appendJsonl(CORRECTIONS, Correction, [
      Correction.parse({
        at: "2026-12-24T06:00:00.000Z",
        cuts: [],
        kind: "deleted",
        oldHashes: [],
        // Apple Mail's copy may be what he deleted, before Gmail's came in.
        refs: [
          channel === "gmail" ? message : "msg:mail|mail:mail@example.com",
        ],
        said: "0123456789abcdef",
        schemaVersion: 1,
        shown: [],
        withSources: false,
      }),
    ]);
    expect(readLearnedSkillsCatalog()).toEqual([]);
    rmSync(LEARNED_SKILLS_STATE, { force: true });
    expect((await learnOnce(NOW)).seen).toBeUndefined();
  }
);
