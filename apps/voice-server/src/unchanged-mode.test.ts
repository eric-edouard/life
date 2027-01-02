// The baseline of recordings kept whole: everyone's voice, audio and words (docs/plans/2026-12-28-recording-privacy.md, D01).
// One made-up day goes through the server's real doors, once per way of transcribing, and all it leaves is compared with
// fixtures/unchanged-mode.json: archive rows, feed, stored audio, the export, and every call to an outside service in order.
// A change here is a change for an owner who chose nothing. Rewrite with WRITE_BASELINE=1 only for a change meant for him.
import {
  afterAll,
  afterEach,
  expect,
  setSystemTime,
  test,
  spyOn,
} from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { RelayPush } from "@life/push-relay/push";
import { sha256Hex } from "@life/server/src/core/hash";
import type { Db } from "@voice/db";
import {
  alertPushToken,
  ownerVoice,
  people,
  recordingChoices,
  voiceClips,
} from "@voice/db/schema";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  fakeMai,
  fakeModel,
  fakeSpeechService,
  maiThai,
  OWNER_TOKEN,
  spokenTurn,
  spokenWord,
  testConfig,
  testDb,
} from "../test-support/testing";
import { createApp } from "./app";
import { exportArchive } from "./backup/export";
import { pendantOggOpus } from "./cut/audio";
import { services } from "./services";
import { diskAudioStore } from "./store/audio/audio-store";
import { loadRecordingChoices } from "./store/audio/recording-choices";
import { loadSwitches, setSwitches } from "./store/housekeeping/switches";
import { withHeldAudio } from "./store/jobs/holding-sweep";
import { vadWorker } from "./thin-phone/index";
import { ARCHIVE_COPY_WORKER_URL, VAD_WORKER_URL } from "./worker-urls";

const FIXTURE = join(import.meta.dir, "../fixtures/unchanged-mode.json");
const PAGES = join(import.meta.dir, "../../../fixtures/pages/omi.bin");
const PENDANT = "pendant-1";
const IMPORT = "import:recorder";
const THIN_PHONE = "android-omi-0a1b2c3d4e5f";
const DAY = Date.parse("2026-10-12T10:00:00Z");
const MINUTE = 60_000;
const OWNER = "00000000-0000-4000-8000-000000000001";
const CLARA = "00000000-0000-4000-8000-000000000002";
// A voice is one axis of the embedding space, so nobody sounds like anybody else.
const VOICES = { clara: 1, owner: 0, someone: 2, someoneElse: 3 } as const;
type Voice = keyof typeof VOICES;
const axis = (voice: Voice) =>
  Array.from({ length: 192 }, (_, i) => (i === VOICES[voice] ? 1 : 0));

interface Talk {
  at: number;
  page: number;
  seconds: number;
  /** The Pendant when left out. */
  source?: string;
  // Who speaks, from and to in seconds, in which language.
  turns: [Voice, number, number, "en" | "fr" | "th"][];
}
// The owner with someone he names after it, some of it in Thai: `hybrid` sends that turn alone.
const KNOWN: Talk = {
  at: 0,
  page: 1,
  seconds: 40,
  turns: [
    ["owner", 0, 12, "en"],
    ["clara", 12, 24, "th"],
    ["owner", 24, 40, "fr"],
  ],
};
// Two people the owner never talks to.
const STRANGERS: Talk = {
  at: 20,
  page: 100,
  seconds: 30,
  turns: [
    ["someone", 0, 15, "en"],
    ["someoneElse", 15, 30, "en"],
  ],
};
// The owner with a stranger; a wake is marked in it.
const WAKE: Talk = {
  at: 40,
  page: 200,
  seconds: 30,
  turns: [
    ["owner", 0, 15, "en"],
    ["someone", 15, 30, "en"],
  ],
};
// A quiet range lies over it.
const QUIET: Talk = {
  at: 60,
  page: 300,
  seconds: 20,
  turns: [["owner", 0, 20, "en"]],
};
// Recorded before WAKE, uploaded after everything.
const LATE: Talk = {
  at: 30,
  page: 150,
  seconds: 20,
  turns: [["clara", 0, 20, "en"]],
};
// A recording brought in from elsewhere, not a Pendant's.
const IMPORTED: Talk = {
  at: 80,
  page: 400,
  seconds: 20,
  source: IMPORT,
  turns: [["someone", 0, 20, "en"]],
};
// The thin phone's pages: what their speech is heard as.
const THIN: Talk = { ...STRANGERS, page: 0, seconds: 13 };

