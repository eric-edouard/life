import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { appendJsonl } from "../../core/jsonl";
import { setSettings } from "../../core/settings";
import type { SourceName } from "../../core/source-name";
import { Episode } from "../../records/episode";
import { Unit } from "../../records/unit";
import { buildIndex } from "../../test-data/build-index";
import { observationOf } from "../../test-data/index-history";
import { madeBy, unit, verdict } from "../../test-data/record-fixtures";
import {
  hiddenIdsIn,
  readHiddenUnitIds,
  withoutHiddenEpisodes,
  withoutIds,
} from "../index/hidden-source-reads";
import {
  readEpisodesOverlapping,
  readRawUnitsByIds,
} from "../index/memory-reads";
import { openMemoryStore } from "../index/memory-store";
import { findTurn } from "../lookups/find-refs";
import { readFetch } from "../lookups/words";
import {
  isStepHiddenOf,
  visibleMatterOf,
} from "../matters/matter-hidden-sources";
import { situationInputOf } from "../pages/situations";
import { readDayParts } from "../reads/read-day";
import { inputsOf } from "../runs/run";
import { search } from "../search/search";
import { EPISODES, INDEX, UNITS } from "../store/memory-paths";
import { readUnitDays } from "../units/read-units";
import { deletionsNow } from "./corrections";
import {
  hiddenRecordWordsOf,
  hiddenSourcesLineOf,
  hiddenSourcesNow,
  isSourceHidden,
  observationSourceOf,
  visibleSourceSqlOf,
  withoutHiddenSources,
} from "./hidden-sources";

// His "hide it from memory everywhere, keep the raw archive, reversible" (21 Dec 2026), over made-up records: each
// read door leaves a hidden source out and shows it again, and nothing a writer reads changes.

const hide = (sources: SourceName[]) =>
  setSettings({
    memory: sources.length > 0 ? { hiddenSources: sources } : null,
  });

afterEach(() => hide([]));

test("hidden-sources: the setting, the predicate, the SQL term and the agents' fact", () => {
  expect(hiddenSourcesNow()).toEqual([]);
  expect(hiddenSourcesLineOf()).toBeUndefined();
  hide(["whatsapp"]);
  expect(hiddenSourcesNow()).toEqual(["whatsapp"]);
  expect(isSourceHidden("whatsapp")).toBe(true);
  expect(isSourceHidden("voice")).toBe(false);
  expect(isSourceHidden(undefined)).toBe(false);
  expect(visibleSourceSqlOf("u.source")).toEqual({
    args: ['["whatsapp"]'],
    sql: "u.source not in (select value from json_each(?))",
  });
  expect(hiddenSourcesLineOf()).toContain(
    "The owner asked that these sources stay out of memory: whatsapp."
  );
  const facts = [
    { id: "a", source: { channel: "whatsapp" } },
    { id: "b", source: { channel: "gmail" } },
  ];
  expect(
    withoutHiddenSources(facts, observationSourceOf).map((o) => o.id)
  ).toEqual(["b"]);
  hide([]);
  expect(withoutHiddenSources(facts, observationSourceOf)).toHaveLength(2);
});

