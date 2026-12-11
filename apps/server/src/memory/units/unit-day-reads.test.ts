import { expect, spyOn, test } from "bun:test";
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { writeWhole } from "../../core/files";
import { appendJsonl } from "../../core/jsonl";
import type { SourceEvent } from "../../records/source";
import { Unit } from "../../records/unit";
import { apply } from "../../sources/voice-server/voice-server-feed";
import { unit } from "../../test-data/record-fixtures";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../../test-data/store-fixtures";
import { readPeople } from "../people/read-people";
import { readFetch } from "../reads/words";
import { UNITS, ZONES } from "../store/memory-paths";
import { noteZones } from "../time/note-zones";
import { readBuiltFor } from "./build-units";
import { spokenLines } from "./unit-words";

const date = "2030-04-02";
const at = (clock: string) => `${date}T${clock}.000Z`;
const instants = [at("00:59:20"), at("00:59:40"), at("01:00:05")];
const facts = ["First visit", "Gap on the previous date", "Second visit"];
function repeatedDate() {
  const saved = readFileSync(ZONES);
  noteZones([
    { from: "2030-04-01T00:00:00.000Z", tz: "UTC" },
    { from: at("00:59:30"), tz: "Etc/GMT+1" },
  ]);
  return () => writeWhole(ZONES, saved);
}

const bounds = { date, end: at("01:00:20"), start: at("00:59:20") };

test("conversation-day rereads omit the repeated-date gap while frozen chapters retain their span", async () => {
  const restore = repeatedDate();
  const server = voiceServer({
    "/transcription-jobs/job-1/transcript": () => ({
      turns: facts.map((text, i) => ({
        captureTiming: { at: instants[i], text, words: [[0, 0, text.length]] },
        speakerId: null,
        text,
      })),
    }),
  });
  const unitPath = join(UNITS, `${date}.jsonl`);
  const open = () => {
    const store = voiceStore();
    apply(
      store,
      pageFixture({
        conversations: [
          conversation("c1", { endAt: bounds.end, startAt: bounds.start }),
        ],
        turns: instants.map((time, i) => turnFixture(i, time, null, null)),
      })
    );
    return store;
  };
  try {
    const day = unit({
      ...bounds,
      id: "unit_0000000000aa",
      key: "c1",
      source: "voice",
    });
    const chapter = {
      ...day,
      id: "unit_111111111111",
      summary: "Frozen chapter",
    };
    const { truth } = await readPeople();
    const lines = await spokenLines([day, chapter], () => null, truth, open);
    expect(lines.get(day.id)?.map((l) => l.text)).toEqual([
      "First visit",
      "Second visit",
    ]);
    expect(lines.get(chapter.id)?.map((l) => l.text)).toEqual(facts);
    appendJsonl(unitPath, Unit, [day, chapter]);
    const fetch = (id: string, from?: string) =>
      readFetch(id, undefined, 20, open, { at: from });
    expect(await fetch(day.id)).not.toContain("Gap on the previous date");
    const cut = await fetch(day.id, day.start);
    expect(cut).toContain("First visit");
    expect(cut).toContain("Second visit");
    expect(cut).not.toContain("Gap on the previous date");
    expect(await fetch(chapter.id, chapter.start)).toContain(
      "Gap on the previous date"
    );
  } finally {
    server.close();
    rmSync(unitPath, { force: true });
    restore();
  }
});

test("a written unit's original range never rereads another date's messages", async () => {
  const restore = repeatedDate();
  const held = unit({ ...bounds, key: "room", source: "line" });
  const rows = instants.map(
    (time, i): SourceEvent => ({
      at: time,
      chat: "room",
      fromMe: true,
      id: String(i),
      sender: "owner",
      source: "line",
      text: facts[i] as string,
    })
  );
  const sources = await import("./sources");
  const source = sources.sourceOf("line");
  const stub = spyOn(sources, "sourceOf").mockReturnValue({
    ...source,
    kind: "chat",
    read: () => rows,
  });
  try {
    const built = readBuiltFor(held, () => null);
    expect(built?.messages.map((m) => m.text)).toEqual([
      "First visit",
      "Second visit",
    ]);
  } finally {
    stub.mockRestore();
    restore();
  }
});

test("a Mail unit of an account Gmail now reads is read again from Gmail's copy, by its Message-ID, whatever second Gmail stamped it", async () => {
  const day = "2030-04-03";
  const held = unit({
    date: day,
    end: `${day}T08:38:17.000Z`,
    key: "mail:352144",
    refs: ["mail:valuation/1@example.com"],
    source: "mail",
    start: `${day}T08:38:17.000Z`,
  });
  // Gmail dates a mail by its own clock, seconds off Mail's (case parity-notary-fetch).
  const mail = (id: string, text: string): SourceEvent => ({
    at: `${day}T08:38:11.000Z`,
    chat: "th-1",
    fromMe: false,
    id,
    sender: "ana@example.com",
    source: "gmail",
    text,
  });
  const sources = await import("./sources");
  const real = sources.sourceOf;
  const reads: Record<string, SourceEvent[]> = {
    gmail: [
      mail("gmail:th-1/valuation/1@example.com", "Valuation attached"),
      mail("gmail:th-1/other@example.com", "Another mail that day"),
    ],
    mail: [],
  };
  const stub = spyOn(sources, "sourceOf").mockImplementation((name) => ({
    ...real(name),
    kind: "mail",
    read: (since: Date, before?: Date) =>
      (reads[name] ?? []).filter(
        (e) =>
          Date.parse(e.at) >= since.getTime() &&
          Date.parse(e.at) < (before?.getTime() ?? Number.POSITIVE_INFINITY)
      ),
  }));
  const on = spyOn(sources, "otherMailReadersOf").mockImplementation(
    () => [sources.sourceOf("gmail")] as never
  );
  try {
    expect(readBuiltFor(held, () => null)?.messages.map((m) => m.text)).toEqual(
      ["Valuation attached"]
    );
  } finally {
    stub.mockRestore();
    on.mockRestore();
  }
});
