import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { rmSync } from "node:fs";
import { clock, DAY } from "../../core/clock";
import type { RequestForOwnerGroup } from "../../core/request-for-owner-group";
import type { NamingQueueItem } from "../../sources/voice-server/voice-server-speakers";
import { readCorrections } from "../corrections/corrections";
import { readMatterLog } from "../matters/matter-events";
import { readDismissedMatterIds } from "../matters/matter-index-reads";
import { appendMatterEvent } from "../matters/matter-writer";
import { samePersonRefOf } from "../people/same-person";
import { voiceConfirmationRefOf } from "../people/voice-guesses";
import { CORRECTIONS, MATTER_LOG } from "../store/memory-paths";
import type { OwnerAnswer } from "./answer-owner-request";
import {
  answerRequestForOwner as answerWith,
  LATER,
} from "./answer-owner-request";
import { laterUntilOf } from "./defer-owner-request";
import type { InboxRequestForOwner } from "./owner-request-model";
import { isLaterOptions } from "./owner-request-version";
import type { RequestForOwner } from "./requests-for-owner";
import { submitOwnerRequest } from "./submit-owner-request";
import { OWNER_REQUESTS } from "./submitted-request-events";
import { readAll } from "./submitted-request-state";
import { agentQuestionVersionOf } from "./submitted-request-summary";
import { agentQuestionsNow } from "./submitted-requests";

const speakers = await import(
  "../../sources/voice-server/voice-server-speakers"
);
const readPeopleModule = await import("../people/read-people");
const VER = "0000000000000000";
/** An agent's card's version is its stored card's (the answer's own turn checks it again); any other kind's is `VER`. */
const versionOf = (ref: string, group: RequestForOwnerGroup) => {
  const stored = group === "agent question" ? readAll().get(ref) : undefined;
  return stored ? agentQuestionVersionOf(stored) : VER;
};
const requestOf = (
  ref: string,
  group: RequestForOwnerGroup,
  about: string[] = []
) =>
  ({
    about,
    cardVersion: versionOf(ref, group),
    group,
    kind: group,
    ref,
  }) as unknown as InboxRequestForOwner;
const guess = requestOf("person:inf_kit", "guessed person", [
  "Kit",
  "+33600000001",
]);
const name = requestOf("name:kit", "name", ["Kit", "kit"]);
const card = requestOf("person:con_kit", "contacts card");
const ending = requestOf("obs_000000000001", "ending");
let started: string[] = [];
const withVer = (c: RequestForOwner, a: OwnerAnswer) =>
  isLaterOptions(a.options, c.group) ? a : { cardVersion: c.cardVersion, ...a };
const answerRequest = (c: RequestForOwner, a: OwnerAnswer) =>
  answerWith(c, withVer(c, a), "session", {
    startAgent: (_c, goal) => {
      started.push(goal);
      return Promise.resolve({ ask: "entry_000000000001" });
    },
  });

beforeEach(() => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
  started = [];
});
afterEach(() => {
  rmSync(CORRECTIONS, { force: true });
  rmSync(MATTER_LOG, { force: true });
});
const said = () =>
  readCorrections().map(({ at: _a, schemaVersion: _v, ...c }) => c);

test("a guessed person: that's right confirms it by one name, someone else folds it into them, I don't care leaves it unasked; no No", async () => {
  await answerRequest(guess, { note: "my plumber", options: ["this-is"] });
  await expect(
    answerRequest(guess, { options: ["not-this-person"] })
  ).rejects.toThrow("pick one of not-relevant, same-person, this-is");
  await expect(
    answerRequest(guess, { options: ["same-person"] })
  ).rejects.toThrow("`person`");
  await answerRequest(guess, {
    options: ["same-person"],
    person: "person:kit",
  });
  await answerRequest(guess, { options: ["not-relevant"] });
  expect(said()).toEqual([
    {
      kind: "this-is",
      nameOrHandle: "Kit",
      note: "my plumber",
      person: guess.ref,
    },
    { from: guess.ref, kind: "same-person", to: "person:kit" },
    { kind: "owner-request-dismissed", ref: guess.ref },
  ]);
});

