import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";

import type { NamingQueueItem } from "../../voice-server/voice-server-speakers";
import { isLaterOptions } from "../owner-requests/owner-request-version";
import type { RequestForOwner } from "../owner-requests/requests-for-owner";
import { LIFE_OWNER_REQUESTS } from "../owner-requests/requests-for-owner";
import type { People } from "../people/read-people";
import { voiceConfirmationRefOf } from "../people/voice-guesses";
import { CORRECTIONS, MATTER_LOG } from "../store/memory-paths";
import type { OwnerAnswer } from "./answer-owner-request";
import { answerRequestForOwner as answerWith } from "./answer-owner-request";
import { NO_SAID } from "./owner-request-context";

const speakers = await import("../../voice-server/voice-server-speakers");
const readPeopleModule = await import("../people/read-people");
const VER = "0000000000000000";
const DANA_ID = "00000000-0000-4000-8000-000000000001";
const resolveDana = (s: string): string | null =>
  s === DANA_ID ? "person:dana" : null;
const item: NamingQueueItem = {
  clips: [],
  conversations: 1,
  evidence: [],
  id: "v1",
  isLikely: false,
  kind: "new_person",
  likely: [DANA_ID],
  name: null,
  personId: null,
  voices: [{ conversationId: "c1", jobId: "job-1", speakerLabel: "A" }],
  words: 9,
};
const peopleWith = (
  base: People,
  nameOf: People["nameOf"],
  resolve: (s: string) => string | null
): People => ({
  ...base,
  nameOf,
  names: new Map([["person:dana", "Dana"]]),
  refOf: (r: string) => r,
  resolve,
  truth: { ...base.truth, people: [] },
});
const voiceRequest = (base: People, lookup = resolveDana): RequestForOwner => ({
  ...NO_SAID,
  about: [],
  asker: "life",
  at: null,
  cardVersion: VER,
  clips: [],
  confirm: [],
  context: "",
  deadline: null,
  draft: null,
  goal: null,
  group: "voice",
  kind: "voice",
  lifeLinks: [],
  likelyPeople: [],
  links: [],
  matter: null,
  notSent: null,
  onMatters: [],
  onSilence: null,
  options: [...LIFE_OWNER_REQUESTS.voice.options],
  question: "Who is this?",
  ref: voiceConfirmationRefOf(
    peopleWith(base, () => "Dana", lookup),
    item
  ),
  ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
  since: null,
  subject: null,
  title: "Voice",
});
const answerRequest = (c: RequestForOwner, a: OwnerAnswer) =>
  answerWith(
    c,
    isLaterOptions(a.options, c.group)
      ? a
      : { cardVersion: c.cardVersion, ...a },
    "session"
  );

beforeEach(() => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});
afterEach(() => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});

test("someone else, named as a person lifelog knows by an id the card does not list, is assigned that id (life#963)", async () => {
  const KOFI_ID = "00000000-0000-4000-8000-000000000002";
  const base = await readPeopleModule.readPeople();
  const resolve = (s: string) =>
    ({ [DANA_ID]: "person:dana", Kofi: "person:kofi" })[s] ?? null;
  const voice = voiceRequest(base, resolve);
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([item]);
  const names = spyOn(speakers, "readVoiceNames").mockResolvedValue({
    [KOFI_ID]: "Kofi",
  });
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    peopleWith(base, () => "Kofi", resolve)
  );
  const send = spyOn(speakers, "answerNamingQueue").mockResolvedValue({
    personId: "p",
  });
  try {
    await answerRequest(voice, { options: ["this-is"], person: "person:kofi" });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "assign", personId: KOFI_ID },
      ],
    ]);
  } finally {
    queue.mockRestore();
    names.mockRestore();
    people.mockRestore();
    send.mockRestore();
  }
});

// His report of 22 Nov: a voice that was his own could not be named him. Naming him assigns the voice server's owner id, never
// a new person by his directory name.
test("a voice named him is assigned to lifelog's owner, and refused before lifelog has heard him", async () => {
  const base = await readPeopleModule.readPeople();
  const voice = voiceRequest(base);
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([item]);
  const owner = spyOn(speakers, "readOwnerVoiceId").mockResolvedValue(
    "owner-id"
  );
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    peopleWith(base, () => "Test Owner", resolveDana)
  );
  const send = spyOn(speakers, "answerNamingQueue").mockResolvedValue({
    personId: "owner-id",
  });
  try {
    await answerRequest(voice, { options: ["this-is"], person: "person:me" });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "assign", personId: "owner-id" },
      ],
    ]);
    owner.mockResolvedValueOnce(undefined);
    await expect(
      answerRequest(voice, { options: ["this-is"], person: "person:me" })
    ).rejects.toThrow("has not heard you");
    expect(send.mock.calls.length).toBe(1);
  } finally {
    queue.mockRestore();
    owner.mockRestore();
    people.mockRestore();
    send.mockRestore();
  }
});

