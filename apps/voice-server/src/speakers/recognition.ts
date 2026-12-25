// Speaker recognition. The replay notes below were measured on ECAPA vectors. On MECT-B2's (11 Nov 2026, his
// answers replayed, 3,567 turns) the same numbers stayed at the knee: 2,210 turns named right and 110 wrong
// (ECAPA: 2,231 and 162 of 4,100); a lower `margin` or `matchThreshold` named more wrong than right, a higher
// one lost names (`ownerTurn` 0.7 would credit him 6 fewer turns of others and lose 3 of his: too little to move).
export const RECOGNITION = {
  // A voice is scored against a person's closest conversations, this many (speakers/decide.ts `likeness`).
  bestExemplars: 2,
  // Average cosine to the voices of an unnamed group (or to one unnamed voice) to join it.
  // 0.6 kept one person's 15 voices together and nobody else on Oct 10–11.
  candidateThreshold: 0.6,
  // Tighter bar for merging unnamed voices across recordings into one naming card: prefer a safe split over a mixed cluster.
  clusterThreshold: 0.68,
  closedSetTurn: 0.4, // several people, none but the owner's picks
  // Likeness at which a card's sound alone names its person (sounds-like.ts `isLikelyOf`, `GET /naming-queue`'s
  // `isLikely`): the replay's 0.65 above, with `margin`.
  likelyThreshold: 0.65,
  // Likeness to a person at which `GET /speakers/voices` offers them (sounds-like.ts `readSpeakerVoices`).
  // Looser than `matchThreshold` on purpose: a reader weighs it, nothing is named by it.
  likenessThreshold: 0.5,
  // Lead over the runner-up person; anything closer is ambiguous, so unknown.
  margin: 0.1,
  // Likeness to a person (speakers/decide.ts `likeness`) needed for a match. Nov 3 replay on his answers:
  // other people's voices 269 named right and 15 wrong (217 and 9 by centroid), 6 voices he didn't
  // know named (10); 0.65 named 247 right and 12 wrong.
  matchThreshold: 0.6,
  // A word longer than this isn't clean: the provider stretched it over speech it didn't
  // transcribe (someone else, a TV), so a sample or card clip takes only the turn's longest run around it. Under 0.1% of words, but those
  // turns made up 12% of voice-sample audio (Oct 13, 14 days): longest turns are sampled first.
  maxWordSeconds: 3,
  // Evidence clips shorter than this don't count toward a profile: they fit their own
  // profile poorly.
  minEvidenceSeconds: 3,
  // Clean speech a speaker needs in a conversation before matching is attempted.
  minSpeakerSeconds: 8,
  // Shortest turn accepted as a clean excerpt.
  minTurnSeconds: 1.5,
  // A voice refused for its margin takes its nearest person when that person is named nearby
  // and leads everyone else named nearby by this much (speakers/decide.ts `nearbyMatch`). Nov 3 replay
  // of his answers: 36 more voices named right, 1 he didn't know and 2 wrong; at 0.1, 46 right
  // and 6 not; at 0.12, 43 and 4.
  nearbyMargin: 0.15,
  // A voice that matches no profile takes the person of a voice at least `nearbyVoice` alike in
  // the same conversation: same room, same microphone. Of 414 pairs of
  // different named people that close on Oct 13, none reached 0.70; 330 of 605 same-person
  // pairs did. A reference is a voice the owner named or a profile match of at least
  // `nearbyReference`: a guest at the Oct 11 dinner matched a friend's thin profile at 0.60 and
  // would have passed her name on. By likeness (Nov 3 replay) 331 voices are references and 19 of them
  // wrong (by centroid 257 and 21).
  nearbyReference: 0.65,
  nearbyVoice: 0.7,
  // A sample scoring at most this against a voice is someone else's: the owner's own samples
  // never scored under 0.27 against his profile (by centroid; likeness runs higher, so this is
  // looser). A queue card plays such a clip last.
  notThem: 0.2,
  // A turn under `shortTurnSeconds` is his at `ownerShortTurn` when also `margin` ahead of the next
  // person: short clips score lower against his profile. A turn whose own voice is nearest the
  // owner's, at `ownerTurn` or more, is his (speakers/decide.ts). Nov 3 replay on his answers, scored by
  // likeness to his closest conversations: 330 of his 358 sampled turns named, and 155 turns of
  // voices he named as someone else given him, as many as the single centroid gave at 0.5 and 0.4.
  ownerShortTurn: 0.5,
  ownerTurn: 0.6,
  // Measured on the naming corrections of 10 Nov 2026.
  recheckShare: 0.5,
  // Centroid cosine at which two distinct people's profiles are flagged once as possibly the same person (#266).
  samePersonThreshold: 0.65,
  shortTurnSeconds: 6,
  // Likeness and lead needed to name a voice under `minSpeakerSeconds` (a person only, never a
  // stranger). On 1,890 short clips he named: 36% named, 98.9% right; 1.7% of the voices he
  // answered "Not anyone I know" got a name.
  shortVoiceMargin: 0.2,
  shortVoiceThreshold: 0.5,
  // A voice this much more like the strangers (his "Not anyone I know" answers) than like the person,
  // and at least `candidateThreshold` like them, is a stranger too (speakers/decide.ts `decide`; a turn
  // needs only the lead). Nov 3 replay of his answers: 16 fewer turns credited to
  // him and 2 fewer to someone else they weren't, no right name lost; 0.03 and under lose some, 0.07
  // catches fewer.
  strangerLead: 0.05,
} as const;