const audioOf = ({ page, seconds }: Talk) =>
  pendantOggOpus(
    Array.from(
      { length: seconds * 50 },
      (_, i) =>
        new Uint8Array([8, i % 256, Math.floor(i / 256), Math.floor(page / 10)])
    ),
    seconds * 1000
  );

// One word a second, each with its place in the talk, so a turn is long enough to know its voice by.
const wordsOf = ({ page, turns }: Talk) =>
  turns.flatMap(([voice, from, to]) =>
    Array.from({ length: to - from }, (_, i) =>
      spokenWord(from + i + 0.5, `${voice}-${page}-${from + i}`)
    )
  );
const maiAnswer = (talk: Talk) => ({
  language: "eng",
  text: wordsOf(talk)
    .map(({ text }) => text)
    .join(" "),
  usage: { cost: 0.001, seconds: talk.seconds },
  words: wordsOf(talk).map(({ end, start, text }) => ({
    end,
    speaker: talk.turns.findIndex(([, a, b]) => start >= a && start < b),
    start,
    word: text,
  })),
});
// Where a talk was heard, as the phone's timeline tells it.
const spanOf = ({ at, page, seconds }: Talk) => {
  const [startAt, endAt] = [0, seconds].map((s) =>
    new Date(DAY + at * MINUTE + s * 1000).toISOString()
  );
  return {
    audible: [[startAt, endAt]],
    breaks: [],
    endAt,
    firstPage: page,
    pauses: [],
    speech: [[startAt, endAt]],
    startAt,
    unanalyzed: [],
  };
};

interface Mode {
  failsInCloud?: boolean;
  recognizes?: boolean;
  transcriber: "hybrid" | "local" | "mai";
}
const MODES: [string, Mode][] = [
  ["local", { transcriber: "local" }],
  ["hybrid", { transcriber: "hybrid" }],
  ["mai", { transcriber: "mai" }],
  ["local, no recognition", { recognizes: false, transcriber: "local" }],
  ["mai, failing", { failsInCloud: true, transcriber: "mai" }],
];

const UUID =
  /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g;
const LONG = 300;
const digest = (kind: string, value: string | Uint8Array) =>
  `${kind} ${sha256Hex(value).slice(0, 16)}`;

// The people by role; each job and fragment by its first page, which no run changes.
function namesOf(db: Db) {
  const names = new Map([
    [OWNER, "owner"],
    [CLARA, "clara"],
  ]);
  for (const { id, name } of db.all<{ id: string; name: string }>(sql`
    select id, 'job ' || source_id || ' ' || first_page as name from transcription_jobs
    union all select id, 'fragment ' || source_id || ' ' || first_page from speech_fragments`)) {
    names.set(id, name);
  }
  return names;
}

// Other random ids become their order of appearance, long values their hash.
function normalizer(ids: Map<string, string>) {
  const named = (id: string) => {
    const name = ids.get(id) ?? `id${ids.size}`;
    ids.set(id, name);
    return name;
  };
  const plain = (value: unknown): unknown => {
    if (value instanceof Uint8Array) {
      return digest("bytes", value);
    }
    if (typeof value === "string") {
      const text = value.replaceAll(UUID, named);
      return text.length > LONG ? digest("text", text) : text;
    }
    if (Array.isArray(value)) {
      return value.length > 100 && value.every((v) => typeof v === "number")
        ? digest("numbers", JSON.stringify(value))
        : value.map(plain);
    }
    if (typeof value === "object" && value !== null) {
      return Object.fromEntries(
        Object.entries(value)
          .toSorted(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, v]) => [key, plain(v)])
      );
    }
    return value;
  };
  return plain;
}

