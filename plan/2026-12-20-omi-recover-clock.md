# Stop carrying a wrong Omi time into new recordings [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/omi-recover-clock

A late ring page in an earlier range can push a live recording and all later recordings forward. Synthetic reproduction on the shipped timeline places a fresh minute 2,040,000 ms ahead even with the new reconnect ordering. Fix the iPhone scanner and uploader without changing source records, receipts, cursors, stored server transcripts or settings. No replay of earlier requests. No need for a recording gap.

For Omi only, restart placement from the recorded time at a flash life boundary if the previous end would push the new start ahead by more than the timestamp tolerance. Keep page order and jitter rules within a life. Recover already displaced cached spans by rebuilding the affected derived suffix from cached page stamps, including when a bad seed would otherwise be reused. No database migration. Keep Limitless unchanged.

Separate page order from time order at the uploader. Bound Omi speech work to one life at a time (including rendering and labels when times overlap), moving forward by page identity with the existing held-page, quiet range and analysis checks. Send timeline facts in chronological order with pagination safe for overlapping intervals and tied starts. Keep packet durations and all original IDs. Test synthetic ring/live/latest through the scanner and upload consumer with a displaced cache, held pages and subsequent incremental recording, and check clean and non-Omi paths.

The same upgrade must preserve the shipped ring evidence string. A post-release rename would disconnect the persisted write boundary from the journal. Keep the one stored identity, pin that exact declaration in the identifier check and leave every other occurrence checked. No new compatibility path.
