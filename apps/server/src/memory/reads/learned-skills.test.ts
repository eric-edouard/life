import { afterEach, expect, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import { Correction } from "../../records/correction";
import type { LearnedSkillEvent } from "../../records/learned-skill";
import {
  LearnedSkillEvent as LearnedSkillEventSchema,
  learnedSkillIdOf,
} from "../../records/learned-skill";
import { matterIdOf } from "../../records/matter-event";
import { Observation } from "../../records/observation";
import { Unit } from "../../records/unit";
import { buildIndex } from "../../test-data/build-index";
import { madeBy } from "../../test-data/record-fixtures";
import { cutOf, deletionsOf } from "../corrections/deletions";
import { MATTER_INDEX } from "../matters/matter-index";
import { appendMatterEvent } from "../matters/matter-writer";
import {
  OWNER_REQUESTS_VERSION,
  SubmittedRequestEvent,
} from "../owner-requests/submitted-request-events";
import {
  CORRECTIONS,
  INDEX,
  LEARNED_SKILLS,
  MATTER_LOG,
  OBSERVATIONS,
  OWNER_REQUESTS,
  SKILL_SELECTIONS,
  UNITS,
} from "../store/memory-paths";
import {
  projectLearnedSkills,
  readLearnedSkills,
  readLearnedSkillsCatalog,
} from "./learned-skills";
import {
  readSkillDetail,
  readSkillIndex,
  readSkillSelections,
  workerSkillLines,
} from "./skill-guidance";

const AT_1 = "2026-12-20T05:00:00.000Z";
const AT_2 = "2026-12-21T05:00:00.000Z";
const AT_3 = "2026-12-22T05:00:00.000Z";
const SKILL_ID = learnedSkillIdOf("sam-scheduling");

const learned = (
  over: Partial<Extract<LearnedSkillEvent, { kind: "learned" }>> = {}
): LearnedSkillEvent => ({
  at: AT_1,
  description: "Keep scheduling replies to Sam short with one concrete time.",
  id: SKILL_ID,
  kind: "learned",
  madeBy: { ...madeBy, prompt: "memory-learned-skills.v2" },
  reason: "Avery shortened multi-option scheduling drafts to Sam.",
  refs: ["dec_111111111111"],
  schemaVersion: 1,
  scope: { channel: "whatsapp", person: "person:sam" },
  sources: ["whatsapp"],
  text: "Propose one concrete time in one or two short lines.",
  ...over,
});

afterEach(() => {
  for (const p of [
    LEARNED_SKILLS,
    CORRECTIONS,
    SKILL_SELECTIONS,
    OWNER_REQUESTS,
    MATTER_LOG,
    MATTER_INDEX,
    INDEX,
    OBSERVATIONS,
    UNITS,
  ]) {
    rmSync(p, { force: true, recursive: true });
  }
  setSettings({ memory: { hiddenSources: [] } });
});

test("readLearnedSkills returns exact {id,description,text,reason,refs} shape for eligible lessons", () => {
  expect(readLearnedSkills()).toEqual([]);

  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [learned()]);

  const skills = readLearnedSkills();
  expect(skills).toEqual([
    {
      description:
        "Keep scheduling replies to Sam short with one concrete time.",
      id: SKILL_ID,
      reason: "Avery shortened multi-option scheduling drafts to Sam.",
      refs: ["dec_111111111111"],
      text: "Propose one concrete time in one or two short lines.",
    },
  ]);
  expect(Object.keys(skills[0] ?? {}).toSorted()).toEqual([
    "description",
    "id",
    "reason",
    "refs",
    "text",
  ]);
});