// zstd's magic number: a transcript's JSON, read back since a compressor's bytes are its own affair.
const isCompressed = (value: unknown): value is Uint8Array =>
  value instanceof Uint8Array && value[0] === 0x28 && value[1] === 0xb5;
const readValue = (value: unknown): unknown =>
  isCompressed(value) ? digest("json", Bun.zstdDecompressSync(value)) : value;

// Rows in an order random ids play no part in.
const byContent = (rows: unknown[], names: Map<string, string>) =>
  rows
    .map(
      (row) =>
        [
          JSON.stringify(row).replaceAll(UUID, (id) => names.get(id) ?? "id"),
          row,
        ] as const
    )
    .toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, row]) => row);

// Every row as written, a thin phone's hundreds of pages as one hash. `events` and `diagnostics` keep their names alone, for they time the work, and the change log
// loses its seq, which goes on from one run to the next. An empty column is left out, so a new one changes nothing.
function rowsOf(db: Db, names: Map<string, string>) {
  const tables = db.all<{ name: string }>(
    sql`select name from sqlite_master where type = 'table' and name not like 'sqlite_%'
      and name not like '__drizzle%' and name not like 'search_text%' order by name`
  );
  return tables.flatMap(({ name }): [string, unknown[]][] => {
    const rows = db.all<Record<string, unknown>>(
      sql.raw(`select * from "${name}"`)
    );
    if (rows.length === 0) {
      return [];
    }
    if (name === "events" || name === "diagnostics") {
      return [[name, rows.map((r) => String(r.name ?? r.kind)).toSorted()]];
    }
    if (name === "raw_pages") {
      return [[name, [rows.length, digest("rows", JSON.stringify(rows))]]];
    }
    return [
      [
        name,
        byContent(
          rows.map((row) =>
            Object.fromEntries(
              Object.entries(row)
                .filter(
                  ([key, value]) =>
                    value !== null && !(name === "change_log" && key === "seq")
                )
                .map(([key, value]) => [
                  key,
                  // A hash over random job ids, and real time: that they are set is all that can be compared.
                  key === "turns_fp" || key === "latency_ms"
                    ? "set"
                    : readValue(value),
                ])
            )
          ),
          names
        ),
      ],
    ];
  });
}

const Manifest = z.object({
  counts: z.record(z.string(), z.number()),
  files: z.record(z.string(), z.object({ sha256: z.string() })),
});

const env = testDb();
const cloud = fakeMai();
const speech = fakeSpeechService();
afterAll(async () => {
  env.drop();
  await cloud.server.stop(true);
  await speech.server.stop(true);
});
afterEach(() => {
  setSystemTime();
});

const at = (minute: number) => new Date(DAY + minute * MINUTE);

