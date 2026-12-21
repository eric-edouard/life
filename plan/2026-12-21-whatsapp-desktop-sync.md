# WhatsApp Desktop recovery and first copy [REVIEWING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/whatsapp-desktop-recovery

A linked sending account and pictures can coexist with a missing Mac chat database. After linking Desktop, the first copy can take many passes. A healthy reader still gets the same troubleshooting help. Blank previews at a common time can crowd out conversations. The native copier stores message date and observation date separately. The incident's actual row types and the cause of Desktop sign-outs are unknown.

## Milestones

- [x] Recovery · Use the existing integration and network reach on the Mac menu, setup and phone notices. With permission and an enabled native reader, check for the expected local file without touching protected paths when permission is missing. Explain missing chat history promptly, distinguish a failed copy, prompt to link Desktop only if it shows QR, keep permission and sending-only recovery separate. Verify missing, denied, first copy, failed, restored and sending-only cases.
- [x] Progress · Reuse the first-copy checkpoint and existing integration progress and holding lines for count saved so far and loading. Distinguish an initial copy from ordinary overlap work. Avoid guessing a total or calling a primary key or unread badge a count. Keep hot reads cheap. Show progress on the phone via existing status paths. Test partial, done and unavailable data.
Order moved to a separate investigation in Revision 3. No ranking change here.
- [ ] Verify · Focused synthetic host and Apple presentation cases, review and delivery through the normal door. No private records, telemetry changes, reset, forced relink or new wire fields. No claim of live recovery or fix for WhatsApp signing itself out.

## Revision 2 after independent review

Supersedes the Order filter and the initial assumption about relinking. No private histogram is available. The list alone showed a newer, empty unmapped record ahead of real conversation in a synthetic run. Empty alone cannot decide relevance.

* Use WhatsApp Desktop's own ZWACHATSESSION.ZLASTMESSAGEDATE per chat as independent evidence for the list. Only correct a contentless latest row (text fallback kind with no trimmed text, file, sticker, link, call, reply, reaction, edit or deletion) strictly later than the latest positive session date across aliases. Prefer an actual earlier archived message at the native date (match to second) with a usable preview. Fail open for missing, zero, stale or conflicting evidence, unmatched dates and unsupported-only chats. Fall back to an honest unavailable preview for blank rows. Preserve all records, pages, search, lastIncoming (draft freshness), read receipts and native unread counts. Verify a later unmapped message at the native date, no session, media, equal timestamps, aliases, a missing earlier message, an earlier real message behind many blank rows, and retained page history. No guessed type exclusions.
* In a synthetic replacement the prior high key skipped a previously unseen old message. Start a bounded fresh copy from zero if the old cursor exceeds the current top. For replacements also compare a file identity (filesystem number, inode and creation time, no path) in the existing checkpoint when available, so equal or larger replacements are covered. A pre-existing checkpoint without identity cannot prove replacement, so also start one bounded scan to establish coverage on initial adoption. Use normal append-only copier, no archive change or migration. Do not lose edits, deduplication, deletion placeholders, in-flight work, or advance through a failed slice. Test replacing, re-opening, a partial copy and resuming, unchanged reruns, null keys and prior versions. Use first-copy state only on a real outstanding copy. Show archived record counts as such, never estimate a total. Preserve permission checks and Windows behavior.
* The Mac cannot see a QR code. Say that the reader cannot find local chats and advise linking Desktop conditionally if the person sees a code. No logout detection or raw database messages.

## Revision 3, delivery scope after independent review

Deliver Recovery and Progress first. No changes to the archive writer, cursors, events or sorting in this change. Use existing integration holds/backfill and network reach with a short cache for the in-progress count on Mac. Phone list and settings should show the same information on refresh. Keep native details specific to macOS. Cover disabled, permission, missing, first copy, failed, resumed, read-only and healthy using synthetic data. Preserve optional sending setup. Do not collect diagnostics from a real store.

Order remains open. A content-free comparison of native dates and record classes on an affected store with its owner's consent is needed before changing rank. Preserve the actual time and all blank records. Give a blank WhatsApp preview an honest unavailable label. No marketing or emptiness filter.

Replacement recovery remains open. Synthetic copies demonstrated both a lost old message and zero additional versions on an unchanged re-read. Neither proves replacement here. A safe follow-up must keep recovered history out of live arrivals and bounded poll windows, distinguish null-stanza keys across stores, drop obsolete lap cursors and preserve edits and deletes. Require identical replacement to add nothing and recovered history to show on its page without waking agents. Never reset a live checkpoint by hand.

## Revision 4, explicit display cases

No change to Descriptor.missing or readySources. Gate the Mac descriptor's storeAbsent probe on enabled and Full Disk Access. Represent absence as a dedicated source health failure even with existing history. The integration's existing holds and backfill carry progress, never the reach row. Read first-copy state in the source (fresh present, no completedAt). Use a short-lived holding while copying and refresh on completion. Counts are archived records including versions. Copy failure detection retains the existing incident delay, up to one hour. No new preview label in this slice.

Each row describes both the Mac menu and setup, and both phone list and settings. Verify facts through health and reach plus presentation, including no count-only reach movement.

* Disabled has no probe, off and no notice. Missing permission comes first, waiting on user and signed out with access guidance only.
* Absent file is broken and down, existing archived history stays readable. Say to open Desktop and link if a code appears. No sending sign-in for this issue.
* First copy is connecting and shows waiting or copying with saved records as available. On a failed copy, broken and down with retry guidance, no raw error. On resume use the current state.
* Sending only unavailable keeps read-only reach and its own reconnect. Healthy is working and ready with holdings in the menu and settings, no troubleshooting notice. No Mac probes for the Windows linked reader.

In integrationHealthOf use a WhatsApp-scoped rule on storeAbsent after disabled and access checks but before the existing Photos storeAbsent + missing branch and awaitingArchive, returning broken with a fixed Desktop recovery line there, regardless of missing. Photos stays waiting on user.

## Outcome

The host and phone now use the same source health for Desktop recovery and progress. The focused synthetic checks passed (129 tests). Changed Swift files parsed but were not built or tested on a device. Native Windows and a real relink remain unverified.
