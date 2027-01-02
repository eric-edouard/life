import { expect, test as it, spyOn } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { writeJson } from "../core/files";
import { appendJsonl } from "../core/jsonl";
import { releasePath, takeOwned } from "../core/lock";
import { setSettings, settings } from "../core/settings";
import { matterIdOf } from "../records/matter-event";
import { Observation } from "../records/observation";
import type { SourceEvent } from "../records/source";
import { Unit } from "../records/unit";
import { buildIndex } from "../test-data/build-index";
import { writePassages } from "../test-data/write-passages";
import { communicationStylePath } from "./communication-styles/communication-style-read";
import {
  deletionsNow,
  readCorrections,
  refuseIfCorrectedSince,
  refuseIfDeletedSince,
} from "./corrections/corrections";
import type { HoldsDeleted } from "./corrections/deletions";
import {
  cutOf,
  deletionDigestOf,
  dependentsOf,
  isHiddenUntilRedone,
  shownKeyOf,
} from "./corrections/deletions";
import {
  cutInLine,
  DeletionRequest,
  deleteFromMemory,
  deletionProblemOf,
} from "./delete-from-memory";
import { MATTER_INDEX } from "./matters/matter-index";
import {
  readMatterById,
  readOpenMatters,
  readUnmergedMatters,
} from "./matters/matter-index-reads";
import { appendMatterEvent } from "./matters/matter-writer";
import { submitOwnerRequest } from "./needs-owner/submit-owner-request";
import { FACE_ID_INLINE } from "./owner-requests/owner-request-delivery";
import { recordDelivered } from "./owner-requests/record-delivered";
import {
  OWNER_REQUESTS,
  SubmittedRequestEvent,
} from "./owner-requests/submitted-request-events";
import { agentQuestionsNow } from "./owner-requests/submitted-requests";
import {
  projectSituationPath,
  readShownSituations,
} from "./pages/situation-parts";
import { search } from "./search/search";
import { LOCK } from "./store/memory-lock";
import {
  COMMUNICATION_STYLES,
  CORRECTIONS,
  INDEX,
  MATTER_LOG,
  OBSERVATIONS,
  PAGES,
  PASSAGES,
  UNITS,
} from "./store/memory-paths";
import { PERIOD_CURSORS } from "./units/changed-periods";
import * as sourcesModule from "./units/sources";
import { SOURCES } from "./units/sources";
import { dayUnitId } from "./units/unit-ids";

const NO_ADD_ON_SHOWN = { addOnShownDerivedOf: () => Promise.resolve([]) };

const DIGEST = /^[0-9a-f]{16}$/;

// A deletion's door (docs/glossary.md, "deletion"): the words it cuts, the digest a second call must repeat, and the one
// refusal it gives for an empty ask. Made-up lines throughout.

it("a quote is cut where it sits: its places and the digest of what was there, never the words", () => {
  const text = "Meet me at the pier, room 4B.";
  const cut = cutInLine(text, "the pier", "msg:whatsapp|m1");
  expect(cut).toEqual(cutOf("msg:whatsapp|m1", text, 11, 19));
  expect(cut?.digest).toBe(cutOf("x", text, 11, 19).digest);
  // The places hold: what is after them is untouched.
  expect(text.slice(cut?.to)).toBe(", room 4B.");
  // Words that are not in the line are no cut at all, and neither are accents or case differences of them.
  expect(cutInLine(text, "the harbour", "m1")).toBeNull();
  expect(cutInLine(text, "THE PIER", "m1")?.from).toBe(11);
});

it("the digest of a set holds what the second call must repeat: whole ids, cuts and retained matches, in any order", () => {
  const cut = cutOf("m1", "the pier", 0, 3);
  const plan = (
    over: Partial<Parameters<typeof deletionDigestOf>[0]> = {}
  ) => ({
    cuts: [cut],
    refs: ["unit_000000000001", "obs_000000000002"],
    ...over,
  });
  expect(deletionDigestOf(plan())).toMatch(DIGEST);
  expect(deletionDigestOf(plan())).toBe(
    deletionDigestOf({ ...plan(), refs: [...plan().refs].toReversed() })
  );
  expect(deletionDigestOf(plan({ refs: [...plan().refs, cut.ref] }))).not.toBe(
    deletionDigestOf(plan())
  );
  expect(deletionDigestOf(plan({ cuts: [] }))).not.toBe(
    deletionDigestOf(plan())
  );
  expect(deletionDigestOf(plan({ refs: ["unit_00000000000f"] }))).not.toBe(
    deletionDigestOf(plan())
  );
  // Every reached matter event id is bound to the confirmation.
  const kept = plan({ refs: [...plan().refs, "mev_00000000000a"] });
  expect(deletionDigestOf(kept)).not.toBe(deletionDigestOf(plan()));
  expect(
    deletionDigestOf(plan({ refs: [...plan().refs, "mev_00000000000b"] }))
  ).not.toBe(deletionDigestOf(kept));
});

