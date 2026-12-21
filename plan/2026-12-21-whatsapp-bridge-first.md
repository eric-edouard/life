# Link WhatsApp once and import older history separately [DONE]

Created: 2026-12-21
Updated: 2026-12-21
Branches: t3/whatsapp-onboarding-management, t3/whatsapp-history-entry
PRs: [#4429](https://github.com/eric-edouard/life/pull/4429)

Work-Outcome: Connect WhatsApp inside Life, read and send approved drafts with no Desktop prerequisite, and offer earlier conversations through historical imports.

## Milestones

- [x] Plan · Agree ownership with desktop onboarding and incorporate Neon review.
- [x] Capture · Read the existing linked session into the WhatsApp archive, preserving identities and deletions.
- [x] Connection · One connection and recovery path across setup, Settings, Home and Messaging.
- [x] History · Offer an optional Desktop import alongside the existing historical range and preserve exports.
- [x] Proof · Exercise fresh and existing archives, review the combined change and land #4429.
- [x] Recovery · Rendered tests show the import before and after a saved range.

## Agreed ownership

The desktop onboarding plan records this split in invariant 10 and D6. Onboarding owns the shared screens, style, required Mac Full Disk Access, navigation and deferred entry points. This change owns WhatsApp health and actions, MessagingStep and SetupSources WhatsApp controls, NetworkSignInView, phone, capture, and WhatsAppHistoryTile with Setup.canImportWhatsApp under FarStep. Retain both pages after pairing. Whoever lands second rebases and checks both. Windows keeps its linked text helper and file import.

## Outcome

The first delivery left the import unreachable once setup skipped a saved history range. The onboarding team confirmed that D5 and D6 will preserve both the inline history tile and the Messaging entry from the Mac Imports menu. Keep the range picker inside setup. Reopening the import reads its status without changing the saved range or starting an import. The archive process still owns the copy and account checks. A file export and a live Desktop database require different readers.

## Implementation after three Neon reviews

One live bridge reader on every linked Mac. No shadow trial, second session, automatic relink, routine Desktop access, launch or polling. Keep archive rows, media, old calls and citations readable in place. Desktop-only installations need Link for new messages. No new archive table, migration, external send or change to approved drafts, typing, receipts or joins.

1. Scope to the single linked login, its user_portal rooms, phone plus mapped owner LID and Matrix owner. Reject ambiguous identities, wrong senders and fake or nonconversation events. Keep an account binding outside the archive, refuse a changed login. Portal lookup accepts either alias only when unambiguous. Wait and retry pending mappings across ticks. Only use a reserved non-actionable message ID for an already-redacted original with no surviving mapping, in the real chat. Validate edit sender and relation room. Use local media IDs only, safe MIME extensions, filename for type 8 and caption-bearing text for captioned documents. Test owner echoes, account switch, aliases, delayed mapping, missing file and hostile file paths.
2. No new table or stored-row rewrite. Give bridge type 14 placeholders a reserved prefix followed by target ID. Update the recreated deleted view, window and chat deletion time query to match that target exclusively, retaining timestamp matches only for native placeholders. Read active bridge reactions directly from the scoped bridge reaction and message tables, including target lookup and removal refresh. Read mute, archive and pin where available. Unknown unread stays unknown. Test same-second siblings, reaction arrival and removal without a message wake.
3. Save the original link boundary from logged_in_at before committing the first bridge slice, never move it forward on ordinary restart or sleep. Restrict WhatsApp incomingArchived rows in SQL before LIMIT to first versions of non-placeholder, non-export messages at or after that boundary for this bridge archive. Thus late history and the optional import (strictly before original link time, across every chat) stay quiet. No age-based filter for post-link arrivals. Windows retains its existing path. Test interleaved old and real arrivals and cursor advancement.
4. Keep a single descriptor by excluding WhatsApp by name from bridgedSources. Keep the archive readable when disconnected. An active bridge on a fresh install with a healthy empty archive is connected. Re-enable on intentional sign-in with an existing valid login. Disabled sources produce no sign-in requests. Gate every Desktop touch (including launches, stat watches, address book, calls, reactions, push names and photos) on the explicit import itself. Remove stale special cases from Mac and phone setup, notices and reconnect. Verify startup, disabled, empty, Desktop-only, linked, lost access and retry.
5. In FarStep show one optional inline action. Use fixed helper verbs for status and request, no path input. Guide to the Mac App Store, open the app, link the same account, grant access and retry. The archive job alone consumes a separate request and checkpoint in bounded slices. Since the Mac store has no verified owner field, require matching outgoing direct-message proof (same nonempty real stanza, peer after alias resolution, direction and time in the active bridge and Desktop) before any copy and on resume. No proof, including zero sent messages, means no import and clear guidance. Refuse switched accounts, isolate errors, skip known aliases and older-store collisions. No background Desktop reads after completion. For newly generated WhatsApp configs only set network.history_sync.request_full_sync true, max_initial_conversations 50, backfill.max_initial_messages 200 per room, media auto-request off for expired history. Keep server size limits and queue off. No change to heal, no relink. Verify fresh config versus existing.

6. When adopting an archive containing any non-export row, freeze the initial high rowid and cutover time. Require matching outgoing direct-message proof against that archive before writing. Without proof or on account change leave the cursor in place, show the issue immediately in integration health and retry each pass. If the two histories do not overlap, the optional import can prove both against a single Desktop snapshot. Require a matching sent direct message with the bridge and another with the archive before binding. Keep the original cutover while waiting. Never mix accounts. Ignore pre-cutover edits on that baseline. For later edits and deletions resolve aliases to the exact stored chat and stanza. Silence initial catch-up. Check export-only, no overlap, delayed proof, mismatch and both alias directions.
7. Process pending events in stream order ahead of new rows, keeping relations behind a pending target. Retry before expiring even after sleep. At 60 seconds count and skip permanently unmapped rows, including failed sends, without stalling later messages. Only a verified already-redacted received original may get a non-actionable ID, on fresh archives or at/after cutover on adopted archives. Check edits while pending, sleep, permanent mapping loss and deletion before first copy.
8. Test history with a quiet chat older than the active and entirely unbackfilled chats, aliases, crash and replay. No arrival or historical call wakes. Preserve text exports. No exact unread or completed call claims without evidence. Check synthetic host, Mac, phone and Windows consumers. Independently review the integrated result, land on main and distinguish installed verification from merge. Use read-only aggregate probes, no live archive writes from a checkout.


## Which connection does what on Mac

| Need | Link in Life | Optional WhatsApp for Mac import |
| --- | --- | --- |
| New chats and approved sends | One link, QR or pairing code | No |
| Recent conversations | Whatever WhatsApp delivers on link, bounded to 50 initial conversations and 200 initial messages per room on new configs | Fills missing pre-link stanzas across chats |
| Deleted messages | Keep the original when received, including a deletion before the next archive tick if the homeserver still holds it | Cannot recover text the app already erased |
| Edits, attachments, reactions | Versions and local media, active reactions from the bridge | Older messages and available local files |
| Calls and unread | No inferred completed calls or exact unread totals | Keeps available historical call details |
| Permissions | No WhatsApp Desktop access | Explicit request, same-account proof and readable local store |
