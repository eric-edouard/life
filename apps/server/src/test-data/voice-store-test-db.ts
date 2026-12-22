import "./only-in-tests";
import type { Database } from "bun:sqlite";

import type { Store } from "../voice-server/voice-store";
import { dbOf } from "../voice-server/voice-store-db";

/** A voice store's database, for tests alone: to set a row the feed cannot, or read one no function reads. */
export const voiceDbOf = (store: Store): Database => dbOf(store);
