import type { Database } from "bun:sqlite";

// The voice store's database, for the files of `voice-server/` alone (Fallow's `voice-server-db` zone): outside, a
// `Store` runs no SQL, so every query on the voice tables is a function of this folder.

/** An open voice store (`openStore`, `readStore`), as every caller holds it. */
export interface VoiceStore {
  close: () => void;
  /** Where the feed's cursor is kept, beside the store. */
  readonly cursor: string;
  /** Runs `work` in one transaction: its reads see one snapshot, its writes commit together or not at all. */
  transaction: <T>(work: () => T) => T;
}

const databases = new WeakMap<VoiceStore, Database>();

export const storeOver = (cursor: string, db: Database): VoiceStore => {
  const store: VoiceStore = {
    close: () => {
      db.close();
    },
    cursor,
    transaction: (work) => db.transaction(work)(),
  };
  databases.set(store, db);
  return store;
};

export const dbOf = (store: VoiceStore): Database => {
  const db = databases.get(store);
  if (db === undefined) {
    throw new Error("not a voice store");
  }
  return db;
};
