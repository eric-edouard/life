# Return to Mac setup and finish source selection

The pilot got past the Git failure, then saw Connect 7 after Google consent and Connect 6 with Google unticked. The released helper saves those six choices in an isolated home. The UI currently treats delayed integration reads as another request to connect, with no progress while saving.

- Show Life in the Dock while setup is open. Bring that window forward after Claude, ChatGPT and Google return. Never reopen a closed window on a late callback.
- Show a single busy state through browser sign-in and local saves. Never start overlapping saves. Treat a confirmed settings write as a saved choice, keep it distinct from a working integration, and don't offer the same consent again on stale reads. Keep failures visible and allow continuing with unfinished sources. No new scopes, account or data changes outside the requested choices.
- Test the six-source case, stale reads, duplicate taps, declined sign-in, continuation and focus with synthetic inputs. Exercise a signed private build and land on main. Real OAuth stays with the pilot.

Keep Skip for now visible beside Connect with any selections, including stale off rows and failures. It advances without consent or writes, preserves saved choices, and is the sole action when nothing is selected. Test skipping with ticks. A single busy state guards all edits during sign-in, save and refresh. Progress stays visible beside the actions. A confirmed save removes that ID from the Connect count even if the integration still reads off. Only a fresh integration result can show working. Restore the prior activation policy when setup closes.
