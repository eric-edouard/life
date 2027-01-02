import { expect, test } from "bun:test";

import { sha256Hex } from "@life/server/src/core/hash";
import { rawPages } from "@voice/db/schema";

import { testDb } from "../../test-support/testing";
import { memoryAudioStore, pagesKey } from "../store/audio/audio-store";
import { storePages } from "./pages";

test.each([false, true])(
  "voice-a-polish-durable-custody: a transaction conflict cleans only unowned audio (owned=%s)",
  async (owned) => {
    const env = testDb();
    const audio = memoryAudioStore();
    const bytes = new Uint8Array([1]);
    const sha256 = sha256Hex(bytes);
    const key = pagesKey("custody", 1, sha256);
    const { put } = audio;
    audio.put = async (...args) => {
      await put(...args);
      // Another upload wins after the caller's initial read, before its writer transaction.
      env.db
        .insert(rawPages)
        .values({
          codec: "omi",
          length: 1,
          objectKey: owned ? key : "other",
          offset: 0,
          pageIndex: 1,
          sha256: "different",
          sourceId: "custody",
        })
        .run();
    };
    try {
      expect(
        await storePages(
          env.db,
          audio,
          "custody",
          1,
          { codec: "omi", pages: [{ index: 1, length: 1 }], sha256 },
          bytes
        )
      ).toEqual({ conflict: 1 });
      expect(await audio.get(key)).toEqual(owned ? bytes : null);
      expect(env.db.select().from(rawPages).all()).toHaveLength(1);
    } finally {
      env.drop();
    }
  }
);
