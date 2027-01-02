import { describe, expect, test as it } from "bun:test";

import { jobBench } from "../../test-support/job-bench";
import { setSwitches } from "../store/housekeeping/switches";
import { hearFirst } from "./hear-routed";

const {
  admitFragment,
  appWith,
  env,
  jobRow,
  speech,
  speechAudio,
  turn,
  uploads,
  withHybrid,
  withSpeech,
} = jobBench();

describe("missing cloud authorization", () => {
  it.each(["hybrid", "mai"] as const)(
    "keeps %s jobs and dictation local without a key or a grant",
    async (transcriber) => {
      const app = appWith(
        transcriber === "hybrid"
          ? { ...withHybrid, OPENROUTER_API_KEY: undefined }
          : withSpeech
      );
      setSwitches(env.db, { transcriber });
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
        billableSeconds: 0,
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
      expect(short).toMatchObject({
        route: "turns",
        routed: [],
        text: "sawasdee",
      });
    }
  );
});

describe("speaker recognition disabled", () => {
  it.each(["local", "hybrid"] as const)(
    "speech-without-recognition: %s still transcribes locally with speaker matching off",
    async (transcriber) => {
      const app = appWith({ ...withHybrid, IDENTITY_RECOGNITION: "off" });
      setSwitches(env.db, { transcriber });
      speech.heard = {
        durationSeconds: 10,
        models: {},
        turns: [turn(0, 10, "0", "en")],
        words: [{ end: 2, start: 0, text: "hello" }],
      };
      const jobId = await admitFragment(app, speechAudio(10), 1);
      await app.s.worker.work();
      expect(app.s.excerpts.identity().configured).toBe(false);
      expect(speech.blocks).toBe(1);
      expect(jobRow(jobId)).toMatchObject({
        state: "completed",
        transcriber: "speech",
        billableSeconds: 0,
      });
      expect(uploads()).toHaveLength(0);
    }
  );
});