describe("a day, its episodes and its facts", () => {
  const day = "2030-05-06";
  const talk = unit({
    date: day,
    end: `${day}T09:30:00Z`,
    id: "unit_00000000a001",
    start: `${day}T09:00:00Z`,
    title: "Kitchen plans",
  });
  const chat = unit({
    date: day,
    end: `${day}T15:30:00Z`,
    id: "unit_00000000a002",
    key: "chat-a",
    source: "whatsapp",
    start: `${day}T15:00:00Z`,
    title: "Bike club",
  });
  const episodeOf = (id: string, u: Unit, start: string) =>
    Episode.parse({
      copies: [],
      day,
      end: null,
      id,
      importance: 2,
      madeBy,
      people: [],
      place: null,
      schemaVersion: 1,
      start,
      title: u.title,
      units: [u.id],
      what: `About ${u.title}.`,
      within: null,
    });
  const episodePath = join(EPISODES, `${day}.jsonl`);
  const unitPath = join(UNITS, `${day}.jsonl`);

  const seed = () => {
    mkdirSync(dirname(INDEX), { recursive: true });
    appendJsonl(episodePath, Episode, [
      episodeOf("ep_00000000a001", talk, `${day} 10:00`),
      episodeOf("ep_00000000a002", chat, `${day} 16:00`),
    ]);
    appendJsonl(unitPath, Unit, [talk, chat]);
    buildIndex(
      [
        observationOf(talk, 1, { source: { channel: "voice", ref: "v1" } }),
        observationOf(chat, 2),
      ],
      INDEX,
      {
        corrections: [],
        live: new Set(),
        retired: new Map(),
        standing: new Map(),
      },
      [talk, chat].map((u) => ({ unit: u, verdict: verdict(u) }))
    );
  };

  const clean = async () => {
    await Promise.all(
      [episodePath, unitPath, INDEX].map((path) => rm(path, { force: true }))
    );
  };

  test("read_day leaves a hidden source's units, episodes and facts out, and shows them again", async () => {
    try {
      seed();
      const read = async () => {
        const parts = await readDayParts(day);
        if (typeof parts === "string") {
          throw new TypeError(parts);
        }
        return {
          episodes: parts.refs.episodes,
          facts: parts.refs.facts,
          units: parts.units.map((u) => u.id),
        };
      };
      const all = await read();
      expect(all.units.toSorted()).toEqual([talk.id, chat.id].toSorted());
      expect(all.episodes).toEqual(["ep_00000000a001", "ep_00000000a002"]);
      expect(all.facts.toSorted()).toEqual(
        ["obs_000000000001", "obs_000000000002"].toSorted()
      );
      hide(["whatsapp"]);
      expect(await read()).toEqual({
        episodes: ["ep_00000000a001"],
        facts: ["obs_000000000001"],
        units: [talk.id],
      });
      hide([]);
      expect(await read()).toEqual(all);
    } finally {
      await clean();
    }
  });

  test("an episode hides whole when any of its units is hidden; the search ids follow the index", async () => {
    try {
      seed();
      const mixed = { id: "ep_mixed", units: [talk.id, chat.id] };
      const alone = { id: "ep_alone", units: [talk.id] };
      hide(["whatsapp"]);
      expect(readHiddenUnitIds([talk.id, chat.id])).toEqual(new Set([chat.id]));
      expect(withoutHiddenEpisodes([mixed, alone])).toEqual([alone]);
      const { db } = openMemoryStore(INDEX, 10_000);
      try {
        db.run("insert into episode_units (episode, unit) values (?, ?)", [
          "ep_00000000a002",
          chat.id,
        ]);
        const gone = hiddenIdsIn(db);
        expect([...gone.units]).toEqual([chat.id]);
        expect([...gone.observations]).toEqual(["obs_000000000002"]);
        expect([...gone.episodes]).toEqual(["ep_00000000a002"]);
        expect(
          withoutIds(
            {
              hashes: [
                { hash: "h1", id: talk.id },
                { hash: "h2", id: chat.id },
              ],
              held: [chat.id, talk.id],
            },
            gone.units
          )
        ).toEqual({ hashes: [{ hash: "h1", id: talk.id }], held: [talk.id] });
        hide([]);
        expect(hiddenIdsIn(db).units.size).toBe(0);
      } finally {
        db.close();
      }
    } finally {
      await clean();
    }
  });

  test("a summary's digest stays the same while a source is hidden: builders read raw", async () => {
    try {
      seed();
      const digestNow = () =>
        inputsOf(
          "situation",
          situationInputOf(
            readEpisodesOverlapping({ from: day, to: day }, []),
            (ref) => ref
          )
        );
      const before = digestNow();
      hide(["whatsapp", "voice"]);
      expect(digestNow()).toBe(before);
    } finally {
      await clean();
    }
  });

  test("hiding voice hides its turns, conversations and summaries at fetch, search and read_day", async () => {
    try {
      seed();
      hide(["voice"]);
      const turn = await findTurn(
        "turn:job-1#0",
        { jobId: "job-1", turnIndex: 0 },
        () => {
          throw new Error("a hidden voice store is never opened");
        }
      );
      expect(turn).toEqual({
        found: false,
        why: hiddenRecordWordsOf("turn:job-1#0"),
      });
      const parts = await readDayParts(day);
      if (typeof parts === "string") {
        throw new TypeError(parts);
      }
      expect(parts.summaries).toEqual([]);
      expect(parts.units.map((u) => u.id)).toEqual([chat.id]);
      const found = await search(
        "kitchen",
        { busyMs: 0, from: day, to: day },
        () => []
      );
      expect(String(found)).toContain("(voice: the owner hid it from memory)");
    } finally {
      await clean();
    }
  });

  test("the night after hiding drops nothing: writers' reads and deletions stay raw", async () => {
    const frozen = unit({
      date: day,
      id: "unit_00000000a003",
      key: "conv-frozen",
      title: "Recorded chapter",
    });
    const imported = unit({
      date: day,
      id: "unit_00000000a004",
      key: "export-1",
      source: "chatgpt",
      title: "Imported chat",
    });
    try {
      seed();
      appendJsonl(unitPath, Unit, [frozen, imported]);
      const ids = [talk.id, chat.id, frozen.id, imported.id];
      const before = {
        days: readUnitDays([day]).map((u) => u.id),
        deletions: deletionsNow(),
        raw: readRawUnitsByIds(ids).map((u) => u.id),
      };
      // A frozen voice unit, a stored-only import and a source he turned off, all hidden at once.
      hide(["voice", "chatgpt", "whatsapp"]);
      expect(readUnitDays([day]).map((u) => u.id)).toEqual(before.days);
      expect(readRawUnitsByIds(ids).map((u) => u.id)).toEqual(before.raw);
      expect(deletionsNow()).toEqual(before.deletions);
      expect(before.days).toHaveLength(4);
    } finally {
      await clean();
    }
  });
});

