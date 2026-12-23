# thin-phone

The server-side rules a thin client renders by, so a phone that labels nothing (the Android app)
gets the same speech fragments the iPhone makes on the phone: a deliberate port of Kit's rules, kept, not a leftover
(owner's decision, 8 Dec 2026: Android is in the pipeline). `pages.ts` stores a thin phone's raw pages;
`limitless-page.ts` reads a Limitless Pendant's (an Omi's record is read in `page-rules.ts`);
`page-processing.ts` labels (`page-labels.ts`, Silero in `vad-worker.ts` through `page-audio.ts`) and cuts them by
`page-rules.ts`. A change to Kit's capture rules changes `page-rules.ts` with it: `fixtures/pages` is read by
`page-rules.test.ts` and Kit's `PageProcessingParityTests`. How it runs: `docs/voice/processing.md`, "Phones send pages".
Life sends the calls it hears on the Mac the same way (codec `computer`, `computer-calls.test.ts`).
