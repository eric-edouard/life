import "./only-in-tests";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { MIN } from "../core/clock";
import { shownClipsOf } from "../memory/needs-owner/voice-owner-requests";
import { readConversationSummaryWork } from "../memory/people/conversation-summaries";
import type { NamingInput } from "../memory/people/naming-evidence";
import { readPeople } from "../memory/people/read-people";
import type { People } from "../memory/people/read-people";
import type { Hiding } from "../memory/people/voice-naming";
import {
  readVoiceNamingWork,
  voiceNaming,
} from "../memory/people/voice-naming";
import type { Step } from "../memory/runs/run";
import { stamp } from "../models/llm";
import type { SourceEvent } from "../records/source";
import { apply } from "../voice-server/voice-server-feed";
import { openStore } from "../voice-server/voice-store";
import {
  conversation,
  pageFixture,
  turnFixture,
  voiceServer,
} from "./store-fixtures";
import { voiceDbOf } from "./voice-store-test-db";

export const VOICE_NAMING_V1_LINE = /^\[1\] \S+ V1: remark 1/;
export const VOICE_NAMING_ME_LINE = /^\[0\] \S+ me: /;
export const VOICE_NAMING_NOW = new Date("2026-10-20T10:00:00.000Z");

const SEEN = "2026-10-19T10:00:00.000Z";
const KNOWN: Record<string, string> = {
  "+15550000001": "person:dana",
  Dana: "person:dana",
  dana: "person:dana",
  p1: "person:dana",
};

type Row = Record<string, unknown>;

export interface VoiceNamingSceneOptions {
  before?: boolean;
  /** How many turns c1 holds: 20 (20,000 characters, long), fewer for a short conversation. */
  count?: number;
  id?: string;
  /** How the voice server's summary of c1 heard its voices. */
  kinds?: (job: string) => Row[];
  name?: string;
  others?: number;
  /** Voice's naming queue: its groups. */
  queue?: (job: string) => Row[];
  voices?: (job: string, before: string) => Row[];
}

