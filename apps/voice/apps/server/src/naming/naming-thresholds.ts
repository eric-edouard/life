// The voices to name (naming-queue.ts). Values from Oct 10–11.
export const NAMING = {
  // A card plays up to `clips` clean turns of its voice, 5 to 20 s preferred, cut at 20 s.
  clipMinSeconds: 5,
  clipSeconds: 20,
  clips: 3,
  // A card needs this many turns traded with the owner and this much talk; anything less is a
  // stranger.
  minExchanges: 10,
  minSeconds: 60,
  // This many words unlocks a card even without exchanges with the owner.
  minWords: 300,
  quoteChars: 200,
  quotes: 3,
  // Measured on the owner's review of 10 Nov 2026: caught two thirds of changed names; 9 in 10 flagged names were wrong.
  recheckShare: 0.5,
} as const;