it("a deletion asks for refs or cuts; asking for nothing is refused before anything is read", () => {
  const said = { said: "that goes" };
  expect(deletionProblemOf(DeletionRequest.parse(said))).toBe(
    "a deletion names refs or cuts"
  );
  expect(
    deletionProblemOf(DeletionRequest.parse({ ...said, refs: ["unit_x"] }))
  ).toBeNull();
  expect(
    DeletionRequest.safeParse({ ...said, about: "the pier" }).success
  ).toBe(false);
  expect(
    DeletionRequest.safeParse({ ...said, withSources: true }).success
  ).toBe(false);
});

it("said is required and cuts are optional", () => {
  expect(DeletionRequest.safeParse({ refs: ["unit_x"] }).success).toBe(false);
  expect(
    DeletionRequest.parse({ refs: ["unit_x"], said: "that goes" }).cuts
  ).toEqual([]);
  // A `confirm` that is not a preview's digest is refused before the request reaches anything.
  expect(
    DeletionRequest.safeParse({ confirm: "abc", refs: ["unit_x"], said: "x" })
      .success
  ).toBe(false);
  // A key it does not know is refused, as every record of his is.
  expect(
    DeletionRequest.safeParse({ refs: [], said: "x", something: 1 }).success
  ).toBe(false);
  // Owner words up to 8,000 chars (matching save_owner_words_to_memory / long asks) are accepted; longer is refused.
  expect(
    DeletionRequest.safeParse({ refs: ["unit_x"], said: "a".repeat(500) })
      .success
  ).toBe(true);
  expect(
    DeletionRequest.safeParse({ refs: ["unit_x"], said: "a".repeat(8000) })
      .success
  ).toBe(true);
  expect(
    DeletionRequest.safeParse({ refs: ["unit_x"], said: "a".repeat(8001) })
      .success
  ).toBe(false);
});

it("a project's situation is hidden by a deleted fact its call was shown, even one no part cites", async () => {
  const id = "shop-fit-out";
  const path = projectSituationPath(id);
  writeJson(path, {
    built: "2026-11-20T00:00:00.000Z",
    inputs: "0123456789abcdef",
    madeBy: { engine: "claude", model: "m", prompt: "p", run: "r" },
    parts: [
      { cites: ["obs_cited000000"], markdown: "You asked Ben for a quote." },
    ],
    schemaVersion: 2,
    shown: ["obs_cited000000", "obs_uncited00000", "unit_found"],
    subject: id,
  });
  try {
    const shown = (await readShownSituations()).filter((s) =>
      s.id.endsWith(id)
    );
    const reached = (refs: string[]) =>
      dependentsOf(refs, {
        cards: [],
        matters: [],
        observations: [
          { id: "obs_uncited00000", source: "m9", unit: "unit_9" },
        ],
        shown,
        todoItems: [],
        units: [{ id: "unit_9", refs: ["m9"] }],
      }).shown;
    // The message holding the fact no part cites: its fact is reached, so the reading hides until redone.
    expect(reached(["m9"])).toEqual([shownKeyOf.projectSituation(id)]);
    expect(reached(["unit_found"])).toEqual([shownKeyOf.projectSituation(id)]);
    expect(reached(["m_other"])).toEqual([]);
  } finally {
    rmSync(path, { force: true });
  }
});