export async function createVoiceNamingHarness() {
  const dir = await mkdtemp(join(tmpdir(), "voice-naming-"));
  const basePeople = await readPeople();
  const people: People = {
    ...basePeople,
    contacts: [],
    corrections: [],
    inferred: [],
    isOrganization: () => false,
    nameOf: (s: string) => s.replace("person:", ""),
    names: new Map([["person:dana", "Dana"]]),
    refOf: (s: string) => s,
    resolve: (name: string) => KNOWN[name] ?? null,
    truth: { ...basePeople.truth, organizations: [], people: [] },
  };
  let n = 0;
  let server: ReturnType<typeof voiceServer> | undefined;
  let asked: NamingInput[] = [];

  /**
   * A store holding c1 (turns of him, then `others` voices in turn; the first named `name` by the voice server, or nobody), and,
   * with `before`, c0 the day before (the first voice named Dana by the voice server), and a voice server answering `voices` or no such route.
   */
  const sceneOf = (o: VoiceNamingSceneOptions) => {
    const count = o.count ?? 20;
    n += 1;
    const store = join(dir, `store-${n}`);
    const where = join(dir, `trial-${n}`);
    const [job, before] = [`job-${n}`, `job-${n}-0`];
    const every = (o.others ?? 1) + 1;
    const turnsOf = (jobId: string, from: string, length: number, c: string) =>
      Array.from({ length }, (_, t) => ({
        ...turnFixture(
          t,
          new Date(Date.parse(from) + t * MIN).toISOString(),
          t % every === 1 && o.name !== undefined ? (o.id ?? "p1") : null,
          t % every === 1 ? (o.name ?? null) : null,
          c,
          t % every === 0
        ),
        jobId,
      }));
    const turns = turnsOf(job, "2026-10-10T10:00:00.000Z", count, "c1");
    const earlier =
      o.before === true
        ? turnsOf(before, "2026-10-09T10:00:00.000Z", 6, "c0")
        : [];
    const transcript = (length: number) => () => ({
      turns: Array.from({ length }, (_, t) => ({
        speakerId: `speaker_${t % every}`,
        text: `remark ${t} ${"w".repeat(1000)}`,
      })),
    });
    server?.close();
    server = voiceServer({
      "/conversations/c0": () => ({ latestRun: null }),
      "/conversations/c1": () => ({
        latestRun: o.kinds
          ? { result: { speakerIdentities: o.kinds(job) } }
          : null,
      }),
      [`/transcription-jobs/${before}/transcript`]: transcript(6),
      [`/transcription-jobs/${job}/transcript`]: transcript(count),
      "/naming-queue": () => o.queue?.(job) ?? [],
      ...(o.voices
        ? { "/speakers/voices": () => o.voices?.(job, before) }
        : {}),
    });
    const open = () => openStore(store);
    const s = open();
    // These are new arrivals to a caught-up feed, not a historical replay.
    voiceDbOf(s).run("update feed_state set refolding = 0 where id = 1");
    apply(
      s,
      pageFixture({
        conversations: [
          conversation("c1"),
          ...(o.before === true
            ? [
                conversation("c0", {
                  endAt: "2026-10-09T10:10:00.000Z",
                  startAt: "2026-10-09T10:00:00.000Z",
                }),
              ]
            : []),
        ],
        turns: [...earlier, ...turns],
      }),
      SEEN
    );
    s.close();
    return { job, open, where };
  };

  type Scene = ReturnType<typeof sceneOf>;

  const row = (job: string, o: Row = {}) => ({
    basis: null,
    jobId: job,
    likeness: [],
    mixed: false,
    personId: null,
    speakerLabel: "speaker_1",
    status: null,
    ...o,
  });

  const isNamingInput = (value: unknown): value is NamingInput =>
    typeof value === "object" &&
    value !== null &&
    "lines" in value &&
    "people" in value &&
    "voices" in value;

  const stepOf = (reply: (i: NamingInput) => unknown): Step => ({
    ask: (o) => {
      if (!isNamingInput(o.input)) {
        throw new Error("expected NamingInput");
      }
      asked.push(o.input);
      return Promise.resolve(reply(o.input));
    },
    attempt: async <T>(work: () => Promise<T>): Promise<T | undefined> => {
      try {
        return await work();
      } catch {
        return undefined;
      }
    },
    dir: join(dir, "run"),
    end: <C extends Record<string, unknown>>(counts: C) => ({
      calls: 0,
      failed: 0,
      model: "codex/test",
      ms: 0,
      run: "r1",
      ...counts,
    }),
    error: () => undefined,
    keeps: () => false,
    llm: { engine: "codex", model: "test" },
    madeBy: (prompt: string) =>
      stamp({ engine: "codex", model: "test" }, prompt, "r1"),
    now: VOICE_NAMING_NOW,
    run: "r1",
    stats: { calls: 0, failed: 0 },
    today: "2026-10-20",
  });

  /** The voice naming's work over `found`, as the step's edges read it (`shownClipsOf`). */
  const namingWorkOf = (
    found: Parameters<typeof readVoiceNamingWork>[0],
    s: Scene,
    o: { again?: boolean; chats?: SourceEvent[]; hiding?: Hiding } = {}
  ) =>
    readVoiceNamingWork(found, people, { shownClipsOf, ...o }, s.where, s.open);

  const workOf = async (
    s: Scene,
    chats?: SourceEvent[],
    o?: { again?: boolean; hiding?: Hiding }
  ) => {
    const found = await readConversationSummaryWork(
      VOICE_NAMING_NOW,
      people,
      {},
      s.where,
      s.open
    );
    return await namingWorkOf(found, s, { chats, ...o });
  };

  const run = async (s: Scene, reply: (i: NamingInput) => unknown) => {
    asked = [];
    const work = await workOf(s);
    const done = await voiceNaming(work, 40, s.where, stepOf(reply));
    return { done: { calls: done.calls, stored: done.stored }, work };
  };

  return {
    cleanup: async () => {
      server?.close();
      await rm(dir, { force: true, recursive: true });
    },
    get asked() {
      return asked;
    },
    namingWorkOf,
    people,
    replaceServer: (routes: Parameters<typeof voiceServer>[0]) => {
      server?.close();
      server = voiceServer(routes);
    },
    resetAsked: () => {
      asked = [];
    },
    row,
    run,
    sceneOf,
    stepOf,
    workOf,
  };
}
