// A naming card: a voice to name, as the queue (naming-queue.ts) and the voice map (voice-map.ts) show it.

import type { Suggestion } from "@voice/db/schema";

import type { Clip } from "./naming-clips";

// `likely`: everyone, the most like its voice first (the phone orders its names by it). `isLikely`: its sound alone
// names its `personId` (sounds-like.ts `isLikelyOf`).
export type NamingCard = Suggestion & {
  clips: Clip[];
  isLikely: boolean;
  likely: string[];
  words: number;
};