/** The services with every way out of the computer recorded in `outside`, in order. */
function living(mode: Mode, audioDir: string) {
  const { db } = env;
  const outside: unknown[] = [];
  const now = { talk: KNOWN };
  cloud.respond = ({ body, method, path }) => {
    outside.push({ body, method, path, to: "cloud" });
    if (mode.failsInCloud === true) {
      return new Response("unavailable", { status: 503 });
    }
    return mode.transcriber === "hybrid"
      ? maiThai()
      : Response.json(maiAnswer(now.talk));
  };
  speech.onSent = (path, headers, audio) => {
    outside.push({
      audio: digest("bytes", audio),
      headers: Object.fromEntries(
        [...headers].filter(
          ([name]) => name.startsWith("x-") && name !== "x-identity-secret"
        )
      ),
      path,
      to: "speech service",
    });
  };
  speech.meanwhile = () => {
    const { seconds, turns } = now.talk;
    speech.heard = {
      durationSeconds: seconds,
      models: {},
      turns: turns.map(([voice, from, to, language]) => ({
        ...spokenTurn(from, to, language),
        speaker: String(VOICES[voice]),
      })),
      words: wordsOf(now.talk),
    };
  };
  speech.cut = ([from, to]) => {
    const [voice] = now.talk.turns.find(
      ([, a, b]) => from >= a && from < b
    ) ?? ["owner" as const];
    return { durationSeconds: to - from, embedding: axis(voice) };
  };
  const model = fakeModel((call) => {
    outside.push({ to: "model", user: call.user });
    return { speakers: [] };
  });
  const vad = vadWorker(VAD_WORKER_URL);
  const s = services(
    testConfig(`http://localhost:${cloud.server.port}`, {
      IDENTITY_RECOGNITION: mode.recognizes === false ? "off" : undefined,
      IDENTITY_SECRET: "speech-test-secret",
      IDENTITY_URL: `http://localhost:${speech.server.port}`,
      LIFE_CLOUD_SPEECH_SCOPE:
        mode.transcriber === "local" ? undefined : mode.transcriber,
    }),
    db,
    {
      apns: (_token: string, push: RelayPush) => {
        outside.push({ push, to: "push" });
        return Promise.resolve({ body: "", status: 200 });
      },
      audio: withHeldAudio(db, diskAudioStore(audioDir)),
      intelligence: model,
      search: null,
      vad,
    }
  );
  return { app: createApp(s), now, outside, s, vad };
}

