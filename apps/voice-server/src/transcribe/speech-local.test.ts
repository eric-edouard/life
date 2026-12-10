import { expect, test } from "bun:test";
import { setSwitches } from "../store/switches";
import { jobBench } from "../test-support/job-bench";
import { hearFirst } from "./hear-routed";

const {
  admitFragment,
  appWith,
  env,
  inThaiZone,
  jobRow,
  speech,
  speechAudio,
  turn,
  uploads,
  withSpeech,
} = jobBench();

test("without ELEVENLABS_API_KEY, Thai-scored blocks and dictation complete locally even when switches().transcriber is not local", async () => {
  const app = appWith({ ...withSpeech, ELEVENLABS_API_KEY: undefined });
  setSwitches(env.db, { transcriber: "scribe" });
  inThaiZone();
  speech.heard = {
    durationSeconds: 10,
    models: {},
    turns: [turn(0, 10, "0", "th")],
    words: [{ end: 2, start: 0, text: "sawasdee" }],
  };
  const jobId = await admitFragment(app, speechAudio(10), 1);
  await app.s.worker.work();
  expect(uploads()).toHaveLength(0);
  expect(jobRow(jobId)).toMatchObject({
    state: "completed",
    transcriber: "speech",
  });
  const short = await hearFirst(
    { config: app.s.config, db: env.db },
    speechAudio(10, 2).data,
    10,
    {
      at: new Date(),
      priority: "interactive",
      signal: AbortSignal.timeout(5000),
    }
  );
  expect("error" in short).toBe(false);
  if (!("error" in short)) {
    expect(short.route).toBe("turns");
    expect(short.routed).toEqual([]);
    expect(short.text).toBe("sawasdee");
  }
});
