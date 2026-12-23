import { describe, expect, it } from "bun:test";
import { rm, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { voiceStore } from "../../test-data/store-fixtures";
import { voiceDbOf } from "../../test-data/voice-store-test-db";
import type { Store } from "../../voice-server/voice-store";
import { TRUTH } from "../identity/read-truth";
import { hasTruthChanged, reindex } from "../search/index-writer";
import { UNITS, VOICE_TRUTH_STAMP } from "../store/memory-paths";
import { syncVoiceUnits } from "./unit-writer";

interface Fixture {
  file: string;
  store: Store;
}
const fixture = async (): Promise<Fixture> => {
  const store = voiceStore();
  const file = join(TRUTH, "voice-resync-test.md");
  await writeFile(file, "A made-up truth edit");
  const touched = new Date("2099-01-01T00:00:00Z");
  await utimes(file, touched, touched);
  return { file, store };
};
const close = async ({ file, store }: Fixture): Promise<void> => {
  store.close();
  await Promise.all([
    rm(file, { force: true }),
    rm(VOICE_TRUTH_STAMP, { force: true }),
    rm(UNITS, { force: true, recursive: true }),
  ]);
};

describe("voice truth resync", () => {
  it("voice-truth-resync-not-consumed-by-index: reindex and failed sync leave the full voice resync owed", async () => {
    const f = await fixture();
    try {
      await reindex();
      expect(hasTruthChanged()).toBe(true);
      voiceDbOf(f.store).run(
        "update feed_state set refolding = 1 where id = 1"
      );
      await expect(syncVoiceUnits(f.store, new Date(0))).rejects.toThrow(
        "rebuilding its recordings"
      );
      expect(hasTruthChanged()).toBe(true);
    } finally {
      await close(f);
    }
  });
  it("only a successful full voice sync acknowledges truth; incremental sync and later reindex cannot", async () => {
    const f = await fixture();
    try {
      await syncVoiceUnits(f.store, new Date("2026-10-20T00:00:00Z"));
      expect(hasTruthChanged()).toBe(true);
      await syncVoiceUnits(f.store, new Date(0));
      expect(hasTruthChanged()).toBe(false);
      await reindex();
      expect(hasTruthChanged()).toBe(false);
    } finally {
      await close(f);
    }
  });
});
