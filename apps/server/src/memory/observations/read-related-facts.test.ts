import { expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { readSettings, setSettings } from "../../core/settings";
import type { Observation } from "../../records/observation";
import { madeBy, unit, verdict } from "../../test-data/record-fixtures";
import { loadTruth } from "../identity/read-truth";
import { reindex } from "../search/index-writer";
import {
  CORRECTIONS,
  EXTRACTED,
  INDEX,
  MEMORY,
  OBSERVATIONS,
  SUPERSESSIONS,
  UNITS,
} from "../store/memory-paths";
import { gather } from "../units/gather";
import { appendVerdicts } from "../units/record-verdicts";
import { extract } from "./extract";

const line = (x: object) => `${JSON.stringify(x)}\n`;

// A booking's second mail said only "Dear Mr. Example": the fact naming its passenger was filed under a person that mail never names, so it was not shown and the flight was read as the owner's (23 Dec 2026).
test("second-booking-mail-read-as-his: a call is shown the earlier facts its own words match, whoever they are about, and none deleted, outdated, replaced or later", async () => {
  const { sources } = readSettings();
  const first = unit({
    date: "2031-07-01",
    id: "unit_00000000fa01",
    people: ["unknown:booking@air.example"],
  });
  const later = unit({
    date: "2031-07-20",
    id: "unit_00000000fa02",
    people: ["unknown:booking@air.example"],
  });
  const fact = (id: string, text: string, u = first) =>
    ({
      about: "person:test-ana",
      area: null,
      at: `${u.date}T10:00:00.000Z`,
      confidence: 0.9,
      date: u.date,
      id,
      importance: 2,
      madeBy: { ...madeBy, unitHash: u.hash },
      modality: "plan",
      quote: text,
      schemaVersion: 1,
      source: { channel: "gmail", ref: `gmail:${id}` },
      speaker: "unknown:booking@air.example",
      subjects: ["person:test-ana"],
      text,
      type: "choice",
      tz: "Europe/Paris",
      unit: u.id,
      validFrom: null,
      validTo: null,
      when: null,
    }) satisfies Observation;
  const booking = fact("obs_00000000fa01", "Ana's flight is booked: QX7T2M.");
  const deleted = fact("obs_00000000fa02", "QX7T2M was paid in cash.");
  const replaced = fact("obs_00000000fa03", "Ana may cancel QX7T2M.");
  const unrelated = fact("obs_00000000fa04", "Ana likes pears.");
  const after = fact("obs_00000000fa05", "QX7T2M has landed.", later);
  const outdated = fact("obs_00000000fa06", "QX7T2M is on a waiting list.");
  const text = "Dear Mr. Example, your booking QX7T2M departs at 06:00.";
  const mail = unit({
    date: "2031-07-09",
    id: "unit_00000000fa09",
    people: ["unknown:service@air.example"],
    source: "gmail",
  });
  const llm = await import("../../models/llm");
  const shown: string[] = [];
  const ask = spyOn(llm, "askOnce").mockImplementation((o: object) => {
    shown.push(JSON.stringify("input" in o ? o.input : undefined));
    return Promise.resolve("{}");
  });
  try {
    setSettings({ sources: [] });
    mkdirSync(UNITS, { recursive: true });
    mkdirSync(OBSERVATIONS, { recursive: true });
    for (const u of [first, later]) {
      writeFileSync(join(UNITS, `${u.date}.jsonl`), line(u));
    }
    writeFileSync(
      join(OBSERVATIONS, "2031-07.jsonl"),
      [booking, deleted, replaced, unrelated, after, outdated]
        .map(line)
        .join("")
    );
    writeFileSync(
      EXTRACTED,
      [first, later]
        .map((u) =>
          line({
            at: `${u.date}T23:00:00.000Z`,
            observations: 1,
            prompt: madeBy.prompt,
            run: madeBy.run,
            schemaVersion: 1,
            unit: u.id,
            unitHash: u.hash,
          })
        )
        .join("")
    );
    writeFileSync(
      SUPERSESSIONS,
      line({
        at: "2031-07-02T10:00:00.000Z",
        by: booking.id,
        madeBy,
        observation: replaced.id,
        schemaVersion: 1,
        validTo: "2031-07-02",
        why: "Kept.",
      })
    );
    await reindex();
    // After the index was built: a deletion and his word that one is over hold at once, before any rebuild.
    writeFileSync(
      CORRECTIONS,
      line({
        at: "2031-07-09T00:00:00.000Z",
        kind: "outdated",
        note: "It is confirmed.",
        observations: [outdated.id],
        schemaVersion: 1,
      }) +
        line({
          at: "2031-07-09T00:00:00.000Z",
          cuts: [],
          kind: "deleted",
          oldHashes: [],
          refs: [deleted.id],
          said: "remove it",
          schemaVersion: 1,
          shown: [],
          withSources: false,
        })
    );
    appendVerdicts([verdict(mail)]);
    const built = {
      messages: [
        { at: mail.start, fromMe: false, id: "m1", sender: "Air", text },
      ],
      text,
      unit: mail,
    };
    const window = { from: "2031-07-09", to: "2031-07-09" };
    await extract(
      {
        ...(await gather(
          window,
          { resolve: () => null, truth: await loadTruth() },
          { files: false }
        )),
        built: [built],
      },
      { endStepsOnRecords: () => [], mattersSince: () => [] }
    );
    expect(shown).toHaveLength(1);
    expect(shown[0]?.match(/obs_\w+/gu)).toEqual([booking.id]);
  } finally {
    ask.mockRestore();
    setSettings({ sources });
    for (const f of [
      UNITS,
      OBSERVATIONS,
      EXTRACTED,
      SUPERSESSIONS,
      CORRECTIONS,
      INDEX,
      join(MEMORY, "verdicts.jsonl"),
    ]) {
      rmSync(f, { force: true, recursive: true });
    }
  }
});
