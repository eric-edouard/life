# Omi speech after phone dictation [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/omi-after-dictation

## Milestones

- [x] Reproduce the empty upload queue and zero speech requests for Omi live pages after a previous Life dictation.
- [x] Apply phone quiet ranges at the time Omi places audio, keeping the existing pad. Omi never makes clock anchors, so a past dictation must not suppress all of its speech. Cover live and ring recordings. Keep the existing unbounded-clock guard for Limitless and unknown sources. Keep Mac quiet checks, provider choices, local microphone storage, feed restoration, backups and cursors unchanged.
- [x] Test earlier and overlapping dictation, restored ranges and ordinary uploads with synthetic data. Clarify that an empty queue only means no audio waiting. Update voice docs and verify before landing.
- [x] Land on main and verify TestFlight delivery to Pilots. Confirmed build 20261220.2036 from 6dcb64403e on 20 December.

The owner accepts incidental capture of dictated speech on the pendant. An inaccurate Omi timestamp could place some outside the excluded interval. No extra recipients or backfill. Do not equate this reproduction with proof of every missed utterance.
