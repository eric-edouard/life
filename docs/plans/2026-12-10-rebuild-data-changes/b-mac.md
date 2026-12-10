# B-MAC data changes, 2026-12-10

No stored Life data shapes change. Existing memory, archive, settings, pairing and Protocol 3 outbox records keep their meaning and layout. The supervisor’s retry, read failure and sleep state is process-local. Setup keeps its existing reached-step UserDefaults key; no new rollback keys, bundle snapshots or migrations exist.

The stopped rebuild removes the obsolete Protocol 1 range-list reader. Current outboxes remain current outboxes; no automatic conversion or live-data write runs. An unreadable file keeps the pre-existing error handling.

The setup catalog is read from the helper instead of copied into the app. Language selection still prefers the Mac’s catalog language, then its English entry. Q2’s explicit failure path does not save a guessed voice mode.