test("a name reads as the person he names, each way it was written; a card becomes theirs", async () => {
  await answerRequest(name, { options: ["this-is"], person: "person:kit" });
  await answerRequest(card, {
    options: ["same-person"],
    person: "person:kit",
  });
  expect(said()).toEqual([
    { kind: "this-is", nameOrHandle: "Kit", person: "person:kit" },
    { kind: "this-is", nameOrHandle: "kit", person: "person:kit" },
    { from: card.ref, kind: "same-person", to: "person:kit" },
  ]);
});

test("his app may name the person as he typed it: only one person his truth/ or Contacts name, never a guess or a shared name", async () => {
  const readings: Record<string, object> = {
    // Only Life's guess goes by "Kit": refused.
    Kit: { by: "guess", isShared: false, ref: "person:inf_kit" },
    // A unique name in truth/: recorded, and his result shows who.
    "Kit Moreau": { by: "truth", isShared: false, ref: "person:kit" },
    // Two people in truth/ or his Contacts share "Sam": refused.
    Sam: { by: "contacts", isShared: true, ref: "person:con_sam" },
  };
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    nameOf: (r: string) => (r === "person:kit" ? "Kit Moreau" : r),
    readingNow: (n: string) => readings[n] ?? null,
  } as never);
  try {
    const answered = await answerRequest(card, {
      options: ["same-person"],
      person: "Kit Moreau",
    });
    expect(answered.recordedAs).toBe("Kit Moreau");
    await Promise.all(
      ["Kit", "Sam", "Nobody Known"].map((typed) =>
        expect(
          answerRequest(name, { options: ["this-is"], person: typed })
        ).rejects.toThrow(
          `Life doesn't know who "${typed}" is for sure; pick from the card or use their full name`
        )
      )
    );
    expect(said()).toEqual([
      { from: card.ref, kind: "same-person", to: "person:kit" },
    ]);
  } finally {
    people.mockRestore();
  }
});

test("a new person he names on a name check is the one person his truth/ or Contacts holds by that name, else added to his directory, once (life#721)", async () => {
  const readings: Record<string, object> = {
    // An organization of his: never his new person, nor a second party by that name.
    "Atelier Morel": { by: "truth", isShared: false, ref: "person:atelier" },
    // A unique name in truth/: that person, nobody added.
    "Kit Moreau": { by: "truth", isShared: false, ref: "person:kit" },
    // Only Life's guess goes by "Nora Vidal": his "New person" is his word, so she is added.
    "Nora Vidal": { by: "guess", isShared: false, ref: "person:inf_nora" },
    // Two people go by "Sam": his "New person" is a third.
    Sam: { by: "contacts", isShared: true, ref: "person:con_sam" },
  };
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    isOrganization: (r: string) => r === "person:atelier",
    nameOf: (r: string) => r,
    readingNow: (n: string) => readings[n] ?? null,
  } as never);
  const added: string[] = [];
  const relations: (string | undefined)[] = [];
  const addDirectoryEntry = (
    _kind: string,
    n: string,
    fields?: { relation?: string }
  ) => {
    added.push(n);
    relations.push(fields?.relation);
    const ref = `person:${n.toLowerCase().replace(" ", "-")}`;
    // Written: from now on truth/ holds the name.
    readings[n] = { by: "truth", isShared: false, ref };
    return Promise.resolve(ref);
  };
  const answer = (n: string, note?: string) =>
    answerWith(
      name,
      { cardVersion: VER, name: n, note, options: ["this-is"] },
      "connector",
      { addDirectoryEntry }
    );
  try {
    // Without `addDirectoryEntry` (a session, the command line), nobody is added.
    await expect(
      answerRequest(name, { name: "Nora Vidal", options: ["this-is"] })
    ).rejects.toThrow('Life knows no one called "Nora Vidal"');
    expect((await answer("Kit Moreau")).recordedAs).toBe("Kit Moreau");
    // His "Who they are" goes with the new person, as what they are to him.
    expect((await answer("Nora Vidal", "Nora's architect")).recordedAs).toBe(
      "Nora Vidal"
    );
    await answer("Sam");
    await expect(answer("Atelier Morel")).rejects.toThrow(
      '"Atelier Morel" is already an organization he knows'
    );
    // His same tap again (a retry): the name now reads from truth/, nobody is added twice.
    await answer("Nora Vidal");
    expect(added).toEqual(["Nora Vidal", "Sam"]);
    expect(relations).toEqual(["Nora's architect", undefined]);
    expect(said().map((c) => ("person" in c ? c.person : c.kind))).toEqual(
      [
        "person:kit",
        "person:nora-vidal",
        "person:sam",
        "person:nora-vidal",
      ].flatMap((p) => [p, p])
    );
  } finally {
    people.mockRestore();
  }
});