it("deleting a middle chat message resolves its unit/facts/cards without colliding across sources (#1829), works under .nightly.lock, and reports reindex failure truthfully", async () => {
  const day = "2026-10-14";
  const waEvents: SourceEvent[] = [
    {
      at: `${day}T10:00:00.000Z`,
      chat: "chat-wa",
      fromMe: false,
      id: "m1",
      sender: "ana",
      source: "whatsapp",
      text: "hello there",
    },
    {
      at: `${day}T10:02:00.000Z`,
      chat: "chat-wa",
      fromMe: false,
      id: "m2",
      sender: "ana",
      source: "whatsapp",
      text: "secret beacon code",
    },
    {
      at: `${day}T10:04:00.000Z`,
      chat: "chat-wa",
      fromMe: false,
      id: "m3",
      sender: "ana",
      source: "whatsapp",
      text: "bye now",
    },
  ];
  const imEvents: SourceEvent[] = [
    {
      at: `${day}T10:00:00.000Z`,
      chat: "chat-im",
      fromMe: false,
      id: "m1",
      sender: "ben",
      source: "imessage",
      text: "morning",
    },
    {
      at: `${day}T10:02:00.000Z`,
      chat: "chat-im",
      fromMe: false,
      id: "m2",
      sender: "ben",
      source: "imessage",
      text: "harbor beacon delivery",
    },
    {
      at: `${day}T10:04:00.000Z`,
      chat: "chat-im",
      fromMe: false,
      id: "m3",
      sender: "ben",
      source: "imessage",
      text: "thanks",
    },
  ];
  const firstWa = waEvents[0];
  const firstIm = imEvents[0];
  if (firstWa === undefined || firstIm === undefined) {
    throw new Error("expected seed events");
  }
  const waUnitId = dayUnitId(firstWa);
  const imUnitId = dayUnitId(firstIm);
  // Stored chat units keep ONLY endpoint refs ["m1", "m3"], NOT the middle message "m2".
  const waUnit: Unit = {
    date: day,
    end: `${day}T10:04:00.000Z`,
    hash: "a".repeat(16),
    id: waUnitId,
    key: "chat-wa",
    people: ["owner"],
    refs: ["m1", "m3"],
    schemaVersion: 1,
    source: "whatsapp",
    start: `${day}T10:00:00.000Z`,
    stats: { chars: 40, fromMe: 0, items: 3 },
    title: "Ana",
  };
  const imUnit: Unit = {
    ...waUnit,
    hash: "b".repeat(16),
    id: imUnitId,
    key: "chat-im",
    source: "imessage",
    title: "Ben",
  };
  const waObs: Observation = {
    area: "home",
    at: `${day}T10:02:00.000Z`,
    confidence: 0.95,
    date: day,
    id: "obs_00000000aaaa",
    importance: 3,
    madeBy: {
      engine: "claude",
      model: "test",
      prompt: "p",
      run: "r",
      unitHash: waUnit.hash,
    },
    quote: "secret beacon code",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "m2" },
    speaker: "person:me",
    subjects: ["person:me"],
    text: "WhatsApp secret beacon code",
    type: "to_do",
    tz: "UTC",
    unit: waUnitId,
    validFrom: day,
    validTo: null,
    when: null,
  };
  const imObs: Observation = {
    ...waObs,
    id: "obs_00000000bbbb",
    madeBy: { ...waObs.madeBy, unitHash: imUnit.hash },
    quote: "harbor beacon delivery",
    source: { channel: "imessage", ref: "m2" },
    text: "iMessage harbor beacon delivery",
    unit: imUnitId,
  };

  const prevSources = settings().sources;
  const waSource = SOURCES.find((s) => s.name === "whatsapp" && "read" in s);
  const imSource = SOURCES.find((s) => s.name === "imessage" && "read" in s);
  if (!(waSource && imSource && "read" in waSource && "read" in imSource)) {
    throw new Error("missing whatsapp or imessage descriptor");
  }
  const savedWa = { messageAt: waSource.messageAt, read: waSource.read };
  const savedIm = { messageAt: imSource.messageAt, read: imSource.read };
  waSource.messageAt = (id) => {
    const at = waEvents.find((e) => e.id === id)?.at;
    return typeof at === "string" && at !== ""
      ? { first: at, last: at }
      : undefined;
  };
  waSource.read = () => waEvents;
  imSource.messageAt = (id) => {
    const at = imEvents.find((e) => e.id === id)?.at;
    return typeof at === "string" && at !== ""
      ? { first: at, last: at }
      : undefined;
  };
  imSource.read = () => imEvents;
  setSettings({ sources: ["whatsapp", "imessage"] });

  const embed = spyOn(
    await import("./search/vectors"),
    "embedQuery"
  ).mockResolvedValue({});
  try {
    appendJsonl(join(UNITS, `${day}.jsonl`), Unit, [waUnit, imUnit]);
    appendJsonl(join(OBSERVATIONS, `${day}.jsonl`), Observation, [
      waObs,
      imObs,
    ]);
    mkdirSync(dirname(INDEX), { recursive: true });
    buildIndex(
      [waObs, imObs],
      INDEX,
      {
        corrections: [],
        live: new Set([waUnitId, imUnitId]),
        retired: new Map(),
        standing: new Map(),
      },
      [{ unit: waUnit }, { unit: imUnit }]
    );
    writePassages(
      [...waEvents, ...imEvents],
      { from: day, to: day },
      [],
      { imessage: () => imEvents, whatsapp: () => waEvents },
      PASSAGES
    );
    const now = new Date();
    const deadline = new Date(now.getTime() + 2 * 3_600_000).toISOString();
    // Each card rests on its message by a link: a fact no matter holds is his owner step, no card's subject (case owner-step-not-a-matter).
    const waCard = await submitOwnerRequest(
      "agent-a",
      {
        context: "Decision [message](life:msg:whatsapp|m2).",
        deadline,
        onSilence: null,
        options: [
          { id: "yes", label: "Confirm" },
          { id: "no", label: "Skip" },
        ],
        question: "Keep WhatsApp beacon?",
        title: "WhatsApp beacon",
      },
      now
    );
    recordDelivered(
      waCard.id,
      { rules: [FACE_ID_INLINE], until: deadline, verdict: "hold" },
      now
    );
    const reply = (agent: string, onMessage: string) => {
      const draft = {
        channel: "whatsapp",
        onMessage,
        text: "Yes",
        to: "Test group",
        styleDigest: "none",
      };
      return submitOwnerRequest(
        "agent_service",
        {
          agent,
          ask: "Reply",
          context: "No links.",
          deadline,
          draft,
          options: [
            { id: "send", label: "Send", outgoing: true },
            { id: "skip", label: "Skip" },
          ],
          question: "Send the reply?",
          title: "Test reply",
        },
        now,
        () => Promise.resolve({ ...draft, chat: "chat-wa" })
      );
    };
    const sent = await reply("agt_0a0a", "m2");
    const line = {
      at: now.toISOString(),
      id: sent.id,
      schemaVersion: 3 as const,
    };
    appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
      { ...line, kind: "answered", options: ["send"], via: "connector" },
      { ...line, kind: "sent", eventId: "out-1" },
    ]);
    await reply("agt_0b0b", "m1");
    const waiting = await reply("agt_0c0c", "m2");
    const state = (id: string) =>
      agentQuestionsNow(now).find((d) => d.id === id)?.state;
    expect([state(waCard.id), state(waiting.id), state(sent.id)]).toEqual([
      "held",
      "waiting",
      "answered",
    ]);
    const answered = await submitOwnerRequest(
      "agent-a",
      {
        context: "Decision [message](life:msg:whatsapp|m2).",
        deadline,
        onSilence: null,
        options: [
          { id: "yes", label: "Confirm" },
          { id: "no", label: "Skip" },
        ],
        question: "Was the beacon delivered?",
        title: "Beacon delivery",
      },
      now
    );
    appendJsonl(OWNER_REQUESTS, SubmittedRequestEvent, [
      {
        ...line,
        id: answered.id,
        kind: "answered",
        options: ["yes"],
        via: "connector",
      },
    ]);
    const imCard = await submitOwnerRequest(
      "agent-a",
      {
        context: "Decision [message](life:msg:imessage|m2).",
        deadline,
        onSilence: null,
        options: [
          { id: "yes", label: "Confirm" },
          { id: "no", label: "Skip" },
        ],
        question: "Keep iMessage beacon?",
        title: "iMessage beacon",
      },
      now
    );

    const ask = {
      refs: ["msg:whatsapp|m2"],
      said: "remove the whatsapp beacon message",
    };
    const linked = { id: "thread:7", kind: "thread entry" as const };
    const host = {
      ...NO_ADD_ON_SHOWN,
      thread: {
        entryWords: () => undefined,
        reminderWords: () => undefined,
        saidAloud: () => false,
        holding: (holds: HoldsDeleted) =>
          // An answered card's own copy is found too, though it is never counted as withdrawn.
          holds(["Paraphrased reply"], [waCard.id]) &&
          holds(["What he answered"], [answered.id])
            ? [linked]
            : [],
      },
    };
    const opening = appendMatterEvent({
      at: now.toISOString(),
      by: "owner",
      goal: waObs.quote,
      kind: "opened",
      matterId: matterIdOf("beacon", "msg:whatsapp|m1"),
      origin: "ask",
      people: [],
      primary: { at: now.toISOString(), ref: "msg:whatsapp|m1" },
      projects: [],
    }).event;
    if (!opening) {
      throw new Error("expected matter opening");
    }
    // A cut on a different message leaves the whole fact's copy protection intact.
    const mixed = await deleteFromMemory(
      {
        ...ask,
        refs: [waObs.id],
        cuts: [{ ref: "msg:imessage|m2", quote: "delivery" }],
      },
      host
    );
    expect("matterEvents" in mixed && mixed.matterEvents).toContain(opening.id);
    const preview = await deleteFromMemory(ask, host);
    expect("askAgain" in preview).toBe(true);
    if (!("askAgain" in preview)) {
      throw new Error("expected preview");
    }
    // Middle message "m2" resolves ONLY WhatsApp's unit, fact, and card — NEVER iMessage's.
    expect(preview.reaches.units).toEqual([waUnitId]);
    expect(preview.reaches.facts).toEqual([waObs.id]);
    expect(preview.reaches.cards.toSorted()).toEqual(
      [waCard.id, waiting.id].sort()
    );
    expect(preview.copies).toEqual([linked]);

    // Hold .nightly.lock while TWO concurrent confirms race: both succeed, only ONE deleted line is written,
    // rebuild is truthfully reported as deferred, and live search hides WhatsApp while preserving iMessage.
    mkdirSync(dirname(LOCK), { recursive: true });
    const lockOwner = takeOwned(LOCK, "nightly-test");
    if (typeof lockOwner !== "string" || lockOwner === "") {
      throw new Error("could not take .nightly.lock");
    }
    let doneA: Awaited<ReturnType<typeof deleteFromMemory>>;
    let doneB: Awaited<ReturnType<typeof deleteFromMemory>>;
    try {
      [doneA, doneB] = await Promise.all([
        deleteFromMemory({ ...ask, confirm: preview.confirm }, host),
        deleteFromMemory({ ...ask, confirm: preview.confirm }, host),
      ]);
    } finally {
      releasePath(LOCK, lockOwner);
    }
    expect("reindexed" in doneA && doneA.reindexed).toBe(false);
    expect(
      "rebuildError" in doneA && typeof doneA.rebuildError === "string"
    ).toBe(true);
    expect("reindexed" in doneB && doneB.reindexed).toBe(false);
    expect(readCorrections().filter((c) => c.kind === "deleted")).toHaveLength(
      1
    );
    expect(
      readCorrections().some(
        (c) => c.kind === "deleted" && c.refs.includes(linked.id)
      )
    ).toBe(true);
    expect([state(waCard.id), state(waiting.id), state(sent.id)]).toEqual([
      "withdrawn",
      "withdrawn",
      "answered",
    ]);
    expect(agentQuestionsNow(now).find((d) => d.id === imCard.id)?.state).toBe(
      "open"
    );

    // Without ANY rebuild yet, search immediately hides WhatsApp's observation & passage and keeps iMessage's!
    const found = await search("beacon", {}, () => []);
    expect(found).not.toContain("WhatsApp secret beacon code");
    expect(found).not.toContain("secret beacon code");
    expect(found).toContain("iMessage harbor beacon delivery");
    expect(found).toContain("harbor beacon delivery");

    // When reindex() fails during a delete, the deletion stands and `reindexed: false` + `rebuildError` are returned.
    const boom = spyOn(
      await import("./search/index-writer"),
      "reindex"
    ).mockRejectedValue(new Error("disk full"));
    try {
      const askIm = {
        refs: ["msg:imessage|m2"],
        said: "also remove imessage beacon",
      };
      const imPreview = await deleteFromMemory(askIm, NO_ADD_ON_SHOWN);
      const imConfirm = "confirm" in imPreview ? imPreview.confirm : "";
      const imDone = await deleteFromMemory(
        { ...askIm, confirm: imConfirm },
        NO_ADD_ON_SHOWN
      );
      expect("reindexed" in imDone && imDone.reindexed).toBe(false);
      expect("rebuildError" in imDone ? imDone.rebuildError : "").toContain(
        "disk full"
      );
      expect(
        readCorrections().filter((c) => c.kind === "deleted")
      ).toHaveLength(2);
      expect(await search("beacon", {}, () => [])).not.toContain(
        "harbor beacon delivery"
      );
    } finally {
      boom.mockRestore();
    }
  } finally {
    embed.mockRestore();
    waSource.messageAt = savedWa.messageAt;
    waSource.read = savedWa.read;
    imSource.messageAt = savedIm.messageAt;
    imSource.read = savedIm.read;
    setSettings({ sources: prevSources });
    rmSync(UNITS, { force: true, recursive: true });
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(MATTER_LOG, { force: true });
    rmSync(OWNER_REQUESTS, { force: true });
    rmSync(INDEX, { force: true });
    rmSync(PASSAGES, { force: true });
  }
});