/** What the day's phones and the owner do, in his order; the server's rounds run one at a time so each run is alike. */
async function liveTheDay(
  mode: Mode,
  dir: string,
  dayAfter?: (
    left: ReturnType<typeof living> & { dir: string }
  ) => Promise<void>
): Promise<unknown> {
  const audioDir = join(dir, "audio");
  const lived = living(mode, audioDir);
  const { app, now, outside, s, vad } = lived;
  const { db } = env;
  const answers: unknown[] = [];
  const ask = async (method: string, path: string, body?: object) => {
    const isForm = body instanceof FormData;
    const res = await app.request(path, {
      body: isForm ? body : body === undefined ? null : JSON.stringify(body),
      headers: {
        Authorization: `Bearer ${OWNER_TOKEN}`,
        ...(!isForm && { "Content-Type": "application/json" }),
      },
      method,
    });
    const answer: unknown = await res.json();
    expect([path, res.status, answer]).toEqual([path, 200, answer]);
    answers.push({ answer, method, path });
    return answer;
  };
  const upload = async (talk: Talk) => {
    now.talk = talk;
    const start = DAY + talk.at * MINUTE;
    const bytes = audioOf(talk);
    const form = new FormData();
    form.append("audio", new File([bytes], "a.ogg"));
    form.append(
      "metadata",
      JSON.stringify({
        audioSha256: sha256Hex(bytes),
        durationSeconds: talk.seconds,
        map: {
          segments: [[start, start + talk.seconds * 1000]],
          separatorMs: 0,
        },
        pages: [[talk.page, talk.page + 9]],
      })
    );
    await ask(
      "PUT",
      `/sources/${talk.source ?? PENDANT}/speech/${talk.page}`,
      form
    );
  };
  const round = async (heard?: number, ...talks: Talk[]) => {
    if (heard !== undefined) {
      setSystemTime(at(heard));
      const instant = at(heard).toISOString();
      await ask("PUT", `/sources/${talks[0]?.source ?? PENDANT}/timeline`, {
        heardThrough: instant,
        sentThrough: instant,
        spans: talks.map(spanOf),
      });
    }
    await s.held.pass();
    await s.worker.work();
    await s.excerpts.pending();
    await s.rolling.drain();
    await s.letGoOfHeardAudio();
  };

  try {
    await upload(KNOWN);
    await round(10, KNOWN);
    const [turn] = db.all<{ id: string; label: string }>(
      sql`select job_id as id, speaker_label as label from turns where turn_index = 1`
    );
    if (turn) {
      await ask("PUT", `/transcripts/${turn.id}/speakers/${turn.label}`, {
        target: { kind: "person", personId: CLARA },
      });
    }

    await upload(STRANGERS);
    await round(25, STRANGERS);

    setSystemTime(at(41));
    const wakeAt = DAY + WAKE.at * MINUTE + 2000;
    await ask("POST", `/sources/${PENDANT}/wakes`, {
      end: new Date(wakeAt + 1000).toISOString(),
      hasActivity: true,
      start: new Date(wakeAt).toISOString(),
    });
    await upload(WAKE);
    await round(45, WAKE);

    setSystemTime(at(65));
    await ask("POST", "/quiet-ranges", {
      endedAt: at(61).toISOString(),
      id: "00000000-0000-4000-8000-0000000000aa",
      source: "playback",
      startedAt: at(59).toISOString(),
    });
    await upload(QUIET);
    // The first talk again: answered as before, kept once.
    await upload(KNOWN);
    await upload(LATE);
    await round(70, QUIET, LATE);

    setSystemTime(at(85));
    await upload(IMPORTED);
    await round(90, IMPORTED);

    const pages = await Bun.file(PAGES).bytes();
    const form = new FormData();
    form.append("pages", new File([pages], "pages.bin"));
    form.append(
      "metadata",
      JSON.stringify({
        codec: "omi",
        pages: Array.from({ length: pages.length / 444 }, (_, index) => ({
          index,
          length: 444,
        })),
        sha256: sha256Hex(pages),
      })
    );
    now.talk = THIN;
    await ask("PUT", `/sources/${THIN_PHONE}/pages/0`, form);
    setSystemTime(at(100));
    await s.pages.run();
    await round();

    await dayAfter?.({ ...lived, dir });
    const { cursor: _, ...feed } = z
      .looseObject({ cursor: z.string() })
      .parse(await ask("GET", "/changes"));
    answers.pop();
    const out = join(dir, "export");
    await exportArchive(db, audioDir, out, ARCHIVE_COPY_WORKER_URL);
    const manifest = Manifest.parse(
      await Bun.file(join(out, "manifest.json")).json()
    );
    const names = namesOf(db);
    const day = {
      answers,
      exported: Object.entries(manifest.files)
        .filter(([path]) => path !== "archive.sqlite")
        .map(([path, file]) => `${path} ${file.sha256.slice(0, 16)}`)
        .toSorted(),
      exportedRows: Object.fromEntries(
        Object.entries(manifest.counts).filter(
          ([table, n]) => n > 0 && !table.startsWith("__drizzle")
        )
      ),
      feed: Object.fromEntries(
        Object.entries(feed).map(([key, value]) => [
          key,
          Array.isArray(value) ? byContent(value, names) : value,
        ])
      ),
      outside,
      rows: Object.fromEntries(rowsOf(db, names)),
    };
    // Through JSON, as the fixture is.
    return JSON.parse(JSON.stringify(normalizer(names)(day)));
  } finally {
    await s.held.stop();
    await s.worker.stop();
    vad.stop();
  }
}

async function dayUnder(
  mode: Mode,
  choice?: Pick<typeof recordingChoices.$inferInsert, "audio" | "voices">,
  dayAfter?: Parameters<typeof liveTheDay>[2]
): Promise<unknown> {
  env.reset();
  if (choice) {
    env.db
      .insert(recordingChoices)
      .values({ ...choice, at: at(-60), revision: 1 })
      .run();
  }
  loadRecordingChoices(env.db);
  loadSwitches(env.db);
  setSystemTime(at(0));
  setSwitches(env.db, { ai: true, transcriber: mode.transcriber });
  env.db
    .insert(people)
    .values([
      { id: OWNER, isOwner: true, name: "Sam" },
      { id: CLARA, name: "Clara" },
    ])
    .run();
  env.db
    .insert(ownerVoice)
    .values({
      durationSeconds: 20,
      embedding: axis("owner"),
      modelId: "test/ecapa",
      modelRevision: "r1",
      personId: OWNER,
    })
    .run();
  env.db.insert(alertPushToken).values({ pushToken: "test-phone" }).run();
  const dir = await mkdtemp(join(tmpdir(), "voice-baseline-"));
  // How long a call took is this computer's affair.
  const stopwatch = spyOn(performance, "now").mockReturnValue(0);
  try {
    return await liveTheDay(mode, dir, dayAfter);
  } finally {
    stopwatch.mockRestore();
    await rm(dir, { force: true, recursive: true });
  }
}

