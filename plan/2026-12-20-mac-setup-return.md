# Return to Mac setup and finish source selection

The pilot got past the Git failure, then saw Connect 7 after Google consent and Connect 6 with Google unticked. The released helper saves those six choices in an isolated home. The UI currently treats delayed integration reads as another request to connect, with no progress while saving.

- Show Life in the Dock while setup is open. Bring that window forward after Claude, ChatGPT and Google return. Never reopen a closed window on a late callback.
- Show a single busy state through browser sign-in and local saves. Never start overlapping saves. Treat a confirmed settings write as a saved choice, keep it distinct from a working integration, and don't offer the same consent again on stale reads. Keep failures visible and allow continuing with unfinished sources. No new scopes, account or data changes outside the requested choices.
- Test the six-source case, stale reads, duplicate taps, declined sign-in, continuation and focus with synthetic inputs. Exercise a signed private build and land on main. Real OAuth stays with the pilot.

Keep Skip for now visible beside Connect with any selections, including stale off rows and failures. It advances without consent or writes, preserves saved choices, and is the sole action when nothing is selected. Test skipping with ticks. A single busy state guards all edits during sign-in, save and refresh. Progress stays visible beside the actions. A confirmed save removes that ID from the Connect count even if the integration still reads off. Only a fresh integration result can show working. Restore the prior activation policy when setup closes.

## Additional pilot reports

- Offer Full Disk Access on the sources page before WhatsApp. Save the active page before leaving for System Settings. Restore on relaunch even when paired and let reopening Life return to setup. Show progress and confirmation for WhatsApp Enable even with a delayed gateway. Show what first-time messaging setup installs, elapsed wait, available progress from the helper and an exit, without invented percentages.
- Separately extend the existing Share setup progress control and closed event schema to Mac during unfinished setup, with a visible opt-out before reporting, no new destination, no user content or arguments. Report step, operation outcome and time, including stalls. Stop at pairing or opt-out. Verify fake captures and document the new platform. No real pilot events during tests.

## Keep setup current

- Distinguish checking cloud folders, a failed read and an empty result. Repeat the check in place while empty and on demand. Explain where to enable sync. Keep the existing backup and key writer unchanged.
- Start the setup refresh loop independently of optional helper reads. Observe the supervisor's confirmed phone pairing on the QR page without waiting for unrelated status calls. Offer a manual recheck and explain the address comes after pairing. Do not treat a tap as proof or mint another code to check.