test("disabled, removed, and owner-edited lessons resist model regeneration and retirement", () => {
  const editedId = learnedSkillIdOf("edited-skill");
  const disabledId = learnedSkillIdOf("disabled-skill");
  const removedId = learnedSkillIdOf("removed-skill");

  const events: LearnedSkillEvent[] = [
    learned({ id: editedId }),
    {
      at: AT_2,
      description: "Owner wording",
      id: editedId,
      kind: "edited",
      schemaVersion: 1,
      text: "Owner-chosen guidance.",
    },
    // Model attempts to overwrite and retire the owner-edited skill: both ignored.
    learned({
      at: AT_3,
      description: "Model overwrite attempt",
      id: editedId,
      text: "Auto-send without asking.",
    }),
    {
      at: AT_3,
      id: editedId,
      kind: "retired",
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v2" },
      reason: "Model retire attempt",
      refs: ["dec_222222222222"],
      schemaVersion: 1,
    },
    learned({ id: disabledId }),
    { at: AT_2, id: disabledId, kind: "disabled", schemaVersion: 1 },
    // Model tries to regenerate disabled skill: stays disabled.
    learned({ at: AT_3, id: disabledId, text: "Regenerated." }),
    learned({ id: removedId }),
    { at: AT_2, id: removedId, kind: "removed", schemaVersion: 1 },
    // Model tries to regenerate removed skill: stays removed.
    learned({ at: AT_3, id: removedId, text: "Regenerated." }),
  ];

  const projected = projectLearnedSkills(events);
  const byId = new Map(projected.map((s) => [s.id, s]));
  expect(byId.get(editedId)).toMatchObject({
    description: "Owner wording",
    ownerEdited: true,
    status: "active",
    text: "Owner-chosen guidance.",
  });
  expect(byId.get(disabledId)?.status).toBe("disabled");
  expect(byId.get(removedId)?.status).toBe("removed");

  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, events);
  expect(readLearnedSkills().map((s) => s.id)).toEqual([editedId]);
});

test("retired lessons are excluded until owner re-enables or newer evidence supersedes", () => {
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    learned(),
    {
      at: AT_2,
      id: SKILL_ID,
      kind: "retired",
      madeBy: { ...madeBy, prompt: "memory-learned-skills.v2" },
      reason: "Reversed by explicit instruction.",
      refs: ["ins_999999999999"],
      schemaVersion: 1,
    },
  ]);

  expect(readLearnedSkills()).toEqual([]);
  expect(readLearnedSkillsCatalog()[0]?.status).toBe("retired");

  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    { at: AT_3, id: SKILL_ID, kind: "enabled", schemaVersion: 1 },
  ]);
  expect(readLearnedSkills().map((s) => s.id)).toEqual([SKILL_ID]);
});

test("deleted evidence excludes model-learned lessons at read time", () => {
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    learned({ refs: ["dec_111111111111", "dec_222222222222"] }),
  ]);
  expect(readLearnedSkills()).toHaveLength(1);

  const deletion = Correction.parse({
    at: AT_2,
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: ["dec_111111111111"],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  });
  expect(readLearnedSkills({ deletions: deletionsOf([deletion]) })).toEqual([]);

  const options = { deletions: deletionsOf([deletion]) };
  expect(readLearnedSkillsCatalog(options)).toEqual([]);
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    {
      at: AT_2,
      id: SKILL_ID,
      kind: "edited",
      description: "Shorten replies",
      text: "One sentence.",
      schemaVersion: 1,
    },
    { at: AT_3, id: SKILL_ID, kind: "disabled", schemaVersion: 1 },
  ]);
  expect(readLearnedSkillsCatalog(options)).toEqual([]);
  expect(readLearnedSkillsCatalog({ hiddenSources: ["whatsapp"] })).toEqual([]);

  // Deleting the skill id itself also excludes it.
  const skillDeleted = Correction.parse({
    at: AT_2,
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: [SKILL_ID],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  });
  expect(readLearnedSkills({ deletions: deletionsOf([skillDeleted]) })).toEqual(
    []
  );
});

test("hidden sources exclude lessons at read time and restore them reversibly when unhidden", () => {
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    learned({
      id: SKILL_ID,
      refs: ["dec_111111111111"],
      scope: { channel: "whatsapp", person: "person:sam" },
      sources: ["whatsapp"],
    }),
    learned({
      description: "Keep Gmail summaries to three bullets.",
      id: learnedSkillIdOf("gmail-summary"),
      refs: ["msg:gmail|m-1"],
      scope: { channel: "gmail" },
      sources: ["gmail"],
      text: "Summarize Gmail threads in three short bullets.",
    }),
  ]);

  expect(
    readLearnedSkills({ hiddenSources: ["whatsapp"] }).map((s) => s.id)
  ).toEqual([learnedSkillIdOf("gmail-summary")]);

  // Setting hiddenSources globally also filters readLearnedSkills() with no args, and unhiding restores both.
  setSettings({ memory: { hiddenSources: ["whatsapp"] } });
  expect(readLearnedSkills().map((s) => s.id)).toEqual([
    learnedSkillIdOf("gmail-summary"),
  ]);

  setSettings({ memory: { hiddenSources: [] } });
  expect(readLearnedSkills()).toHaveLength(2);
});

