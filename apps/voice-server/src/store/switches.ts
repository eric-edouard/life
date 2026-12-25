// The owner's switches for processing, set through Life's settings gate. Off, nothing
// new is sent: uploads wait unsent (jobs.ts), voices aren't embedded (speech-service.ts), no summary is
// due (rolling.ts). Turned back on, what waited goes on by itself. Summaries
// (`ai`) are off by default: Life reads the words, not them. Search's embeddings run on the Mac and
// follow no switch (search.ts). `transcriber` is the explicit language mode: `local` (speech service
// alone), `hybrid` (speech service with MAI for identified nonlocal turns >= 1 s), or `mai` (whole
// recording to MAI on explicit choice only). Legacy `speech` or `scribe` rows grant nothing.
// `heyLife`, off by default: the phone listens for "Hey Life" and posts a wake mark (routes/timeline.ts).
// `heyLifeTranscriber`: `local` (the default) or `mai`, the marked job's wake clip alone to MAI under the
// host's own grant (speech-service.ts `wakeClipDisallowed`).

import { clock } from "@life/server/src/core/clock";
import type { Db } from "@voice/db";
import type {
  heyLifeCheckChoices,
  heyLifeTranscriberChoices,
  MacEngine,
} from "@voice/db/schema";
import { processingSwitches, transcriberChoices } from "@voice/db/schema";

import { logChange } from "./change-log";
import { record } from "./events";

export interface Switches {
  ai: boolean;
  engine: MacEngine;
  heyLife: boolean;
  heyLifeCheck: (typeof heyLifeCheckChoices)[number];
  heyLifeTranscriber: (typeof heyLifeTranscriberChoices)[number];
  openAppAfterMinutes: number;
  transcriber: (typeof transcriberChoices)[number];
  transcription: boolean;
}

const DEFAULTS: Switches = {
  ai: false,
  engine: "claude",
  heyLife: false,
  heyLifeCheck: "wake",
  heyLifeTranscriber: "local",
  openAppAfterMinutes: 15,
  transcriber: "local",
  transcription: true,
};

const TRANSCRIBER_CHOICES: readonly string[] = transcriberChoices;
const isTranscriberChoice = (value: string): value is Switches["transcriber"] =>
  TRANSCRIBER_CHOICES.includes(value);

// ponytail: a cache in this process, right for one replica; read the row per check if the
// server ever runs more than one.
let current = DEFAULTS;
export const switches = (): Switches => current;

export function loadSwitches(db: Db) {
  const row = db.select().from(processingSwitches).get();
  current = row
    ? {
        ai: row.ai,
        engine: row.engine,
        heyLife: row.heyLife,
        heyLifeCheck: row.heyLifeCheck,
        heyLifeTranscriber: row.heyLifeTranscriber,
        openAppAfterMinutes: row.openAppAfterMinutes,
        transcriber: isTranscriberChoice(row.transcriber)
          ? row.transcriber
          : "local",
        transcription: row.transcription,
      }
    : DEFAULTS;
  return current;
}

// Returns the switches before and after.
export function setSwitches(
  db: Db,
  patch: {
    ai?: boolean | undefined;
    transcription?: boolean | undefined;
    engine?: MacEngine | undefined;
    heyLife?: boolean | undefined;
    heyLifeCheck?: Switches["heyLifeCheck"] | undefined;
    heyLifeTranscriber?: Switches["heyLifeTranscriber"] | undefined;
    openAppAfterMinutes?: number | undefined;
    transcriber?: Switches["transcriber"] | undefined;
  }
) {
  const before = loadSwitches(db);
  const after: Switches = {
    ai: patch.ai ?? before.ai,
    engine: patch.engine ?? before.engine,
    heyLife: patch.heyLife ?? before.heyLife,
    heyLifeCheck: patch.heyLifeCheck ?? before.heyLifeCheck,
    heyLifeTranscriber: patch.heyLifeTranscriber ?? before.heyLifeTranscriber,
    openAppAfterMinutes:
      patch.openAppAfterMinutes ?? before.openAppAfterMinutes,
    transcriber: patch.transcriber ?? before.transcriber,
    transcription: patch.transcription ?? before.transcription,
  };
  db.transaction((tx) => {
    tx.insert(processingSwitches)
      .values({ id: 1, ...after })
      .onConflictDoUpdate({
        set: { ...after, updatedAt: clock() },
        target: processingSwitches.id,
      })
      .run();
    // Wakes the feed's long polls; `switches` come whole on every page.
    logChange(tx, "switches", "switches");
  });
  current = after;
  record(db, "switches.changed", { ...after });
  return { after, before };
}
