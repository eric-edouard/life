# Link WhatsApp once and import older history separately [DRAFTING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/whatsapp-onboarding-management
PRs: pending

Work-Outcome: Connect WhatsApp inside Life, read and send approved drafts with no Desktop prerequisite, and offer earlier conversations through historical imports.

## Milestones

- [ ] Plan · Agree ownership with desktop onboarding and clear the design with Neon.
- [ ] Capture · Read the existing linked session into the WhatsApp archive, preserving identities and deletions.
- [ ] Connection · One connection and recovery path across setup, Settings, Home and Messaging.
- [ ] History · Offer an optional Desktop import alongside the existing historical range and preserve exports.
- [ ] Proof · Exercise fresh and existing installs, review the combined change and land.

## Decisions and checks

The shared onboarding owns page order, permissions for unrelated sources and navigation. Use its existing optional Messaging list, native link window and How far back page. Leave Windows’ QR text helper and file import available with truthful capabilities. No second linked session, automatic install, new service, outbound action or change to approved sends, typing, receipts or portal joins.

**Connection.** Remove WhatsApp's special reader switch and optional sending path. Use the same explicit successful sign-in, sources update, bridge health and retry as other networks, while keeping its own WhatsApp descriptor, send lookup and archive. Check no link, cancel or expired QR, valid link without Desktop or Full Disk Access, empty account, sign-out, stale link, disabled source, reconnect and restart. A saved archive alone cannot prove connectivity. Preserve an existing Desktop-only reader while offering Link. No new Desktop launch or access on a fresh install unless the person chooses import.

**Capture.** Read local Synapse's retained event stream in bounded slices through the archive process. Scope to verified WhatsApp portals and sender identities, including own-device echoes and groups. Preserve WhatsApp chat and stanza IDs across phone and LID aliases using the local bridge mapping. Store event associations across restarts in a separate copier checkpoint, never change the archive schema. Handle the race before mappings arrive and already-redacted originals with stable, isolated fallback IDs that cannot be sent to. Only advance after successful copy. Test replay, A/B/A edits, redaction by target (including same-second siblings), missing mapping, wrong room, bot, call notice, reaction, malformed event, link, caption, voice, file, HD replacement and unavailable media. Copy only validated local files. Keep older messages out of new-arrival actions. No inferred call endings.

**Overlap.** Keep the live native copier running on machines with an existing native checkpoint. Compare bridge coverage on this path without replaying duplicate messages into memory or replacing authoritative Desktop versions. Keep capture independent of a failed optional import, stale checkpoint or unavailable app. Use a single writer and the existing archive, no migration, no new archive table. Check access revoked and reconnect. Keep prior exports, citations and call details readable. Preserve native call coverage until a subsequent comparison establishes actual completed-call records. The stock bridge lacks trustworthy completed call events and exact unread counts. Do not promise either. Reassess coverage after 30 days of overlap before removing any existing reader.

**History.** Provide an optional Mac action in the historical import flow for connected WhatsApp, guiding install, opening Desktop, linking the same account, granting access only there if needed, starting a resumable local copy, and reporting progress, success, empty, retry or skipped state. Use existing setup helper and archive worker boundaries. Scope to the fixed app store, no arbitrary paths or automatic model backfill. Offer only older data, skip known IDs and handle unrelated accounts explicitly. Keep the existing export importer. Show actual holdings and keep explicit How far back consent separate. Improve initial bridge history within the phone's limits on new links, never relink existing users or promise full history. Test permission denied, no store, no chats, existing archive, duplicate import, resume and optional failure while linked.

**Rollout.** Synthetic SQLite and host tests, Mac setup and phone consumer checks, Windows regression checks. Live comparison is read-only and aggregate only. No account actions, new data permissions, writes to live archives from a checkout or sends for proof. Review the exact integrated head before main. Roll back code while preserving archive and checkpoints if capture regresses.