it("deleteFromMemory resolves matter-only matters by id and previews/hides them via cited source refs", async () => {
  const waSource = SOURCES.find((s) => s.name === "whatsapp");
  if (!(waSource && "read" in waSource)) {
    throw new Error("whatsapp source missing");
  }
  const savedMessageAt = waSource.messageAt;
  const savedRead = waSource.read;
  const prevSources = settings().sources;
  const day = "2026-12-01";
  const ev: SourceEvent = {
    at: `${day}T10:00:00.000Z`,
    chat: "chat-att",
    fromMe: false,
    id: "att_m1",
    sender: "p-one",
    source: "whatsapp",
    text: "Please pay the studio deposit by Friday",
  };
  waSource.messageAt = (id) =>
    id === ev.id ? { first: ev.at, last: ev.at } : undefined;
  waSource.read = () => [ev];
  setSettings({ sources: ["whatsapp"] });
  const createdId = matterIdOf("studio-deposit-del", "msg:whatsapp|att_m1");
  // In the matter log, his step cites the message: only that event goes with it.
  const owner = { at: `${day}T10:06:00.000Z`, by: "owner" as const };
  appendMatterEvent({
    ...owner,
    goal: "Pay studio deposit",
    kind: "opened",
    matterId: createdId,
    origin: "ask",
    people: [],
    primary: { at: ev.at, ref: "msg:whatsapp|att_m0" },
    projects: [],
  });
  const step = appendMatterEvent({
    ...owner,
    kind: "step",
    matterId: createdId,
    owes: "owner",
    refs: [{ at: ev.at, ref: "msg:whatsapp|att_m1" }],
    text: "Pay the deposit",
  });
  try {
    const partial = {
      cuts: [{ ref: "msg:whatsapp|att_m1", quote: "studio deposit" }],
      said: "forget just those words",
    };
    const exact = await deleteFromMemory(partial, NO_ADD_ON_SHOWN);
    if (!("confirm" in exact)) {
      throw new Error("expected preview");
    }
    await expect(
      deleteFromMemory(
        { ...partial, refs: ["msg:whatsapp|att_m1"], confirm: exact.confirm },
        NO_ADD_ON_SHOWN
      )
    ).rejects.toThrow("both");
    expect(readCorrections()).toEqual([]);
    expect(exact.refs).toEqual([]);
    expect(JSON.stringify(exact)).not.toContain("studio deposit");
    const opening = exact.retained.find(
      (c) => c.kind === "matter opening (hides matter)"
    );
    expect(opening).toBeDefined();
    const selected = { ...partial, refs: [opening?.id ?? ""] };
    const changed = await deleteFromMemory(
      { ...selected, confirm: exact.confirm },
      NO_ADD_ON_SHOWN
    );
    expect("confirm" in changed && changed.confirm).not.toBe(exact.confirm);
    expect(readCorrections()).toEqual([]);
    await expect(
      deleteFromMemory({ ...partial, refs: ["mev_missing"] }, NO_ADD_ON_SHOWN)
    ).rejects.toThrow("matching copies");
    // Preview by cited message ref reaches the matter via merged DeletionLayers.
    const byMsg = await deleteFromMemory(
      {
        refs: ["msg:whatsapp|att_m1"],
        said: "remove studio deposit message",
      },
      NO_ADD_ON_SHOWN
    );
    expect("reaches" in byMsg && byMsg.reaches.matters).toEqual([createdId]);
    expect("matterEvents" in byMsg && byMsg.matterEvents).toEqual([
      step.event?.id ?? "",
    ]);

    // Preview + confirm by matter-only matter id resolves via readResolvedTarget and hides it.
    const askById = {
      refs: [createdId],
      said: "delete studio deposit matter",
    };
    const preview = await deleteFromMemory(askById, NO_ADD_ON_SHOWN);
    // The log's matter is what readers read: his opening's goal, no reading of Life's on it.
    expect("confirm" in preview && preview.refs[0]?.line).toBe(
      "Pay studio deposit"
    );
    const confirm = "confirm" in preview ? preview.confirm : "";
    await deleteFromMemory({ ...askById, confirm }, NO_ADD_ON_SHOWN);
    expect(readUnmergedMatters()).toEqual([]);
  } finally {
    waSource.messageAt = savedMessageAt;
    waSource.read = savedRead;
    setSettings({ sources: prevSources });
    rmSync(MATTER_LOG, { force: true });
    rmSync(CORRECTIONS, { force: true });
  }
});

