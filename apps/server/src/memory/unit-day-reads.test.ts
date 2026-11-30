import { expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { writeWhole } from "../core/files";
import type { SourceEvent } from "../records/source";
import { ownerIn } from "../records/truth";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
  voiceStore,
} from "../sources/store-fixtures";
import { apply } from "../sources/voice-server";
import { ZONES } from "./memory-files";
import { unit } from "./record-fixtures";
import { builtFor } from "./units";
import { readPeople } from "./who";
import { spokenLines } from "./words";
import { noteZones } from "./zones";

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
      turns: facts.map((text) => ({ speakerId: null, text })),
    }),
  });
  try {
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
    const day = unit({ ...bounds, key: "c1", source: "voice" });
    const chapter = {
      ...day,
      id: "unit_111111111111",
      summary: "Frozen chapter",
    };
    const { truth } = await readPeople();
    const lines = await spokenLines(
      [day, chapter],
      () => null,
      truth,
      () => store
    );
    expect(lines.get(day.id)?.map((l) => l.text)).toEqual([
      "First visit",
      "Second visit",
    ]);
    expect(lines.get(chapter.id)?.map((l) => l.text)).toEqual(facts);
  } finally {
    server.close();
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
    const { truth } = await readPeople();
    const built = builtFor(held, () => null, new Map(), ownerIn(truth.people));
    expect(built?.messages.map((m) => m.text)).toEqual([
      "First visit",
      "Second visit",
    ]);
  } finally {
    stub.mockRestore();
    restore();
  }
});
