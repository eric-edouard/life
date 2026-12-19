# Keep Ask Life current and preserve authorship [DONE]

Created: 2026-12-16
Updated: 2026-12-16
Branch: t3/verify-unhobble-matters

## Milestones

- [x] Plan · Check delivery rules and trace the three failures.
- [x] Session · Persist the digest of the main rules supplied at session creation in the existing session column. Skip warming and compacting stale sessions. On the next ask use normal fresh-session carry if unknown or changed. Preserve unchanged sessions and active turns. Preferences stay dynamic.
- [x] Matter · Store the supplied title, allow a contextual goal and default to title then owner words. Keep the original confirmation separately. Test the tool through the stored projection, including retries.
- [x] Authorship · Separate action intent from evidence. Match actual current or recent retained owner asks, including failed asks. Never use agent answers as quotes. Require a match for literal memory saves. Keep ordinary actions flexible by recording actual current words when paraphrased. Keep typed-only restrictions.
- [x] Verification · Exercise stale and unchanged sessions, short confirmations, cross-turn writes, agent replies and inactive turns with synthetic data.

No data conversion, history edits or new privileges. Preserve pending work, existing approval paths and the normal release rollback. Verify a fresh live turn when available without impersonating the owner.

## Implementation outcome

The plan review identified two constraints. Earlier words carry no proof of typed authorization. A forwarded quote must retain its source entry. The implementation uses the ten most recent eligible owner asks, strips screen labels and never joins fragments across asks. Direct quotes saved as memory or forwarded to workers must match. Ordinary actions retain the current words on a paraphrase.

The new session and agent-reply regressions failed before the fix. All 171 focused tests then passed across 29 files, including the tool call and stored Matter projection. After incorporating the payment card change, 51 focused tests passed and scoped the old linter passed on 21 files. Hosted checks, publication and installation verification follow separately.