test("Organization on a name check adds it to his directory by his name for it (the card's by default) with his words as what it is, and every way it was written reads as it", async () => {
  const readings: Record<string, object> = {
    // A person he knows: never made an organization, nor a second party by that name.
    "Kit Moreau": { by: "truth", isShared: false, ref: "person:kit-moreau" },
    // Already his directory's: that organization, nothing added.
    "Test Bakery": { by: "truth", isShared: false, ref: "person:test-bakery" },
  };
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    isOrganization: (r: string) => r !== "person:kit-moreau",
    readingNow: (n: string) => readings[n] ?? null,
  } as never);
  const added: unknown[] = [];
  const answer = (a: Omit<OwnerAnswer, "options">) =>
    answerWith(
      name,
      { cardVersion: VER, ...a, options: ["organization"] },
      "connector",
      {
        addDirectoryEntry: (kind, n, fields) => {
          added.push([kind, n, fields]);
          return Promise.resolve(`person:${n.toLowerCase()}`);
        },
      }
    );
  try {
    await answer({ note: "his bike shop" });
    await answer({ name: "Test Bakery" });
    await expect(answer({ name: "Kit Moreau" })).rejects.toThrow(
      '"Kit Moreau" is already a person he knows'
    );
    expect(added).toEqual([
      ["organization", "Kit", { relation: "his bike shop" }],
    ]);
    expect(said()).toEqual([
      {
        kind: "this-is",
        nameOrHandle: "Kit",
        note: "his bike shop",
        person: "person:kit",
      },
      {
        kind: "this-is",
        nameOrHandle: "kit",
        note: "his bike shop",
        person: "person:kit",
      },
      { kind: "this-is", nameOrHandle: "Kit", person: "person:test-bakery" },
      { kind: "this-is", nameOrHandle: "kit", person: "person:test-bakery" },
    ]);
    // Without `addDirectoryEntry` (a session, the command line), nothing is added.
    await expect(
      answerRequest(name, { options: ["organization"] })
    ).rejects.toThrow('Life knows no one called "Kit"');
  } finally {
    people.mockRestore();
  }
});

// Regression case dont-care-one-question: his tapped "I don't care" dismisses that one question by its ref, as his
// words through Ask Life do; never every name it goes by, which silenced every other guess of the same name.
test("dont-care-one-question: I don't care on a name or a guess dismisses that question alone (life#724)", async () => {
  await answerRequest(name, { options: ["not-relevant"] });
  await answerRequest(guess, { options: ["not-relevant"] });
  expect(said()).toEqual([
    { kind: "owner-request-dismissed", ref: name.ref },
    { kind: "owner-request-dismissed", ref: guess.ref },
  ]);
});

test("same person: Same person folds the guess into the other; Different people says each of its handles is not them", async () => {
  const pair = requestOf(
    samePersonRefOf("person:inf_kit", "person:kit-lee"),
    "same person",
    ["@line__u1:beeper.local", "+33600000001"]
  );
  await answerRequest(pair, { options: ["same-person"] });
  await answerRequest(pair, { options: ["not-this-person"] });
  expect(said()).toEqual([
    { from: "person:inf_kit", kind: "same-person", to: "person:kit-lee" },
    {
      kind: "not-this-person",
      nameOrHandle: "@line__u1:beeper.local",
      person: "person:kit-lee",
    },
    {
      kind: "not-this-person",
      nameOrHandle: "+33600000001",
      person: "person:kit-lee",
    },
  ]);
});

