import { existsSync } from "node:fs";
import { join } from "node:path";
import { keptOver } from "../../core/file-read-cache";
import { HOME } from "../../core/platform";
import type { StoreShape } from "../../core/sqlite";
import { openNativeStore, readStoreStamp } from "../../core/sqlite";

// Screen Time: where Biome lives, its device peers and the record a stream gives, shared by the copier and the reads.

export const BIOME = join(HOME, "Library/Biome");
/** An app's time (`app`) or a website's (`web`). */
export type Stream = "app" | "web";

/** A record as the archive keeps it: an app or a website starting or stopping. */
export interface ScreenRecord {
  at: string;
  bundle: string;
  /** App.WebUsage only: the website. */
  domain: string;
  starting: number;
  /** App.WebUsage only: one visit's id, the same on its start and its end. */
  visit: string;
}

export const BIOME_SYNC_SHAPE: StoreShape = {
  DevicePeer: ["device_identifier", "me", "platform"],
};

const keptPeers = keptOver(
  (biome: string) => readStoreStamp(join(biome, "sync/sync.db")),
  (biome: string) => {
    const path = join(biome, "sync/sync.db");
    if (!existsSync(path)) {
      return [];
    }
    const db = openNativeStore(path, "screen-sync", BIOME_SYNC_SHAPE);
    try {
      return db
        .query<{ id: string; me: number; platform: number | null }, []>(
          "select device_identifier as id, me, platform from DevicePeer"
        )
        .all();
    } finally {
      db.close();
    }
  }
);

/** This Mac's device id and each synced device's platform (2 iOS, 3 macOS), from Biome's sync database (stamp-cached). */
export const readPeers = (biome = BIOME) => keptPeers(biome);
