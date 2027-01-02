// A subprocess fixture only: exit at real custody/send boundaries without production crash flags.
import { appendFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { sha256Hex } from "@life/server/src/core/hash";
import { connect, migrateDb } from "@voice/db";

import { diskAudioStore } from "../src/store/audio/audio-store";
import { setSwitches } from "../src/store/housekeeping/switches";
import { settleInterruptedSends } from "../src/store/jobs/job-lifecycle";
import { admit } from "../src/store/jobs/jobs";
import { storePages } from "../src/thin-phone/pages";
import { jobWorker } from "../src/transcribe/jobs";
import { priceAdmission } from "../src/transcribe/mai-pricing";
import { maiTranscript, testConfig } from "./testing";

const [dir, phase, kind] = process.argv.slice(2);
if (dir === undefined || phase === undefined || kind === undefined) {
  throw new Error("usage: custody-crash <dir> <phase> <kind>");
}
const db = connect(join(dir, "archive.sqlite"));
migrateDb(db);
const audio = diskAudioStore(join(dir, "audio"));
const bytes = new Uint8Array([1, 2, 3]);
if (kind === "pages") {
  const { put } = audio;
  audio.put = async (...args) => {
    if (phase === "before-audio") {
      process.exit(73);
    }
    await put(...args);
    if (phase === "after-audio") {
      process.exit(73);
    }
  };
  const result = await storePages(
    db,
    audio,
    "crash-source",
    1,
    {
      codec: "omi",
      pages: [{ index: 1, length: 3 }],
      sha256: sha256Hex(bytes),
    },
    bytes
  );
  if (phase === "after-row") {
    process.exit(73);
  }
  writeFileSync(join(dir, "ack"), JSON.stringify(result));
} else {
  setSwitches(db, { transcriber: "mai", transcription: true });
  if (phase === "resume") {
    settleInterruptedSends(db);
  } else {
    await audio.put("blocks/crash.bin", bytes);
    admit(
      db,
      {
        audioSha256: sha256Hex(bytes),
        endedOnSilence: true,
        map: {
          segments: [
            [
              Date.parse("2026-12-01T10:00:00Z"),
              Date.parse("2026-12-01T10:00:01Z"),
            ],
          ],
          separatorMs: 0,
        },
        objectKey: "blocks/crash.bin",
        pages: [[1, 1]],
        preparedDurationSeconds: 1,
        settings: { keyterms: [], languageCode: null, numSpeakers: null },
        sourceId: "crash-source",
      },
      [],
      priceAdmission
    );
  }
  const { get } = audio;
  audio.get = async (key) => {
    const kept = await get(key);
    if (phase === "before-mark") {
      process.exit(73);
    }
    return kept;
  };
  globalThis.fetch = Object.assign(
    (input: string | URL | Request) => {
      const path =
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.toString()
            : input.url;
      if (!path.endsWith("/audio/transcriptions")) {
        throw new Error(`unexpected fixture network: ${path}`);
      }
      appendFileSync(join(dir, "paid"), "send\n");
      if (phase === "after-mark") {
        process.exit(73);
      }
      return Promise.resolve(Response.json(maiTranscript));
    },
    { preconnect: () => undefined }
  );
  const worker = jobWorker(
    db,
    testConfig("http://crash-fixture.invalid", {
      LIFE_CLOUD_SPEECH_SCOPE: "mai",
    }),
    audio
  );
  worker.onCompleted(() => {
    if (phase === "after-result") {
      process.exit(73);
    }
    return Promise.resolve();
  });
  await worker.work();
  await worker.work();
  await worker.stop();
}
db.$client.close(true);