test("an ending on anything but a matter is refused, writing nothing", async () => {
  await expect(
    answerRequest(ending, { note: "paid", options: ["outdated"] })
  ).rejects.toThrow("Not done: no open ending question");
});

test("one option offered by the request; an unknown option or a second option is refused, writing nothing", async () => {
  await Promise.all(
    (
      [
        [ending, ["this-is"]],
        [ending, ["constructor"]],
        [ending, []],
        [guess, ["this-is", "not-this-person"]],
      ] as const
    ).map(([c, options]) =>
      expect(answerRequest(c, { options: [...options] })).rejects.toThrow(
        "Not done"
      )
    )
  );
  expect(said()).toEqual([]);
});

test("a request goes to answerSubmittedRequest", async () => {
  rmSync(OWNER_REQUESTS, { force: true });
  const { id } = await submitOwnerRequest("planner", {
    context: "A made-up reason to ask.",
    deadline: new Date(Date.now() + DAY).toISOString(),
    options: [
      { id: "yes", label: "Book Kit" },
      { id: "wait", label: "Wait" },
    ],
    question: "Book Kit?",
    title: "Cheapest.",
  });
  await answerRequest(requestOf(id, "agent question"), { options: ["yes"] });
  expect(agentQuestionsNow().find((d) => d.id === id)?.answer?.options).toEqual(
    ["yes"]
  );
  rmSync(OWNER_REQUESTS, { force: true });
});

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

const whoOf = (resolve: (s: string) => string | null) => ({
  names: new Map([["person:dana", "Dana"]]),
  refOf: (r: string) => r,
  resolve,
  truth: { people: [] },
});

const voiceRequest = (lookup = resolveDana) =>
  requestOf(voiceConfirmationRefOf(whoOf(lookup), item), "voice");

// Voice answers released together (the phone's held answers): each reads the voice server's queue after the one before it
// landed, so all land, and one that fails does not stop the next.
test("voice answers given at once are read and answered one at a time, and all land", async () => {
  const resolve = () => null;
  const items = ["v1", "v2", "v3"].map((id, i) => ({
    ...item,
    id,
    voices: [{ conversationId: "c1", jobId: `job-${i}`, speakerLabel: "A" }],
  }));
  let open = [...items];
  const seen: string[] = [];
  const queue = spyOn(speakers, "readNamingQueueNow").mockImplementation(
    async () => {
      const now = open;
      await Bun.sleep(1);
      seen.push(`read ${now.map((i) => i.id).join()}`);
      return now;
    }
  );
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    ...whoOf(resolve),
  } as never);
  const send = spyOn(speakers, "answerNamingQueue").mockImplementation(
    async ([v]) => {
      // The first answer is slow and fails: the next still waits for it, then lands.
      if (v?.jobId === "job-0") {
        await Bun.sleep(20);
        seen.push("fail v1");
        throw new Error("lifelog is down");
      }
      open = open.filter((i) => i.voices[0]?.jobId !== v?.jobId);
      seen.push(`answer ${v?.jobId}`);
      return { ok: true };
    }
  );
  try {
    const answers = await Promise.allSettled(
      items.map((i) =>
        answerRequest(
          requestOf(voiceConfirmationRefOf(whoOf(resolve), i), "voice"),
          {
            options: ["not-relevant"],
          }
        )
      )
    );
    expect(answers.map((a) => a.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
    ]);
    expect(seen).toEqual([
      "read v1,v2,v3",
      "fail v1",
      "read v1,v2,v3",
      "answer job-1",
      "read v1,v3",
      "answer job-2",
    ]);
  } finally {
    queue.mockRestore();
    people.mockRestore();
    send.mockRestore();
  }
});