test.each(MODES)(
  "an owner who chose nothing keeps everything as before: %s",
  async (name, mode) => {
    const day = await dayUnder(mode);
    const file = Bun.file(FIXTURE);
    const stored = z
      .record(z.string(), z.unknown())
      .parse((await file.exists()) ? await file.json() : {});
    if (process.env.WRITE_BASELINE === "1") {
      await Bun.write(
        file,
        `${JSON.stringify({ ...stored, [name]: day }, null, 1)}\n`
      );
      return;
    }
    expect(day).toEqual(stored[name]);
  },
  // A whole day each: on a busy computer, slow is not different.
  60_000
);

// Everything one way of keeping less must leave nothing of, wherever it is written or sent: rows read back whole, files byte by byte.
async function leftBehind(dir: string, outside: unknown[]) {
  const rows = env.db
    .all<{ name: string }>(
      sql`select name from sqlite_master where type = 'table'`
    )
    .flatMap(({ name }) =>
      env.db.all<Record<string, unknown>>(sql.raw(`select * from "${name}"`))
    )
    .flatMap((row) => Object.values(row))
    .map((value) =>
      isCompressed(value) ? Bun.zstdDecompressSync(value) : value
    );
  const files = await Promise.all(
    (await readdir(dir, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map((entry) => Bun.file(join(entry.parentPath, entry.name)).bytes())
  );
  return Buffer.concat(
    [...rows, ...files, JSON.stringify(outside)].map((value) =>
      Buffer.from(value instanceof Uint8Array ? value : String(value))
    )
  );
}
// A stretch of a talk's sound, as any file holds it.
const soundOf = ({ page }: Talk) =>
  Buffer.from(
    [100, 101, 102, 103].flatMap((i) => [8, i, 0, Math.floor(page / 10)])
  );

test("leak: a day later nothing of a talk without the owner is anywhere, and under Words only no pendant's sound is", async () => {
  const folder = dirname(env.db.$client.filename);
  await dayUnder(
    { transcriber: "mai" },
    { audio: "words", voices: "my_conversations" },
    async ({ dir, outside, s }) => {
      // While it waits, its words are nowhere, and its sound left the computer for nobody.
      expect((await leftBehind(dir, outside)).includes("someone-100-")).toBe(
        false
      );
      expect(existsSync(join(folder, "holding"))).toBe(true);
      setSystemTime(at(100 + 25 * 60));
      await s.held.pass();
      await s.pages.run();
      await exportArchive(
        env.db,
        join(dir, "audio"),
        join(dir, "a-day-later"),
        ARCHIVE_COPY_WORKER_URL
      );
      const left = await leftBehind(dir, outside);
      const waiting = await leftBehind(join(folder, "holding"), []);
      for (const word of ["someone-100-", "someoneElse-100-", "someone-0-"]) {
        expect([word, left.includes(word)]).toEqual([word, false]);
      }
      expect(left.includes(soundOf(STRANGERS))).toBe(false);
      expect(waiting.includes(soundOf(STRANGERS))).toBe(false);
      // His own talk stays in words, with who was in it, and the import whole: the search above does find what is there.
      expect(left.includes("owner-1-")).toBe(true);
      expect(left.includes("clara-1-")).toBe(true);
      // Of its sound, only the one short clip a named person is known by.
      expect(
        (await readdir(dir, { recursive: true })).filter(
          (path) => path.endsWith(".ogg") && !path.includes("import")
        )
      ).toEqual([]);
      const clips = env.db.select().from(voiceClips).all();
      expect(clips.length).toBeGreaterThan(0);
      expect(clips.every((clip) => clip.durationSeconds <= 10)).toBe(true);
      expect(left.includes(soundOf(IMPORTED))).toBe(true);
    }
  );
}, 60_000);