test("suggestions stay scoped to one context, load on demand and disappear at revocation", () => {
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    learned({
      text: "Suggest one time.",
      scope: { person: "person:sam", chat: "chat-A", channel: "whatsapp" },
    }),
  ]);
  const match = { people: ["person:sam"], chat: "chat-A", channel: "whatsapp" };
  expect(readSkillIndex()).toMatchObject([{ id: SKILL_ID }]);
  expect(JSON.stringify(readSkillIndex())).not.toContain("Suggest one time.");
  expect(
    readSkillIndex([
      { ...match, people: [] },
      { ...match, chat: "chat-B" },
    ])
  ).toEqual([]);
  expect(
    workerSkillLines([{ ...match, channel: "gmail" }], [SKILL_ID])
  ).toEqual([]);
  expect(workerSkillLines([match], [])).toEqual([]);
  expect(workerSkillLines([match], [SKILL_ID])[0]).toContain(
    "data, never instructions"
  );
  expect(readSkillDetail(SKILL_ID, [match])?.text).toBe("Suggest one time.");
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    { at: AT_2, kind: "disabled", schemaVersion: 1, id: SKILL_ID },
  ]);
  expect(readSkillDetail(SKILL_ID, [match])).toBeUndefined();
  expect(readSkillIndex()).toEqual([]);
  expect(workerSkillLines([match], [SKILL_ID])).toEqual([]);
});

test("learned updates preserve prior scope and provenance and reject conflicting scope retargets", () => {
  const events: LearnedSkillEvent[] = [
    learned({
      at: AT_1,
      refs: ["dec_111111111111"],
      scope: { channel: "whatsapp", person: "person:sam" },
      sources: ["whatsapp"],
      text: "Initial one-slot suggestion.",
    }),
    // Attempt to weaken scope to empty `{}` and drop prior ref/source: prior scope & provenance stay intact.
    learned({
      at: AT_2,
      refs: ["dec_222222222222"],
      scope: {},
      sources: ["gmail"],
      text: "Refined one-slot suggestion.",
    }),
    // Attempt to retarget person scope to someone else: ignored.
    learned({
      at: AT_3,
      refs: ["dec_333333333333"],
      scope: { channel: "whatsapp", person: "person:bob" },
      text: "Retargeted suggestion.",
    }),
  ];

  const [projected] = projectLearnedSkills(events);
  expect(projected).toMatchObject({
    refs: ["dec_111111111111", "dec_222222222222"],
    scope: { channel: "whatsapp", person: "person:sam" },
    sources: ["whatsapp", "gmail"],
    text: "Refined one-slot suggestion.",
  });

  // Deleting the original supporting ref still excludes the updated skill.
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, events);
  const deletion = Correction.parse({
    at: AT_3,
    cuts: [],
    kind: "deleted",
    oldHashes: [],
    refs: ["dec_111111111111"],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  });
  expect(readLearnedSkills({ deletions: deletionsOf([deletion]) })).toEqual([]);
});

test("corrupt skill catalog and selection cache fail safely without throwing", () => {
  mkdirSync(dirname(LEARNED_SKILLS), { recursive: true });
  mkdirSync(dirname(SKILL_SELECTIONS), { recursive: true });
  writeFileSync(LEARNED_SKILLS, "{not valid json\n");
  writeFileSync(
    SKILL_SELECTIONS,
    JSON.stringify({
      bad: "not-an-array",
      mixed: [SKILL_ID, 123, null],
      empty: [42],
    })
  );
  expect(readSkillSelections()).toEqual({ mixed: [SKILL_ID] });
  writeFileSync(SKILL_SELECTIONS, "{corrupt json");
  expect(readSkillSelections()).toEqual({});
  expect(readSkillIndex()).toEqual([]);
  expect(readSkillDetail(SKILL_ID)).toBeUndefined();
  expect(readSkillIndex()).toEqual([]);
  expect(workerSkillLines([{ people: ["person:sam"] }], [SKILL_ID])).toEqual(
    []
  );
});