// life#765: a typed name is resolved with the people the voice answer already read: one read, not two.
test("a voice answer naming someone by a typed name reads his people once", async () => {
  const voice = voiceRequest();
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([item]);
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    nameOf: () => "Dana",
    readingNow: (typed: string) =>
      typed === "Dana"
        ? { by: "his word", isShared: false, ref: "person:dana" }
        : undefined,
    ...whoOf(resolveDana),
  } as never);
  const send = spyOn(speakers, "answerNamingQueue").mockResolvedValue({
    personId: "p",
  });
  try {
    await answerRequest(voice, { options: ["this-is"], person: "Dana" });
    expect(people).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toEqual([
      [
        [{ jobId: "job-1", speakerLabel: "A" }],
        { kind: "assign", personId: DANA_ID },
      ],
    ]);
  } finally {
    queue.mockRestore();
    people.mockRestore();
    send.mockRestore();
  }
});

test("a voice's answer goes to lifelog for every turn of it: a known person is assigned, an unknown one confirmed by name, nothing is written", async () => {
  const voice = voiceRequest();
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([item]);
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    nameOf: (r: string) => (r === "person:dana" ? "Dana" : "Kofi"),
    ...whoOf(resolveDana),
  } as never);
  const send = spyOn(speakers, "answerNamingQueue").mockResolvedValue({
    personId: "p",
  });
  // The voice naming guessed Dana for the voices the voice server calls Dana: the card asks "Is this Dana?".
  const guesses = spyOn(
    await import("../people/voice-guesses"),
    "withVoiceGuesses"
  ).mockImplementation(async (items) =>
    items.map((i) => ({
      ...i,
      consensus:
        i.personId === DANA_ID
          ? ({
              confidence: "likely",
              kind: "person",
              person: "person:dana",
            } as const)
          : ({ kind: "none" } as const),
      guessed: i.personId === DANA_ID ? ["person:dana"] : [],
      names: {},
      whys: {},
    }))
  );
  const voices = [{ jobId: "job-1", speakerLabel: "A" }];
  try {
    await answerRequest(voice, {
      options: ["this-is"],
      person: "person:dana",
    });
    await answerRequest(voice, {
      options: ["this-is"],
      person: "person:kofi",
    });
    // A new name goes as typed, a slash in it too (his report of 22 Nov).
    await answerRequest(voice, { name: "Zed/Zeda", options: ["this-is"] });
    // "Yes" to the guess in use: the check's subject, with nothing else given.
    const known = {
      ...item,
      guessed: ["person:dana"],
      kind: "known_person" as const,
      personId: DANA_ID,
    };
    queue.mockResolvedValueOnce([known]);
    const dana = {
      ...voice,
      ref: voiceConfirmationRefOf(whoOf(resolveDana), known),
      subject: "person:dana",
    };
    // "Yes" names the person on the card only: a typed name goes with "Someone else…".
    await expect(
      answerRequest(dana, { name: "Kofi", options: ["is-them"] })
    ).rejects.toThrow('"Yes" names the person');
    queue.mockResolvedValueOnce([known]);
    await answerRequest(dana, { options: ["is-them"] });
    await answerRequest(voice, { options: ["not-anyone-i-know"] });
    await answerRequest(voice, { options: ["media"] });
    await answerRequest(voice, { options: ["not-relevant"] });
    expect(send.mock.calls).toEqual([
      [voices, { kind: "assign", personId: DANA_ID }],
      [voices, { kind: "confirm", name: "Kofi" }],
      [voices, { kind: "confirm", name: "Zed/Zeda" }],
      [voices, { kind: "assign", personId: DANA_ID }],
      [voices, { kind: "stranger" }],
      [voices, { kind: "media" }],
      [voices, { kind: "not_relevant" }],
    ]);
    await expect(
      answerRequest(voice, { options: ["this-is"] })
    ).rejects.toThrow("give person or name");
    await expect(
      answerRequest(voice, { options: ["is-them"] })
    ).rejects.toThrow("give person or name");
    // The card he saw changed in the voice server (now several people, another suggestion, or one more recording): nothing is sent.
    const sent = send.mock.calls.length;
    for (const now of [
      { ...known, kind: "several" as const },
      { ...known, personId: null },
      {
        ...known,
        voices: [
          ...known.voices,
          { conversationId: "c2", jobId: "job-2", speakerLabel: "B" },
        ],
      },
    ]) {
      queue.mockResolvedValueOnce([now]);
      await expect(
        answerRequest(dana, { options: ["is-them"] })
      ).rejects.toThrow("no longer open");
    }
    expect(send.mock.calls.length).toBe(sent);
    queue.mockResolvedValue([]);
    await expect(answerRequest(voice, { options: ["media"] })).rejects.toThrow(
      "no longer open"
    );
    expect(said()).toEqual([]);
  } finally {
    guesses.mockRestore();
    send.mockRestore();
    people.mockRestore();
    queue.mockRestore();
  }
});