it("matter-index-delete-log-only: a matter only the log holds is named by its goal, deleted by id, and leaves the index", async () => {
  const id = "matter_00000000000e";
  appendMatterEvent({
    at: "2026-12-02T10:00:00.000Z",
    by: "owner",
    goal: "Renew the parking permit",
    kind: "opened",
    matterId: id,
    origin: "ask",
    people: [],
    primary: { at: "2026-12-02T09:00:00.000Z", ref: "msg:whatsapp|lo_1" },
    projects: [],
  });
  try {
    expect(readOpenMatters().map((m) => m.id)).toEqual([id]);
    const ask = { refs: [id], said: "delete the parking permit matter" };
    const preview = await deleteFromMemory(ask, NO_ADD_ON_SHOWN);
    expect("confirm" in preview && preview.refs[0]?.line).toBe(
      "Renew the parking permit"
    );
    const confirm = "confirm" in preview ? preview.confirm : "";
    await deleteFromMemory({ ...ask, confirm }, NO_ADD_ON_SHOWN);
    expect(readOpenMatters()).toEqual([]);
    expect(readMatterById(id)).toBeNull();
    // The record of the day it rests on may name it: hidden until redone.
    const deleted = readCorrections().find((c) => c.kind === "deleted");
    expect(deleted?.shown).toContain(shownKeyOf.dayRecord("2026-12-02"));
  } finally {
    rmSync(MATTER_LOG, { force: true });
    rmSync(MATTER_INDEX, { force: true });
    rmSync(CORRECTIONS, { force: true });
  }
});

