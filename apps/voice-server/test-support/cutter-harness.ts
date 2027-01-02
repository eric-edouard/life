import { sha256Hex } from "@life/server/src/core/hash";
import { sources, speechFragments, transcriptionJobs } from "@voice/db/schema";
import { z } from "zod";

import { createApp } from "../src/app";
import { oggOpusSeconds } from "../src/cut/audio";
import { services } from "../src/services";
import { memoryAudioStore } from "../src/store/audio/audio-store";
import { setSwitches } from "../src/store/housekeeping/switches";
import {
  fakeMai,
  maiTranscript,
  OWNER_TOKEN,
  testConfig,
  testDb,
} from "./testing";

export const CUTTER_SOURCE = "pendant-1";
export const CUTTER_AUTH = { Authorization: `Bearer ${OWNER_TOKEN}` };

export interface FragmentPiece {
  audio: Uint8Array<ArrayBuffer>;
  map: { segments: [number, number][]; separatorMs: number };
  pages: [number, number][];
}

export const fragmentDir = new URL(
  "../../../fixtures/fragments/",
  import.meta.url
);
export const fragmentFixture = z
  .object({
    fragments: z.array(
      z.object({
        file: z.string(),
        segments: z.array(z.tuple([z.number(), z.number()])),
      })
    ),
    joined: z.object({ seconds: z.number(), starts: z.array(z.number()) }),
    separatorMs: z.number(),
  })
  .parse(await Bun.file(new URL("fragments.json", fragmentDir)).json());

const SHIFT = [0, -30_000, -30_000];
const pieces: FragmentPiece[] = await Promise.all(
  fragmentFixture.fragments.map(
    async (
      f: { file: string; segments: [number, number][] },
      i: number
    ): Promise<FragmentPiece> => ({
      audio: await Bun.file(new URL(f.file, fragmentDir)).bytes(),
      map: {
        segments: f.segments.map(([from, to]) => [
          from + (SHIFT[i] ?? 0),
          to + (SHIFT[i] ?? 0),
        ]),
        separatorMs: fragmentFixture.separatorMs,
      },
      pages: [[1 + 10 * i, 10 + 10 * i]],
    })
  )
);

const pieceAt = (i: number): FragmentPiece => {
  const piece = pieces[i];
  if (piece === undefined) {
    throw new Error(`fragments.json has no fragment ${i}`);
  }
  return piece;
};

export const [pieceA, pieceB, pieceC] = [pieceAt(0), pieceAt(1), pieceAt(2)];
export const lastEndOf = (p: FragmentPiece) => p.map.segments.at(-1)?.[1] ?? 0;

export function createCutterHarness() {
  const fake = fakeMai();
  const audioStore = memoryAudioStore();
  let env: ReturnType<typeof testDb> | undefined;
  const dbOf = () => {
    if (!env) {
      throw new Error("call init() in beforeAll first");
    }
    return env;
  };
  const build = () => {
    const s = services(
      testConfig(`http://localhost:${fake.server.port}`, {
        LIFE_CLOUD_SPEECH_SCOPE: "mai",
      }),
      dbOf().db,
      { audio: audioStore }
    );
    return Object.assign(createApp(s), { audio: audioStore, s });
  };
  type App = ReturnType<typeof build>;
  let built: App | undefined;

  const uploads = () =>
    fake.calls.filter(
      (call) =>
        call.method === "POST" && call.path.endsWith("/audio/transcriptions")
    );

  return {
    appWith: () => {
      built ??= build();
      return built;
    },
    build,
    drop: () => {
      env?.drop();
      void fake.server.stop(true);
    },
    get env() {
      return dbOf();
    },
    fake,
    fragments: () => dbOf().db.select().from(speechFragments).all(),
    heard: (at: number) =>
      dbOf()
        .db.insert(sources)
        .values({
          heardThrough: new Date(at),
          id: CUTTER_SOURCE,
          sentThrough: new Date(at),
        })
        .onConflictDoUpdate({
          set: { heardThrough: new Date(at), sentThrough: new Date(at) },
          target: sources.id,
        })
        .run(),
    held: async (app: App): Promise<unknown> =>
      z
        .object({ blocks: z.array(z.object({ pages: z.unknown() })) })
        .parse(
          await (
            await app.request(`/sources/${CUTTER_SOURCE}/blocks`, {
              headers: CUTTER_AUTH,
            })
          ).json()
        )
        .blocks.map((x) => x.pages),
    init: () => {
      env = testDb();
    },
    jobs: () => dbOf().db.select().from(transcriptionJobs).all(),
    putFragment: (
      app: App,
      piece: FragmentPiece,
      pages = piece.pages,
      durationSeconds = oggOpusSeconds(piece.audio)
    ) => {
      const form = new FormData();
      form.append("audio", new File([piece.audio], "f.ogg"));
      form.append(
        "metadata",
        JSON.stringify({
          audioSha256: sha256Hex(piece.audio),
          durationSeconds,
          map: piece.map,
          pages,
        })
      );
      return app.request(`/sources/${CUTTER_SOURCE}/speech/${pages[0]?.[0]}`, {
        body: form,
        headers: CUTTER_AUTH,
        method: "PUT",
      });
    },
    report: (app: App, at: number, sent = at) =>
      app.request(`/sources/${CUTTER_SOURCE}/timeline`, {
        body: JSON.stringify({
          heardThrough: new Date(at).toISOString(),
          sentThrough: new Date(sent).toISOString(),
          spans: [],
        }),
        headers: { ...CUTTER_AUTH, "Content-Type": "application/json" },
        method: "PUT",
      }),
    reset: () => {
      dbOf().reset();
      setSwitches(dbOf().db, { transcriber: "mai" });
      audioStore.objects.clear();
      audioStore.writes = 0;
      fake.calls.length = 0;
      fake.respond = () => Response.json(maiTranscript);
    },
    sentAudio: (): Promise<unknown> => {
      const data = uploads().at(-1)?.body?.input_audio?.data;
      return Promise.resolve(
        data !== undefined && data !== ""
          ? new Uint8Array(Buffer.from(data, "base64"))
          : null
      );
    },
    stored: (app: App): unknown[] => [...app.audio.objects.keys()],
    uploads,
  };
}
