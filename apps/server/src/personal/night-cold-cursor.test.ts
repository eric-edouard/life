import { expect, spyOn, test } from "bun:test";
import {
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";

import { z } from "zod";

import { clock, DAY } from "../core/clock";
import { appendJsonl } from "../core/jsonl";
import { setSettings, settings } from "../core/settings";
import { communicationStylePath } from "../memory/communication-styles/communication-style-read";
import { communicationStyles } from "../memory/communication-styles/communication-styles";
import { OWNER } from "../memory/identity/read-truth";
import * as closenessModule from "../memory/people/closeness";
import { closeness } from "../memory/people/closeness-writer";
import { readExchangeCounts } from "../memory/people/exchange-counts";
import { writeExchangeCounts } from "../memory/people/exchange-counts-writer";
import { writeMentions } from "../memory/people/mentions-writer";
import * as readPeopleModule from "../memory/people/read-people";
import {
  CLOSENESS,
  CORRECTIONS,
  EXCHANGE_COUNTS,
  MENTIONS,
} from "../memory/store/memory-paths";
import type { AskOnceOptions } from "../models/contract/model-call";
import { Correction } from "../records/correction";
import type { SourceEvent } from "../records/source";
import { periodWorld } from "../test-data/period-world";
import { personaPath, personas } from "./personas";

// The night steps on the changed-periods cursor (`memory/units/changed-periods.ts`): an unchanged night reads no source
// and writes nothing new; a cold cursor over stored outputs re-derives their inputs and calls for nothing.

const REF = "person:test-cold";

const outputsNow = () => ({
  closeness: existsSync(CLOSENESS) ? readFileSync(CLOSENESS, "utf8") : "",
  counts: readExchangeCounts()?.people,
  mentions: existsSync(MENTIONS)
    ? readdirSync(MENTIONS).map((f) => readFileSync(join(MENTIONS, f), "utf8"))
    : [],
  persona: readFileSync(personaPath(REF), "utf8"),
  style: readFileSync(communicationStylePath(REF), "utf8"),
});

test("night-cold-cursor-zero-calls: an unchanged night reads no source; a cold cursor over stored closeness, styles, personas, counts and mentions calls for nothing and changes nothing", async () => {
  const real = await readPeopleModule.readPeople();
  const people = {
    ...real,
    nameOf: (r: string) => (r === REF ? "Test Cold" : real.nameOf(r)),
    resolve: (s: string) => (s === "+7" ? REF : real.resolve(s)),
  };
  const peopleSpy = spyOn(readPeopleModule, "readPeople").mockResolvedValue(
    people
  );
  const pagedSpy = spyOn(closenessModule, "pagedNow").mockResolvedValue(
    new Set([OWNER, REF])
  );
  const models = await import("../models/llm");
  let calls = 0;
  let onCall = (): void => undefined;
  const textCalls: { askOnce: (opts: AskOnceOptions) => Promise<unknown> } =
    models;
  const askSpy = spyOn(textCalls, "askOnce").mockImplementation((opts) => {
    calls += 1;
    onCall();
    const input = z
      .object({
        days: z.array(z.object({ lines: z.array(z.string()) })).optional(),
        people: z.array(z.object({ person: z.string() })).optional(),
      })
      .parse(opts.input);
    if (opts.prompt.includes("closeness")) {
      return Promise.resolve({
        people: (input.people ?? []).map((p) => ({
          person: p.person,
          personal: "regular",
          why: "made up",
          work: "acquaintance",
        })),
      });
    }
    const text =
      input.days?.[0]?.lines[0]?.split(": ").slice(1).join(": ") ?? "";
    return Promise.resolve({
      gist: "Kind.",
      lines: [
        opts.prompt.includes("persona")
          ? { facet: "pattern", quotes: [text], text: "Writes often." }
          : { kind: "chat", quotes: [], text: "Short.", writer: "owner" },
      ],
    });
  });
  const now = clock().getTime();
  const events: SourceEvent[] = Array.from({ length: 20 }, (_, i) => ({
    at: new Date(now - (i + 1) * DAY).toISOString(),
    chat: "+7",
    fromMe: i % 2 === 0,
    id: `cold:${i}`,
    sender: i % 2 === 0 ? "me" : "+7",
    source: "whatsapp",
    text: `a made-up line number ${i}`,
  }));
  const was = settings().personal;
  const night = async (deps: ReturnType<typeof periodWorld>["deps"]) => {
    writeExchangeCounts(people.resolve, deps);
    writeMentions(deps);
    await closeness(deps);
    await communicationStyles({ sentDrafts: () => new Set() }, deps);
    await personas({}, deps);
  };
  try {
    setSettings({ personal: { personas: {} } });
    const warm = periodWorld();
    warm.set(events);
    await night(warm.deps);
    expect(calls).toBeGreaterThan(2);
    const built = outputsNow();
    // An unchanged night: no source read, nothing written.
    const reads = warm.reads.length;
    calls = 0;
    await night(warm.deps);
    expect(warm.reads.length).toBe(reads);
    expect(calls).toBe(0);
    expect(outputsNow()).toEqual(built);
    // A cold cursor (its store gone) over the same sources and the stored outputs, a week on: every input is read
    // again, and equal to what the outputs were made from.
    for (const path of [personaPath(REF), communicationStylePath(REF)]) {
      const o = z
        .record(z.string(), z.unknown())
        .parse(JSON.parse(readFileSync(path, "utf8")));
      writeFileSync(
        path,
        `${JSON.stringify({ ...o, built: new Date(now - 8 * DAY).toISOString() })}\n`
      );
    }
    const aged = outputsNow();
    const cold = periodWorld();
    cold.set(events);
    await night(cold.deps);
    expect(cold.reads.length).toBeGreaterThan(0);
    expect(calls).toBe(0);
    expect(outputsNow()).toEqual(aged);
    // deletion-hides-derived: words deleted while a persona or a style is being read leave neither, even a first one.
    for (const path of [personaPath(REF), communicationStylePath(REF)]) {
      rmSync(path);
    }
    onCall = () => {
      appendJsonl(CORRECTIONS, Correction, [
        {
          at: new Date(clock().getTime() + 1).toISOString(),
          cuts: [],
          kind: "deleted",
          oldHashes: [],
          refs: ["cold:1"],
          said: "0123456789abcdef",
          schemaVersion: 1,
          shown: [],
          withSources: false,
        },
      ]);
    };
    const during = periodWorld();
    during.set(events);
    await communicationStyles({ sentDrafts: () => new Set() }, during.deps);
    await personas({}, during.deps);
    expect(calls).toBeGreaterThan(1);
    expect(existsSync(personaPath(REF))).toBe(false);
    expect(existsSync(communicationStylePath(REF))).toBe(false);
  } finally {
    rmSync(CORRECTIONS, { force: true });
    setSettings({ personal: was ?? null });
    peopleSpy.mockRestore();
    pagedSpy.mockRestore();
    askSpy.mockRestore();
    for (const p of [
      personaPath(REF),
      communicationStylePath(REF),
      CLOSENESS,
      EXCHANGE_COUNTS,
      MENTIONS,
    ]) {
      rmSync(p, { force: true, recursive: true });
    }
  }
});