describe("matters", () => {
  const step = (ref: string, channel?: string) => ({
    at: "2030-05-06T10:00:00Z",
    day: "2030-05-06",
    kind: "to_do" as const,
    quote: "q",
    ref,
    text: "t",
    ...(channel === undefined ? {} : { channel }),
  });
  const ids = {
    episodes: new Set(["ep_hidden"]),
    observations: new Set(["obs_hidden"]),
    units: new Set<string>(),
  };
  const isHidden = isStepHiddenOf(["whatsapp"], ids);

  test("a step rests on a hidden source by its channel, its message's source, or its observation or episode", () => {
    expect(isHidden(step("x", "whatsapp"))).toBe(true);
    expect(isHidden(step("msg:whatsapp|m1"))).toBe(true);
    expect(isHidden(step("msg:gmail|m1"))).toBe(false);
    expect(isHidden(step("obs_hidden"))).toBe(true);
    expect(isHidden(step("ep_hidden"))).toBe(true);
    expect(isHidden(step("entry_0123456789ab"))).toBe(false);
  });

  test("a matter keeps its shown steps, and goes when every step is hidden", () => {
    const shown = step("msg:gmail|m2");
    const hiddenStep = step("obs_hidden");
    const view = {
      id: "matter_000000000001",
      newestOpenStep: hiddenStep,
      openSteps: [shown, hiddenStep],
      steps: [shown, hiddenStep],
    };
    const visible = visibleMatterOf(view, isHidden);
    expect(visible?.steps).toEqual([shown]);
    expect(visible?.openSteps).toEqual([shown]);
    expect(visible?.newestOpenStep).toEqual(shown);
    expect(
      visibleMatterOf(
        { ...view, openSteps: [hiddenStep], steps: [hiddenStep] },
        isHidden
      )
    ).toBeUndefined();
    expect(visibleMatterOf(view, () => false)).toBe(view);
  });
});

test("hidden-sources: a recorded conversation or a hidden import opens nothing by id, and opens again when shown", async () => {
  const opened: string[] = [];
  const open = () => {
    opened.push("store");
    throw new Error("the store was read");
  };
  hide(["voice", "chatgpt"]);
  expect(await readFetch("conv-hidden-1", 0, 10, open)).toContain(
    hiddenRecordWordsOf("conv-hidden-1")
  );
  expect(await readFetch("chatgpt:abc", 0, 10, open)).toContain(
    hiddenRecordWordsOf("chatgpt:abc")
  );
  expect(opened).toEqual([]);
  hide([]);
  expect(await readFetch("chatgpt:abc", 0, 10, open)).not.toContain(
    hiddenRecordWordsOf("chatgpt:abc")
  );
});