test("excludeVoices omits removed clips so only kept voices are named, and excluding all safely splits", async () => {
  const base = await readPeopleModule.readPeople();
  const multiItem: NamingQueueItem = {
    ...item,
    conversations: 2,
    id: "v-mixed",
    voices: [
      { conversationId: "c1", jobId: "job-1", speakerLabel: "A" },
      { conversationId: "c2", jobId: "job-2", speakerLabel: "B" },
    ],
  };
  const voice: RequestForOwner = {
    ...voiceRequest(base),
    ref: voiceConfirmationRefOf(
      peopleWith(base, () => "Dana", resolveDana),
      multiItem
    ),
  };
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([
    multiItem,
  ]);
  const names = spyOn(speakers, "readVoiceNames").mockResolvedValue({
    [DANA_ID]: "Dana",
  });
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    peopleWith(base, () => "Dana", resolveDana)
  );
  const send = spyOn(speakers, "answerNamingQueue").mockResolvedValue({
    personId: DANA_ID,
  });
  try {
    await answerRequest(voice, {
      excludeVoices: [speakers.voiceKey("job-1", "A")],
      options: ["this-is"],
      person: "person:dana",
    });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-2", speakerLabel: "B" }],
        { kind: "assign", personId: DANA_ID },
      ],
    ]);

    send.mockClear();
    await answerRequest(voice, {
      excludeVoices: [
        speakers.voiceKey("job-1", "A"),
        speakers.voiceKey("job-2", "B"),
      ],
      options: ["this-is"],
      person: "person:dana",
    });
    expect(send.mock.calls).toEqual([
      [
        [
          { jobId: "job-1", speakerLabel: "A" },
          { jobId: "job-2", speakerLabel: "B" },
        ],
        { kind: "several", people: [], unknown: false },
      ],
    ]);

    send.mockClear();
    await expect(
      answerRequest(voice, {
        excludeVoices: ["job-1:A"],
        options: ["this-is"],
        person: "person:dana",
      })
    ).rejects.toThrow("unknown voice key");
    expect(send.mock.calls.length).toBe(0);

    send.mockClear();
    await answerRequest(voice, { options: ["different-people"] });
    expect(send.mock.calls).toEqual([
      [
        [
          { jobId: "job-1", speakerLabel: "A" },
          { jobId: "job-2", speakerLabel: "B" },
        ],
        { kind: "several", people: [], unknown: false },
      ],
    ]);
  } finally {
    queue.mockRestore();
    names.mockRestore();
    people.mockRestore();
    send.mockRestore();
  }
});

test("typing the owner's first name or an existing directory alias assigns that person instead of creating a duplicate (#266)", async () => {
  const base = await readPeopleModule.readPeople();
  const resolve = (s: string) =>
    ({ [DANA_ID]: "person:dana", Dana: "person:dana" })[s] ?? null;
  const mockPeople: People = {
    ...peopleWith(
      base,
      (r) => (r === "person:me" ? "Sam Rivera" : "Dana"),
      resolve
    ),
    truth: {
      ...base.truth,
      people: [
        {
          aliases: ["Sammy"],
          handles: { email: [], phone: [], whatsapp: [] },
          id: "me",
          name: "Sam Rivera",
          projects: [],
        },
        {
          aliases: ["Dan"],
          handles: { email: [], phone: [], whatsapp: [] },
          id: "dana",
          name: "Dana",
          projects: [],
        },
      ],
    },
  };
  const voice: RequestForOwner = {
    ...voiceRequest(base, resolve),
    ref: voiceConfirmationRefOf(mockPeople, item),
  };
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([item]);
  const owner = spyOn(speakers, "readOwnerVoiceId").mockResolvedValue(
    "owner-voice-id"
  );
  const names = spyOn(speakers, "readVoiceNames").mockResolvedValue({
    [DANA_ID]: "Dana",
  });
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    mockPeople
  );
  const send = spyOn(speakers, "answerNamingQueue").mockResolvedValue({
    personId: "owner-voice-id",
  });
  try {
    // Owner's first name -> assigns owner voice id, never creates a second owner.
    await answerRequest(voice, { name: "Sam", options: ["this-is"] });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "assign", personId: "owner-voice-id" },
      ],
    ]);

    // Owner's alias -> assigns owner voice id.
    send.mockClear();
    await answerRequest(voice, { name: "Sammy", options: ["this-is"] });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "assign", personId: "owner-voice-id" },
      ],
    ]);

    // Existing directory person's alias -> assigns their existing voice id.
    send.mockClear();
    await answerRequest(voice, { name: "Dan", options: ["this-is"] });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "assign", personId: DANA_ID },
      ],
    ]);

    // Genuinely new name -> confirms as new person.
    send.mockClear();
    await answerRequest(voice, { name: "Nora", options: ["this-is"] });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "confirm", name: "Nora" },
      ],
    ]);
  } finally {
    queue.mockRestore();
    owner.mockRestore();
    names.mockRestore();
    people.mockRestore();
    send.mockRestore();
  }
});