test("a new matter: Dismiss writes control: dismissed in the log, Start asks the agent service with his words and writes nothing itself", async () => {
  const steps = ["obs_000000000071", "unit_000000000072"];
  const matter = requestOf("matter_000000000007", "new matter");
  const view = (text: string) => ({
    goal: { at: "2026-11-17T02:00:00Z", by: "life" as const, text },
    id: matter.ref,
    steps: steps.map((ref) => ({ ref })),
  });
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    {} as never
  );
  const book = spyOn(
    await import("../matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([view("The boiler is serviced")] as never);
  try {
    const at = "2026-11-17T02:00:00.000Z";
    appendMatterEvent({
      at,
      by: "owner",
      goal: "The boiler is serviced",
      kind: "opened",
      matterId: matter.ref,
      origin: "inferred",
      people: [],
      primary: { at, ref: "msg:whatsapp|m1" },
      projects: [],
      title: "Boiler service",
    });
    await answerRequest(matter, { options: ["dismiss"] });
    expect(started).toEqual([]);
    expect(
      readMatterLog().some(
        (e) =>
          e.matterId === matter.ref &&
          e.kind === "control" &&
          e.action === "dismissed"
      )
    ).toBe(true);
    expect(readDismissedMatterIds().has(matter.ref)).toBe(true);
    // Only his app's tap starts an agent: a session's answer (the CLI) cannot.
    await expect(
      answerWith(matter, { cardVersion: VER, options: ["start"] }, "session")
    ).rejects.toThrow("his own answer_request_for_owner");
    const { done } = await answerRequest(matter, { options: ["start"] });
    expect(done).toEqual([{ ask: "entry_000000000001" }]);
    // His words sent with his tap reach the agent as `said` verbatim.
    book.mockResolvedValue([view("Re-drafted since")] as never);
    await answerRequest(matter, {
      note: "The boiler is serviced",
      options: ["start"],
    });
    expect(started).toEqual([
      "The boiler is serviced",
      "The boiler is serviced",
    ]);
    expect(said()).toEqual([]);
  } finally {
    book.mockRestore();
    people.mockRestore();
  }
});

test("your move: Mark step done closes the matter only after the last open step, Not yet keeps the step open without deferring the matter, Later holds the matter whole, Hand to an agent only while offered", async () => {
  const steps: [string, string] = ["obs_000000000081", "obs_000000000082"];
  const move = {
    ...requestOf("move:matter_000000000081/obs_000000000081", "your move"),
    goal: "The garden fence is painted",
    matter: { id: "matter_000000000081", name: "Garden fence" },
    options: [{ id: "done" }, { id: "start" }, { id: "not-yet" }],
    subject: steps[0],
  } as unknown as InboxRequestForOwner;
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    {} as never
  );
  const book = spyOn(
    await import("../matters/matters"),
    "readMatterBook"
  ).mockResolvedValue([
    {
      id: "matter_000000000081",
      lifecycle: "open",
      steps: steps.map((ref) => ({ ref })),
    },
  ] as never);
  const ended: string[] = [];
  try {
    const { done } = await answerWith(
      move,
      { cardVersion: VER, options: ["done"] },
      "connector",
      {
        endYourMove: () => {
          ended.push(move.subject ?? "");
          return Promise.resolve([{ kind: "outdated" }]);
        },
      }
    );
    expect(done).toEqual([{ kind: "outdated" }]);
    expect(ended).toEqual([steps[0]]);
    await expect(
      answerWith(move, { cardVersion: VER, options: ["done"] }, "session")
    ).rejects.toThrow("his own answer_request_for_owner");
    // Retired `not-now` is refused on `your move`.
    await expect(answerRequest(move, { options: ["not-now"] })).rejects.toThrow(
      "pick one of"
    );
    // `not-yet` writes `step-not-yet` for that step alone (does not hold another step on the same matter).
    await answerRequest(move, { options: ["not-yet"] });
    const [notYetLine] = said();
    expect(notYetLine).toMatchObject({
      kind: "step-not-yet",
      matter: "matter_000000000081",
      ref: move.ref,
      step: steps[0],
    });
    const notYetUntil =
      notYetLine !== undefined &&
      "until" in notYetLine &&
      typeof notYetLine.until === "string"
        ? notYetLine.until
        : "";
    expect(Date.parse(notYetUntil)).toBeGreaterThan(clock().getTime());
    expect(laterUntilOf(move.ref)).toBe(notYetUntil);
    expect(laterUntilOf("move:matter_000000000081/obs_newer")).toBe(undefined);
    // Explicit Later holds the matter whole: its card about a newer step stays held.
    await answerRequest(move, { options: [LATER] });
    const laterLine = said().at(-1);
    expect(laterLine).toMatchObject({ kind: "deferred", ref: move.ref });
    const laterUntil =
      laterLine !== undefined &&
      "until" in laterLine &&
      typeof laterLine.until === "string"
        ? laterLine.until
        : "";
    expect(laterUntilOf("move:matter_000000000081/obs_newer")).toBe(laterUntil);
    expect(laterUntilOf("move:matter_000000000082/obs_newer")).toBe(undefined);
    await answerRequest(move, { options: ["start"] });
    expect(started).toEqual(["The garden fence is painted"]);
    await expect(
      answerRequest({ ...move, options: [{ id: "done" }] } as never, {
        options: ["start"],
      })
    ).rejects.toThrow("while the request offers it");
  } finally {
    book.mockRestore();
    people.mockRestore();
  }
});