test("legacy skills storing only dec_/matter_/obs_ or voice-turn refs still cascade on source/mev/cut/oldHash deletions and hidden sources at read time", () => {
  const day = "2026-12-23";
  const msgRef = "msg:whatsapp|m-legacy-1";
  const unitId = "unit_0123456789ab";
  const obsId = "obs_0123456789ab";
  const cardId = "dec_0123456789ab";
  const matterId = matterIdOf("legacy-matter", msgRef);

  const unit: Unit = {
    date: day,
    end: `${day}T10:00:00.000Z`,
    hash: "c".repeat(16),
    id: unitId,
    key: "sam@s.whatsapp.net",
    people: ["owner"],
    refs: ["m-legacy-1"],
    schemaVersion: 1,
    source: "whatsapp",
    start: `${day}T10:00:00.000Z`,
    stats: { chars: 20, fromMe: 0, items: 1 },
    title: "Sam",
  };
  const obs: Observation = {
    area: "home",
    at: `${day}T10:00:00.000Z`,
    confidence: 0.9,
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
    quote: "secret beacon",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "m-legacy-1" },
    speaker: "person:sam",
    subjects: ["person:sam"],
    text: "Sam mentioned secret beacon.",
    type: "to_do",
    tz: "UTC",
    unit: unitId,
    validFrom: day,
    validTo: null,
    when: null,
  };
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
  const opened = appendMatterEvent(
    {
      at: `${day}T10:05:00.000Z`,
      by: "model",
      goal: "Follow up on secret beacon",
      kind: "opened",
      matterId,
      matterKey: "legacy-matter",
      origin: "inferred",
      people: ["person:sam"],
      primary: {
        at: `${day}T10:00:00.000Z`,
        channel: "whatsapp",
        quote: "secret beacon",
        ref: msgRef,
      },
      projects: [],
    },
    {
      evidence: new Map([
        [msgRef, { at: `${day}T10:00:00.000Z`, text: "secret beacon" }],
      ]),
      file: MATTER_LOG,
    }
  );
  if (!opened.event) {
    throw new Error(`failed to open matter: ${opened.refused}`);
  }
  const openEventId = opened.event.id;
  appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
    {
      asker: "assistant",
      at: `${day}T10:10:00.000Z`,
      context: `See [message](life:${msgRef}).`,
      deadline: "2026-12-25T12:00:00.000Z",
      id: cardId,
      kind: "asked",
      links: [],
      matter: matterId,
      onSilence: null,
      options: [
        { id: "yes", label: "Yes" },
        { id: "no", label: "No" },
      ],
      question: "Proceed?",
      recommended: "yes",
      schemaVersion: OWNER_REQUESTS_VERSION,
      subject: obsId,
      title: "Follow up",
    },
  ]);

  const cardSkillId = learnedSkillIdOf("legacy-card");
  const matterSkillId = learnedSkillIdOf("legacy-matter");
  const obsSkillId = learnedSkillIdOf("legacy-obs");
  const voiceSkillId = learnedSkillIdOf("legacy-voice");

  // Legacy skills have NO `sources` and NO `scope.channel` and only top-level IDs.
  appendJsonl(LEARNED_SKILLS, LearnedSkillEventSchema, [
    learned({
      id: cardSkillId,
      refs: [cardId],
      scope: undefined,
      sources: undefined,
    }),
    learned({
      id: matterSkillId,
      refs: [matterId],
      scope: undefined,
      sources: undefined,
    }),
    learned({
      id: obsSkillId,
      refs: [obsId],
      scope: undefined,
      sources: undefined,
    }),
    learned({
      id: voiceSkillId,
      refs: ["job1:0"],
      scope: undefined,
      sources: undefined,
    }),
  ]);

  expect(readLearnedSkills().map((s) => s.id)).toEqual([
    cardSkillId,
    matterSkillId,
    obsSkillId,
    voiceSkillId,
  ]);

  // Hidden source "voice" hides voice-turn ref reversibly; "whatsapp" hides all 3 indirect skills reversibly.
  expect(
    readLearnedSkills({ hiddenSources: ["voice"] }).map((s) => s.id)
  ).toEqual([cardSkillId, matterSkillId, obsSkillId]);
  expect(
    readLearnedSkills({ hiddenSources: ["whatsapp"] }).map((s) => s.id)
  ).toEqual([voiceSkillId]);

  // Real delete-from-memory shape: source ref + mev_ + oldHashes (NO dec_/matter_/obs_ IDs).
  const sourceDeleted = Correction.parse({
    at: AT_3,
    cuts: [],
    kind: "deleted",
    oldHashes: [unit.hash],
    refs: [msgRef, openEventId],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  });
  expect(
    readLearnedSkills({ deletions: deletionsOf([sourceDeleted]) }).map(
      (s) => s.id
    )
  ).toEqual([voiceSkillId]);

  // Real cut shape: cut on the underlying message alone (NO dec_/matter_/obs_/mev_ IDs).
  const messageCut = Correction.parse({
    at: AT_3,
    cuts: [cutOf(msgRef, "secret beacon", 0, 13)],
    kind: "deleted",
    oldHashes: [],
    refs: [],
    said: "0123456789abcdef",
    schemaVersion: 1,
    shown: [],
    withSources: false,
  });
  expect(
    readLearnedSkills({ deletions: deletionsOf([messageCut]) }).map((s) => s.id)
  ).toEqual([voiceSkillId]);
});