test("ambiguous owner first name or duplicate directory alias never silently assigns the wrong person (#266)", async () => {
  const base = await readPeopleModule.readPeople();
  const resolve = (s: string) => ({ [DANA_ID]: "person:dana" })[s] ?? null;
  const mockPeople: People = {
    ...peopleWith(
      base,
      (r) =>
        ({
          "person:dana": "Dana A",
          "person:dana2": "Dana B",
          "person:me": "Sam Rivera",
          "person:sam2": "Sam Chen",
        })[r] ?? r,
      resolve
    ),
    names: new Map([
      ["person:dana", "Dana A"],
      ["person:dana2", "Dana B"],
      ["person:sam2", "Sam Chen"],
    ]),
    truth: {
      ...base.truth,
      people: [
        {
          aliases: [],
          handles: { email: [], phone: [], whatsapp: [] },
          id: "me",
          name: "Sam Rivera",
          projects: [],
        },
        {
          aliases: [],
          handles: { email: [], phone: [], whatsapp: [] },
          id: "sam2",
          name: "Sam Chen",
          projects: [],
        },
        {
          aliases: ["Dan"],
          handles: { email: [], phone: [], whatsapp: [] },
          id: "dana",
          name: "Dana A",
          projects: [],
        },
        {
          aliases: ["Dan"],
          handles: { email: [], phone: [], whatsapp: [] },
          id: "dana2",
          name: "Dana B",
          projects: [],
        },
      ],
    },
  };
  const voice: RequestForOwner = {
    ...voiceRequest(base, resolve),
    ref: voiceConfirmationRefOf(mockPeople, item),
  };
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([item]);
  const owner = spyOn(speakers, "readOwnerVoiceId").mockResolvedValue(
    "owner-voice-id"
  );
  const names = spyOn(speakers, "readVoiceNames").mockResolvedValue({
    [DANA_ID]: "Dana A",
  });
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    mockPeople
  );
  const send = spyOn(speakers, "answerNamingQueue").mockResolvedValue({
    personId: "new-person-id",
  });
  try {
    // Another directory person shares owner's first name "Sam" -> must NOT silently assign to owner.
    await answerRequest(voice, { name: "Sam", options: ["this-is"] });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "confirm", name: "Sam" },
      ],
    ]);

    // Two directory people share alias "Dan" -> must NOT silently pick the first one.
    send.mockClear();
    await answerRequest(voice, { name: "Dan", options: ["this-is"] });
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "confirm", name: "Dan" },
      ],
    ]);
  } finally {
    queue.mockRestore();
    owner.mockRestore();
    names.mockRestore();
    people.mockRestore();
    send.mockRestore();
  }
});

test("answering a voice same_person duplicate-profile card sends same_person or different_people to the voice server (#266)", async () => {
  const DUP_ID = "00000000-0000-4000-8000-000000000009";
  const base = await readPeopleModule.readPeople();
  const sameItem: NamingQueueItem = {
    clips: [],
    conversations: 0,
    evidence: [],
    id: `same-person:${DANA_ID}:${DUP_ID}`,
    isLikely: true,
    kind: "same_person",
    likely: [DANA_ID, DUP_ID],
    name: "Dana Copy",
    personId: DANA_ID,
    voices: [],
    words: 0,
  };
  const sameCard: RequestForOwner = {
    ...NO_SAID,
    about: ["Dana", "Dana Copy"],
    asker: "life",
    at: null,
    cardVersion: VER,
    clips: [],
    confirm: [],
    context:
      "Their voices sound very similar; merging combines their voice profiles.",
    deadline: null,
    draft: null,
    goal: null,
    group: "same person",
    kind: "voice",
    lifeLinks: [],
    likelyPeople: [],
    links: [],
    matter: null,
    notSent: null,
    onMatters: [],
    onSilence: null,
    options: [...LIFE_OWNER_REQUESTS["same person"].options],
    question: "Are Dana and Dana Copy the same person?",
    ref: `voice:same-person:${DANA_ID}:${DUP_ID}`,
    ridesOn: { matterIds: [], matters: 0, observations: 0, pages: 0 },
    since: null,
    subject: "person:dana",
    title: LIFE_OWNER_REQUESTS["same person"].title,
  };
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([
    sameItem,
  ]);
  const names = spyOn(speakers, "readVoiceNames").mockResolvedValue({
    [DANA_ID]: "Dana",
    [DUP_ID]: "Dana Copy",
  });
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    peopleWith(base, () => "Dana", resolveDana)
  );
  const send = spyOn(speakers, "answerNamingQueue").mockResolvedValue({
    personId: DANA_ID,
  });
  try {
    await answerRequest(sameCard, { options: ["same-person"] });
    expect(send.mock.calls).toEqual([
      [
        [],
        {
          fromPersonId: DUP_ID,
          intoPersonId: DANA_ID,
          kind: "same_person",
        },
      ],
    ]);

    send.mockClear();
    await answerRequest(sameCard, { options: ["not-this-person"] });
    expect(send.mock.calls).toEqual([
      [
        [],
        {
          fromPersonId: DUP_ID,
          intoPersonId: DANA_ID,
          kind: "different_people",
        },
      ],
    ]);
  } finally {
    queue.mockRestore();
    names.mockRestore();
    people.mockRestore();
    send.mockRestore();
  }
});