test("someone else, named as a person lifelog knows by an id the card does not list, is assigned that id (life#963)", async () => {
  const KOFI_ID = "00000000-0000-4000-8000-000000000002";
  const resolve = (s: string) =>
    ({ [DANA_ID]: "person:dana", Kofi: "person:kofi" })[s] ?? null;
  const voice = voiceRequest(resolve);
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([item]);
  const names = spyOn(speakers, "readVoiceNames").mockResolvedValue({
    [KOFI_ID]: "Kofi",
  });
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    nameOf: () => "Kofi",
    ...whoOf(resolve),
  } as never);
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
  const voice = voiceRequest();
  const queue = spyOn(speakers, "readNamingQueueNow").mockResolvedValue([item]);
  const owner = spyOn(speakers, "readOwnerVoiceId").mockResolvedValue(
    "owner-id"
  );
  const people = spyOn(readPeopleModule, "readPeople").mockResolvedValue({
    nameOf: () => "Test Owner",
    ...whoOf(resolveDana),
  } as never);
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

test("Later on any request is one deferred correction by its ref: it holds until its time, the latest for a ref wins, and it writes nothing else", async () => {
  const { done } = await answerRequest(ending, { options: [LATER] });
  const { until } = done[0] as { until: string };
  expect(said()).toEqual([{ kind: "deferred", ref: ending.ref, until }]);
  expect(laterUntilOf(ending.ref)).toBe(until);
  expect(laterUntilOf(ending.ref, new Date(Date.parse(until) + 1))).toBe(
    undefined
  );
  expect(laterUntilOf(guess.ref)).toBe(undefined);
  await expect(
    answerRequest(ending, { options: [LATER, "outdated"] })
  ).rejects.toThrow("pick one");
});
