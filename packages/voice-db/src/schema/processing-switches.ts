import { clock } from "@life/server/src/core/clock";
import { integer, sqliteTable, text } from "drizzle-orm/sqlite-core";

import { boolean, instant } from "./columns";

// Who transcribed a block: historical `scribe` or `speech`, local `speech`, routed `speech-mai`,
// or whole-recording `mai`. A job keeps the identifier it was dispatched with.
export const transcribers = ["scribe", "speech", "mai", "speech-mai"] as const;
// The explicit language mode, the owner's `transcriber` switch: `local` (speech service alone),
// `hybrid` (six local languages locally, identified nonlocal turns >= 1 s to MAI), or `mai`
// (whole recording to MAI on explicit choice only). Legacy `speech`/`scribe` rows grant nothing.
export const transcriberChoices = ["local", "hybrid", "mai"] as const;
// How a Hey Life wake clip is transcribed, the owner's `heyLifeTranscriber` switch: `local`, or `mai`
// (the clip alone to MAI, with the host's own grant).
export const heyLifeTranscriberChoices = ["local", "mai"] as const;
// Whose voice counts on a live Hey Life send (`voice.heyLifeCheck`): `wake` (default: once his voice said "Hey Life",
// other clear voices are cut and unsure words wait for his Send on messages) or `everything` (every word must be his).
export const heyLifeCheckChoices = ["wake", "everything"] as const;
export const macEngines = ["claude", "codex", "openrouter"] as const;
export type MacEngine = (typeof macEngines)[number];

// The owner's switches, one row (switches.ts). Transcription: local speech, optional MAI cloud
// transcription, and voices to apps/identity. AI: who each voice is, on the owner's subscription. Off, that work waits.
// No row: `switches.ts` DEFAULTS.
export const processingSwitches = sqliteTable("processing_switches", {
  ai: boolean("ai").notNull(),
  // Retained for existing databases. No longer read as a processing choice.
  dictationHeard: text("dictation_heard", { enum: ["mac", "instant"] })
    .notNull()
    .default("mac"),
  engine: text("engine", { enum: macEngines }).notNull().default("claude"),
  heyLife: boolean("hey_life").notNull().default(false),
  heyLifeCheck: text("hey_life_check", { enum: heyLifeCheckChoices })
    .notNull()
    .default("wake"),
  heyLifeTranscriber: text("hey_life_transcriber", {
    enum: heyLifeTranscriberChoices,
  })
    .notNull()
    .default("local"),
  id: integer("id").primaryKey().default(1),
  // Minutes the Pendant's audio may wait on the phone before the server asks the owner to open
  // the app (latency.ts); 0 is off. Its default is `switches.ts` DEFAULTS.
  openAppAfterMinutes: integer("open_app_after_minutes").notNull(),
  transcriber: text("transcriber", { enum: transcriberChoices })
    .notNull()
    .default("local"),
  transcription: boolean("transcription").notNull(),
  // Only conversations ending after this get their voices read; null: all. Set once, by the migration that added
  // it, where no run was ever valid: that archive was never read, and is not read now.
  voicesReadFrom: instant("voices_read_from"),
  updatedAt: instant("updated_at").notNull().$defaultFn(clock),
});
