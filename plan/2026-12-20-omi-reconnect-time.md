# Preserve Omi capture time across reconnects [DONE]

Created: 2026-12-20
Updated: 2026-12-20
Branch: t3/omi-live-status

The iPhone should keep the time of speech through a backlog and a reconnect. A legacy Omi alternates between its numbered offline ring and live recordings saved by the phone. The timeline orders recordings by page number and keeps overlaps back to back. If a later ring download reuses the original range below an intervening live recording, it can push the live speech forward and leave new pages below the upload cursor.

First reproduce with the real SourceStore and CaptureTimeline. Save a ring record, a live record, then a later offline record after reconnect. Test a long gap, no previous ring records, and a repeated numeric range. Proceed only if this explains a shift. Keep the existing live status fix separate from clock placement.

Pass the first unread sequence from legacy Omi INFO through the capture coordinator and PageSink to SourceStore. After an intervening live recording, allocate a new range for a clean continuation (the unread sequence exceeds the prior ring's newest stored index, or the prior ring was empty). Retain the old range for a possible replay or uncertain identity so duplicate pages still meet their own receipts. Preserve clear detection, current ACK guards, gap and failure handling. Keep Limitless, named custody rings and same-link retries unchanged. Do not rewrite any saved page, timestamp, transcript, cursor or existing account, or change any consent, send, storage schema or server contract.

Check ordering with a simulated Omi reconnect and storage tests including replay, then run capture, timeline and upload tests. A new recording must retain its own time and no longer precede earlier live pages. Check that real live frames show normal syncing and loss of evidence expires it. No historical correction without separate authorization and reliable timing evidence.

## Amendment after reproduction

The synthetic page scan moved live speech forward by 2,700,020 ms. That demonstrates a mechanism, not proof of which reconnect occurred on a real phone. The first proposed newest-receipt rule is withdrawn. It fails when a disconnect leaves part of an older download on the pendant.

Instead record the ring's exclusive write sequence at the start of each legacy live interval. In the existing flash_lives journal, allocate the live band and reserve the next offline band together, marking the latter with that lower bound. On a reconnect, read the ring bands back through the one containing INFO.read. A single mixed download can then place each sequence in its own band, even across several partial disconnects. Repeated boundaries select the newest band. A ring reset starts fresh. No boundary can be inferred for an existing recording, so leave unmarked history and its replay protection alone.

Keep the radio read and progress in device coordinates. Use the same mapping for persistence, saved progress and ACK. Walk the sink's contiguous run in each band and stop at the first missing or blocked sequence, capped by the drain's own settled sequence as today. Never count live receipts in that walk. Check generation and base after awaits. Exercise a partially drained ring, live speech, remaining old audio and new offline speech on reconnect through timeline and automatic upload. Cover multiple boundaries, missing/conflicting records and a reset. No schema migration, historical rewrite, new radio command or release of data.

## Reset check

Compare INFO.write to the latest persisted lower bound before resolving any historical band. If write has gone backwards, start a new unmarked ring even if the reserved band has no receipts. Each explicit reset cuts the history walk. Retain the newest-index and replay identity checks on top. Test a reset immediately after live recording with an empty reserved band and reused sequence numbers. No old receipt may authorize an ACK. Legacy devices cannot prove a reset that has already caught up to the prior write counter, so conflicting replays must still stop or restart as today.

## Implementation

Recorded offline boundaries with live allocation in one transaction, kept replays in the correct ranges and used the same ordering for acknowledgements and saved progress. The two reproduction cases now keep their original start time. A synthetic mixed backlog produced the three expected speech intervals in the outgoing upload. Simulated 3.0.20 and 3.0.21 reconnects kept the earlier pages, live pages and later offline pages in order. A conflicting earlier page stopped authorization and a reset inherited no authorization. Physical timing and delivery remain separate checks.
