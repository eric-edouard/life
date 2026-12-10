import { join } from "node:path";
import { OWNER_DATA_DIR } from "../core/paths";

// Canonical paths inside `memory/` shared by `memory-files.ts`, `agent-question-lines.ts`, and the SQLite stores.

export const MEMORY = join(OWNER_DATA_DIR, "memory");
export const EPISODES = join(MEMORY, "episodes");
export const OBSERVATIONS = join(MEMORY, "observations");
export const UNITS = join(MEMORY, "units");
export const EXTRACTED = join(MEMORY, "extracted.jsonl");
export const SUPERSESSIONS = join(MEMORY, "supersessions.jsonl");
export const LEDGER = join(MEMORY, "ledger.jsonl");
export const DECISIONS = join(MEMORY, "decisions.jsonl");