it("search finds the id for a deletion, then drops it on confirmation", async () => {
  const day = "2031-04-05";
  const fact: Observation = {
    area: "home",
    at: `${day}T09:00:00.000Z`,
    confidence: 0.95,
    date: day,
    id: "obs_00000000cccc",
    importance: 3,
    madeBy: {
      engine: "claude",
      model: "test",
      prompt: "p",
      run: "r",
      unitHash: "c".repeat(16),
    },
    quote: "the lighthouse lantern needs a new wick",
    schemaVersion: 1,
    source: { channel: "whatsapp", ref: "lantern-1" },
    speaker: "person:me",
    subjects: ["person:me"],
    text: "The lighthouse lantern needs a new wick",
    type: "to_do",
    tz: "UTC",
    unit: "unit_00000000cccc",
    validFrom: day,
    validTo: null,
    when: null,
  };
  try {
    appendJsonl(join(OBSERVATIONS, `${day}.jsonl`), Observation, [fact]);
    mkdirSync(dirname(INDEX), { recursive: true });
    buildIndex([fact], INDEX, {
      corrections: [],
      live: new Set([fact.unit]),
      retired: new Map(),
      standing: new Map(),
    });
    expect(await search("lantern", {}, () => [])).toContain(fact.id);
    const ask = { refs: [fact.id], said: "forget the lantern" };
    const named = await deleteFromMemory(ask, NO_ADD_ON_SHOWN);
    const before = new Date();
    await deleteFromMemory(
      {
        ...ask,
        confirm: "confirm" in named ? named.confirm : "",
      },
      NO_ADD_ON_SHOWN
    );
    expect(readCorrections().filter((c) => c.kind === "deleted")).toHaveLength(
      1
    );
    expect(await search("lantern", {}, () => [])).not.toContain(fact.id);
    // Whoever said it, his own page was shown it: hidden until redone. And a page being written meanwhile is refused.
    expect(
      isHiddenUntilRedone(
        shownKeyOf.situation("person:me"),
        before.toISOString(),
        deletionsNow()
      )
    ).toBe(true);
    expect(() => refuseIfDeletedSince(before)).toThrow("read again");
    expect(() =>
      refuseIfDeletedSince(new Date(Date.now() + 1000))
    ).not.toThrow();
    expect(() => refuseIfCorrectedSince(before)).toThrow("read again");
    expect(() =>
      refuseIfCorrectedSince(new Date(Date.now() + 1000))
    ).not.toThrow();
  } finally {
    rmSync(OBSERVATIONS, { force: true, recursive: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(INDEX, { force: true });
  }
});

it("deletion-preview-reads-matter-log: poisoned versions are ignored, event ids bind confirmation and old fields are never written", async () => {
  const id = "matter_00000000ab4b";
  const versions = join(dirname(MATTER_LOG), "matter-versions.jsonl");
  const at = "2026-12-02T10:00:00.000Z";
  const primary = { at, channel: "whatsapp", ref: "preview-plan" };
  const opened = appendMatterEvent({
    at,
    by: "owner",
    goal: "Renew the permit",
    kind: "opened",
    matterId: id,
    origin: "ask",
    people: [],
    primary,
    projects: [],
  });
  writeFileSync(versions, "poisoned version history\n");
  const ask = { refs: [id], said: "delete the permit matter" };
  try {
    const preview = await deleteFromMemory(ask, NO_ADD_ON_SHOWN);
    if (!("confirm" in preview)) {
      throw new Error("expected a preview");
    }
    expect(preview.reaches.matters).toEqual([id]);
    expect(
      preview.reaches.shown.filter((k) => k.startsWith("matter:"))
    ).toEqual([]);
    expect("keptMatters" in preview).toBe(false);
    expect(preview.matterEvents).toEqual([]);
    // A quoting event added between preview and confirmation changes the exact event set.
    const step = appendMatterEvent({
      at,
      by: "owner",
      kind: "step",
      matterId: id,
      owes: "owner",
      refs: [{ at, ref: id }],
      text: "Finish the permit",
    });
    const refused = await deleteFromMemory(
      {
        ...ask,
        confirm: preview.confirm,
      },
      NO_ADD_ON_SHOWN
    );
    expect("confirm" in refused).toBe(true);
    expect(readCorrections()).toEqual([]);
    const fresh = await deleteFromMemory(ask, NO_ADD_ON_SHOWN);
    if (!("confirm" in fresh)) {
      throw new Error("expected a fresh preview");
    }
    expect(fresh.matterEvents).toEqual([step.event?.id ?? ""]);
    expect(fresh.confirm).not.toBe(preview.confirm);
    await deleteFromMemory({ ...ask, confirm: fresh.confirm }, NO_ADD_ON_SHOWN);
    const line = readCorrections().find((c) => c.kind === "deleted");
    expect(line?.kind === "deleted" && line.refs).toContain(id);
    expect(line?.kind === "deleted" && line.refs).toContain(
      step.event?.id ?? ""
    );
    expect(line?.kind === "deleted" && line.keptMatterVersions).toBeUndefined();
    expect(readMatterById(id)).toBeNull();
    expect(opened.event?.id).toBeDefined();
  } finally {
    rmSync(versions, { force: true });
    rmSync(MATTER_LOG, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(MATTER_INDEX, { force: true });
  }
});

it("deleting an unanswered 1:1 chat message hides the person's communication style via styleTargetOfChat", async () => {
  const { Database } = await import("bun:sqlite");
  const { madeBy, unit: unitFixture } =
    await import("../test-data/record-fixtures");
  const chat = "unanswered-ana-room";
  const anaRef = "person:test-ana";
  const unitId = dayUnitId({
    at: "2026-12-03T09:00:00.000Z",
    chat,
    fromMe: false,
    id: "whatsapp:unanswered:1",
    sender: "Test Ana",
    source: "whatsapp",
    text: "hi",
  });
  const pageFile = join(PAGES, "people", "test-ana.md");
  const styleFile = communicationStylePath(anaRef);
  const unitFile = join(UNITS, "2026-12-03.jsonl");
  const wa = SOURCES.find((s) => s.name === "whatsapp");
  const spy = spyOn(sourcesModule, "enabledSources").mockReturnValue(
    wa?.messaging
      ? [
          {
            ...wa,
            messaging: {
              ...wa.messaging,
              chatList: () => [
                {
                  chat,
                  isGroup: false,
                  last: {
                    at: "2026-12-03T09:00:00.000Z",
                    call: null,
                    chat,
                    deleted: null,
                    delivery: null,
                    edited: null,
                    files: [],
                    fromMe: false,
                    id: "whatsapp:unanswered:1",
                    kind: "text" as const,
                    link: null,
                    reactions: [],
                    replyTo: null,
                    sender: "Test Ana",
                    senderName: null,
                    sticker: null,
                    text: "hi",
                  },
                  lastIncoming: null,
                  members: ["Test Ana"],
                  name: null,
                  reactionsToHim: [],
                },
              ],
              readChatKeyOf: () => (c: string) => c,
            },
          },
        ]
      : []
  );
  try {
    mkdirSync(dirname(pageFile), { recursive: true });
    mkdirSync(dirname(styleFile), { recursive: true });
    mkdirSync(dirname(unitFile), { recursive: true });
    mkdirSync(dirname(PERIOD_CURSORS), { recursive: true });
    writeFileSync(pageFile, "# Test Ana\n");
    writeJson(styleFile, {
      built: "2026-12-03T12:00:00.000Z",
      inputs: "a".repeat(16),
      lines: [
        {
          kind: "chat",
          quotes: [
            {
              at: "2026-12-03T09:00:00.000Z",
              text: "pinging you about Friday",
            },
          ],
          source: "whatsapp",
          text: "Brief check-ins",
          writer: "owner",
        },
      ],
      madeBy,
      page: anaRef,
      schemaVersion: 2,
    });
    const unit = Unit.parse(
      unitFixture({
        date: "2026-12-03",
        end: "2026-12-03T09:00:00.000Z",
        id: unitId,
        key: chat,
        people: ["person:me"],
        source: "whatsapp",
        start: "2026-12-03T09:00:00.000Z",
      })
    );
    writeFileSync(unitFile, `${JSON.stringify(unit)}\n`);
    const cursors = new Database(PERIOD_CURSORS);
    cursors.exec(
      "create table if not exists chats (source text, chat text, chat_name text, all_calls integer, first_at text, he_wrote integer, senders text)"
    );
    cursors
      .query("insert into chats values ('whatsapp', ?, null, 0, ?, 1, '[]')")
      .run(chat, "2026-12-03T09:00:00.000Z");
    cursors.close();
    const preview = await deleteFromMemory(
      { refs: [unitId], said: "delete that message" },
      NO_ADD_ON_SHOWN
    );
    if (!("confirm" in preview)) {
      throw new Error("expected a preview");
    }
    expect(preview.reaches.shown).toContain(
      shownKeyOf.communicationStyle(anaRef)
    );
  } finally {
    spy.mockRestore();
    rmSync(pageFile, { force: true });
    rmSync(COMMUNICATION_STYLES, { force: true, recursive: true });
    rmSync(unitFile, { force: true });
    rmSync(PERIOD_CURSORS, { force: true });
    rmSync(CORRECTIONS, { force: true });
    rmSync(INDEX, { force: true });
  }
});
