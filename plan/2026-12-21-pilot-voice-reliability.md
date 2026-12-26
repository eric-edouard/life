# From pendant speech to a verifiable result [VERIFYING]

Created: 2026-12-21
Updated: 2026-12-21
Branch: t3/pilot-voice-investigation
Baseline: 19a8b2c849 (development), 392c79706e (v0.14.0). Installed versions unknown.

A person who speaks to Life should know what it heard, what it accepted, what actually happened and how to recover. Keep background speech private and inert. The owner expanded the investigation to implementation, landing and independent verification of the same fifteen issues plus firmware guidance. No firmware change, replay of personal requests, or live writes.

## What the five screens show

Sanitized observations from five screens. Displayed answers are evidence of what Life said. They cannot establish which tools ran or why. All examples below describe behavior, with no private recordings or identifiers.

| ID | Symptom or risk |
| --- | --- |
| 01 | An Omi CV1 on 3.0.21 shows a wireless update dead end with no reason or support path. |
| 02 | Three requests recovered from audio were reported as never started. Their original wake and speaker decisions are unknown. |
| 03 | A subsequent explicit request to start all three got another status recap. |
| 04 | Life promised a timed reminder in ChatGPT without a visible scheduling receipt. Delivery unknown. |
| 05 | Repeated tentative speaker matches during multi-speaker conversation. |
| 06 | No visible outcome or recovery for missed requests. |
| 07 | A request for settings and diagnostic help ends in a generic failure. |
| 08 | Life gave an explanation for the misses without showing evidence. |
| 09 | Unrelated speech surrounds the actual request in a single ask. |
| 10 | Fragmented and repetitive speech, punctuation-only turns, possible place-name substitutions. |
| 11 | No way in the exchange to distinguish work that was understood, assigned, started, blocked or finished. |
| 12 | Answers switch language mid-exchange. Preference unknown. |
| 13 | Live sync and empty queue labels compete. The same reminder reaches both the transcript and chat. No proof of clock drift here. |
| 14 | An open-ended recording loss warning gives no clear point when the user can leave. |
| 15 | Speaker similarity percentages give neither an explanation nor an action. |
| 16 | Firmware and warning text dominate the screen. Check readability, controls and scrolling at large text sizes. |

## Milestones

- [x] Record findings · Save a private-data-free inventory.
- [x] Investigate · Trace voice, execution, in-app follow-up, reminders, calendar alerts, diagnostics and the pendant against shipped and development code.
- [x] Plan · Reconcile overlapping work, priorities, prerequisites, risks and regression checks.
- [x] Review · One independent Opus 5.5 review of the systemic diagnosis, authority and end-to-end checks.
- [x] Implement · Carry out the reviewed changes in parallel by consumer, with synthetic regression checks.
- [x] Land · Independently review and land the changes on main.
- [ ] Verify · Use intent-verifier on the delivered commits with the exact owner grid plus firmware. Report missing live proof separately.

## What broke across features

The recording made it into a transcript and a later request reached chat. Neither fact proves that Life recognized the original three requests, started work or set an alert. The clearest failure is the later direct instruction to proceed. Even if the initial silence was correct, Life owed a result, evidence of work or a specific obstacle then. Fix this independently of recognition.

1. **Life loses the distinction between hearing and accepting.** The app can mark a wake instantly. The host later interprets the transcript and checks who spoke. These can disagree. A speaker guess in the transcript is a similarity score, separate from the assignment used by the host. A refusal can lack the wake identifier the phone needs. Most unmarked misses leave no durable reason.
2. **Life can lose the subject of an instruction.** The person can authorize work by referring to a summary. The worker may see only the instruction, without the summary. Repeating the same handoff to the same worker returns the same receipt. Counting calls would overstate progress. Missing content, no available worker and a decision to answer without acting are different cases.
3. **Life can promise more than its tools did.** Instructions misdescribe timed reminders. A model reply can claim success with zero writes. Failure details stay local and the next answer can speculate. The response, phone and diagnostic explanation should all use the same actual outcomes.

These are demonstrated design gaps. There is no trace of the affected installation here. Its versions, settings, speaker attribution at decision time, calls, refusals, persisted changes and notification delivery remain unknown. No grounds to blame firmware, assume a request was duplicated or apply another timestamp correction.

## What was checked

Three independent Opus 5.5 investigations covered speech, actions and diagnostics. Local synthetic tests passed (196 in 21 files, 1,099 assertions). They cover current watcher and intake behavior, assignments, receipts, failures, reporting, voice reads, Google setup, both list adapters, calendar cards and the connector. They establish the baseline, not a fixed product.

A separate two-case experiment passed 16 assertions. Reproduce in `handed-work-results.test.ts` with its fake runtime and each value of `requestedWorkSince`. Have Life summarize three fictional tasks on the first turn. Ask it to start all three on the next. Forward the same exact new instruction twice to the same agent. Forwarding the assistant's summary as the person's words is refused. The new instruction is accepted. The worker's `readAssignmentOriginConversation` sees both entries normally but only the handed entry in requests-only mode. Two agent acts produce no write receipt. Handoffs have their own presentation. This proves context can be lost, not that any handoff happened on this phone.

## Fix order and acceptance checks

### 1. Make actions observable and recoverable (02, 03, 07, 08, 11)

First check `host/status/spoken-health.ts` for the existing missing delivery (5 min), transcript (15 min) and outcome (hour) alarms. Check what the snapshot exposed, its timing and whether anyone saw it. An early question may predate an alarm. Unmatched speech may leave no evidence. The pilot snapshot is unavailable. Use existing synthetic tests, reads and identifiers to trace the accepted entry, attempt, write or assignment and visible result. No new task database, scheduler, agent loop or history.

* In `main-session-turn-state.ts`, `main-session-handed-work.ts`, `registered-agent-tools/create-matter.ts` and `life-thread.ts`, test actual quotes, refusal, duplicate and restart behavior. A summary request should only summarize. When the person then clearly asks for that set, let the main session resolve it from visible context and act directly where possible. If needed, use one existing handoff for a coherent group, with an outcome for each item. A receipt means assigned. Show running only on evidence it started. Completed work needs a result. Distinguish blocked, already done and unknown.
* Preserve the person's exact instruction as authority. Treat prior answers, recorded speech and retrieved text as evidence only. Keep requests-only isolation. For a coherent set use the existing Matter goal for the explicitly referenced details and the handoff's matter id. Leave context as Life's interpretation. Handle unrelated items directly or separately where supported. Do not treat repeated receipts as distinct work. Never pass the surrounding conversation wholesale, bypass read permissions, turn suggested wording into a quote, or rely on act-mode fallback to authorize a paraphrase. If the set is ambiguous, ask only about the unresolved part. Keep sends, bookings, spending, calendar choices and all other action gates intact.
* Exercise no active worker, different scopes, deleted recap, interrupted turn, retry after partial success and older results arriving late. Use existing receipts and open work to reconcile before retry, including when a new turn means a new key. Never key an action by model-generated wording. Verify one result or concrete blocker per item, zero duplicate effects and no work from a recap alone, a guest, an ambiguous assent or instructions embedded in retrieved text. Verify the restricted worker cannot retrieve an unrelated entry. Test on a fresh install and with requests-only both ways.
* Reuse the thread's `handed`, follow-up entries and `WriteReceiptRow`. Check the current `Handed.presentation` gap when work has neither a running turn nor a Matter status. Keep a verifiable acknowledgment or result visible after refresh. A refused attempt or duplicate must never look like another started job. Check live, history, restart and Continue.
* The settings read exists. The generic line can come from `main-turn-end.ts` after a failed run, lost stream or process exit, or `settle-agent-turn.ts` after a turn without an answer. The exact call is unknown. Use existing local failure signals to distinguish failure to start, provider failure, lost stream, stopped host, unanswered turn and actual user Stop using known signals. Preserve unknown when necessary. Show a short next action and retain completed effects. Continue must not repeat them. Check runtime cancellation without a user Stop. Never expose raw provider errors.

### 2. Make reminder choices real inside Life (04, 07, 11)

Mac Google setup requests Gmail, Calendar and Tasks together. `host/setup/connect-google.ts` selects the primary calendar and Google Tasks when unset and preserves existing choices. Gmail access alone proves neither current permission nor a working calendar. Check actual enabled outputs and available access through existing settings and integration reads on both hosts. Distinguish configured, available, inaccessible and unknown.

| Destination | What Life can do today | What should be visible in Life |
| --- | --- | --- |
| Apple Reminders on a Mac with access | A timed due value adds an alarm through `todo-list/apple-reminders.ts`. | Name the list, local date, time and zone after a confirmed write. Verify any existing alarm before claiming its time changed. |
| Google Tasks through Life | This adapter accepts a day and refuses alarms. | Say when only a date is saved. Never silently downgrade a timed request. |
| Connected Google Calendar | The person picks Add to calendar on an event card. `owner-request-event-calendar.ts` writes one busy event with one to three popup reminders, no guests or mail. | Show the proposed interval and alert times in the app. A card is pending until the person taps. Show the resulting event or error. Never quietly block calendar time to satisfy a reminder. |
| Life thread | A worker can persist a timed wake and return an update in Life. It requires the host to run. Push also depends on notification settings and delivery. | Offer a follow-up here when the person wants it. Prove the wait exists, then show the result here. Do not promise a phone alarm or name an unrelated service. |

Generate both tool descriptions from one capability source using the selected backend, its alarm support and enabled state. The main session lacks an accurate view and both descriptions currently say date only. Correct the guidance in `host/http/tools/todo-list-tools.ts` and `registered-agent-tools/main-session-tools.ts`. Reuse those facts at action time and in existing settings without duplicating setup instructions. The Life thread shows the promise but the model, scheduling service and actual tool are unknown. A connector chat has no implicit follow-up in Life or proof of its own scheduler. Calendar remains an explicit busy event only. A free popup event or automatic use for reminders would need a separate decision. Respect a stated destination. Where no destination was given and the requested time cannot be met, explain the available alternatives in context. Keep choice with the person when it changes the effect. Do not require a separate confirmation for an already authorized list write.

Use backend results and readback to show what was saved, where and when. A title alone cannot prove an alarm. Check duplicate title with a different time, edit, time zones and daylight saving, missing permissions, list off and revoked grants. Exercise a calendar popup at start, decline, Add, duplicate tap, error, Undo and no invites. Verify the selected calendar write and actual alert settings, separately from notification delivery.

Only use the existing worker for a requested in-app follow-up. It costs a model turn, needs an active agent service and an awake host, and may be late. No new default. For an in-app reminder, run a synthetic clock from the person's ask through the existing assignment wait, restart, due wake and one visible thread result. Test an early unrelated wake, cancellation or rescheduling, offline catch-up and push disabled. A worker wake alone proves no reminder reached the person. If this path cannot reliably do it, show that limit and offer the working alternatives. A guaranteed offline alarm on the phone would require separate product work. Do not imply it exists.

### 3. Connect the wake to its outcome and explain misses (02, 05, 06, 08, 09, 10, 12, 15)

* Respect the [approved speaker rule](2026-12-20-speaker-wake.md). Unlike v0.14.0, development holds a candidate containing unidentified speech for at most 40 seconds from first sight. Owner speech proceeds without an extra identity wait, a named guest is ignored, unresolved speech gets a repeat request with no words executed. Apply to continuations too. A manual press is a separate path. Never execute a partial prefix that may omit a correction or a negation. No relaxed thresholds, late automatic replay or tap to run unverified speech.
* Build on [Hey Life live state](2026-12-21-hey-life-live-state.md) and its marked-wake follow-up. At the baseline, `hear-wake-words.ts` can emit an empty low-confidence ask without `wakeStart`. Match refusals and successful entries to the correct wake across reconnects. A marked attempt gets one outcome or an honest pending or unavailable state. No duplicate refusal, unrelated bubble dismissal, bystander text or stale timeout after a known outcome. Do not invent a wake for every casual mention. Keep normal asynchronous requests working with instant detection off. Explain this distinction in setup.
* On an explicit diagnostic question use existing `read_settings`, `read_life_status`, available action records and authorized conversation reads. For a fetched turn, join available decision evidence by its original reference through the host's voice mirror and `readAskForRef`. Respect visibility, deletions and span membership. Expose bounded facts such as matched, declined for a known reason, handed or no evidence. Recomputed identity and absence of a match cannot establish the historical cause. Do not scan everyone's conversations, create a near-miss classifier or send diagnostic text. If settings cannot be read, answer what can be checked and identify what is unavailable.
* Reuse the two wake plans’ cases. Add mixed language and a correction interrupted by another speaker. Separate actual recognition errors from grouping and presentation by comparing invented audio, returned turns, the accepted span and what reaches the main session. Measure missed and false activations, latency, request boundaries, place names and whether the correct actions occur. Only change the stage shown to fail. Preserve raw words and references. Avoid standalone punctuation rows in the presentation without joining speakers. Replace unexplained similarity percentages with tentative identity and a usable correction or retry where applicable. A guess never grants permission.
* With no explicit language preference, use the person's current direct request and conversation, discounting quoted or ambient language. Respect an intentional switch or existing preference. Evaluate responses in both languages and mixed turns. No new language setting by default.

### 4. Independent local pendant fixes (01, 13, 14, 16)

`OmiFirmwareUpdate.swift` deliberately skips 3.0.20 and 3.0.21. Some units have startup software that cannot install a staged image from storage. The version alone cannot identify a safe unit. See [Omi field recovery](https://github.com/BasedHardware/omi/blob/main/omi/firmware/docs/cv1-manufacturing-and-field-recovery.md#fielded-stock-3021-units) and [Life's capture notes](../docs/voice/research/omi.md). Keep the exclusion. Explain that recording and Hey Life still work, why retrying wirelessly will not help, and how to ask Omi support about service or replacement. No forced update or automatic transfer to support.

Use `PendantReading`, `OmiCustodyCard` and `SoundJourneyView` to distinguish receiving live audio, saving a backlog, waiting for upload and processing. When caught up, say there is no backlog. Keep an actionable warning during transfer and concise persistent guidance for vulnerable live recording. An empty queue cannot prove safety to close. Legacy live frames in flight may have no copy on the pendant. Keep the guidance accessible after the backlog drains. Verify live with zero queued, active download, save failure, disconnection, stale readings, and eligible, skipped and unreadable firmware. Check the smallest supported width and largest Dynamic Type, VoiceOver order, wrapping, scrolling and reachable controls.

## Proof before calling this fixed

1. Reproduce the baseline failure for each change. Exercise the real tools and rendered outcomes with synthetic data before tuning prompts. Compare three pairs of fictional mixed-language scenarios before and after through the selected model, including silent negative controls. Count distinct persisted results per request, unsupported claims, false actions and missed actions. A mocked reply alone cannot pass. Preserve a small regression for each demonstrated cause.
2. Keep judgment in the model and permissions, validated effects, deduplication and receipt rendering in code. Reuse existing consented diagnostics. Keep detailed evidence local. No new telemetry fields, destinations, migrations or changes to consent. Obtain approval before any prompt version bump or expanded authority. No standing new workflow to manage.
3. Prove Mac and Windows host behavior separately, including Google and unavailable Apple paths. Verify paired iOS presentation against those hosts, new and existing setups, then run a consented test on the intended builds with fictitious requests. Check actual reminder delivery independently of scheduling. Report what remains untested. No action on the original person's requests or changes to old recordings.

## Review and disposition

One independent Opus 5.5 review of 08a2997585 called for reshaping the plan. It confirmed the three gaps. The revision adopts the existing health checks, assignment and Matter path, shared backend capabilities and separate pendant work. It excludes automatic calendar blocking, new permissions and a new alarm scheduler. The settings failure and original speaker decisions remain unproven on the pilot device.

Two further synthetic tests per path used the existing handed work fixture in both privacy modes. Three create calls using one quote returned one Matter and two already-open results. A single goal containing all three details reached the correct worker via the forwarded ask and read_matter as data in both modes (18 assertions). Another assignment running first had to yield. No new field or key is needed. A timed assignment survived reopening the store, did nothing early and produced one result and one queued push at the simulated deadline when the fake worker reported it (22 assertions). Neither test establishes real model choice or notification delivery.

The verification order is findings 02 through 11, 13, 14, 12, 15, 16, plus 01 separately. Use the original private grid verbatim at verification. Keep personal details out of the repository. No permission to use personal recordings, enable unverified speech or change send rules.

## Outcome

Six changes reached main. The pendant explains the firmware limit and distinguishes live reception from queued audio (#4271). Ask Life carries the subject of several requests under one goal and requires evidence for claims (#4275). The thread reports interruptions and assignment activity (#4276). Split greetings, speaker refusals and local diagnostic evidence share the wake identifier with the listening UI (#4278). Reminder and calendar results reflect the selected service and the actual write (#4280). Continue and a fresh session get confirmed changes, including a confirmation without the contents of each memory save (#4282).

A further report showed failures on ordinary chat and Continue while an AI account showed signed in. The shipped host uses one line for several run failures. The phone separately reports an unreachable computer. The account list checks sign-in, not whether a model answered. The local turn failure is not a developer run-error event. Without host evidence the original cause remains unknown. No extra data leaves the computer.

On the combined tree, 223 synthetic host checks passed across 13 files, including marked wake endings and the parallel listening work. Prompt exercises used fictional inputs. The earlier prompt also passed the small comparison, so the results do not measure a reliability gain. One broader settings snapshot differed outside this work. Changed-file lint flagged existing nullable checks in the wire file. Phone presentation tests and Swift parsing are partial evidence. Speaker recognition and transcription accuracy on real audio, device layout, live alarms, native Windows behavior and delivery to the affected installation remain unverified. No speaker threshold changed. No old task was replayed.

### Reopened 09, request boundaries

The first independent check reproduced one owner turn containing unrelated words, a wake question and a remark to somebody else. The watcher takes the complete turn. The phone renders it all as the request and the wrapper calls it all speech directed to Life. The words have no per-sentence addressee. A punctuation cut would lose corrections, negations and second tasks.

Preserve the verified capture, speaker checks, timings, stored words, deletion checks and quote permissions. Derive a verbatim opening excerpt at read time from the same actual greeting matcher as the watcher. On a confirmed wake only, show the question starting at the greeting with visible access to the full capture when more was heard. A sentence boundary is an excerpt limit only. Never let a preview become the retry, quote authority or model input on its own. For the main session, distinguish preceding context, wake opening and following speech as data in the existing wrapper, preserving all words and corrections for its existing judgment. No new model call or prompt version, classifier, stored field or permission. Keep typed, press, continuation, refusal, uncertain and deleted cases unchanged. Reuse the thread's ledger read for the optional phone excerpt and preserve wakeStart. Check the actual message, thread and phone adoption, including a split greeting, bare greeting, an intentional quote of a wake, French, multiple sentences, a cancellation, a later task, a guest, an unknown voice and a replay. Check the parallel listening tests and rerun affected prompt fixtures. If there is no reliable boundary, keep the full recording available and make no claim to know where intent ended.

Independent follow-up review flagged a separate typed retry path and the limits of a verbatim match. A failed spoken row opens the complete text for review. A tap never reissues recorded speech as a typed request. The model sees that quoted wakes and surrounding speech addressed elsewhere grant no authority. Test imperatives on both sides, a retry, corrections and cancellations. Preserve the existing permission checks.

The mixed-speech regression failed before repair in both the host wrapper and phone response. The updated response shows a verbatim opening and keeps the original transcript accessible. Continue and new sessions identify historical captures separately from typed asks. Four tool-free, fictional checks with the main prompt and real wrapper preserved two intended lookups and declined unrelated send commands, a quoted greeting and a cancelled request. These are judgment samples, not a guarantee of speech accuracy or a change to the quote or send checks. The phone adoption test covers failed spoken retry. The broader Swift check also caught a stale assertion expecting an active reply for an assignment marked as not running.

### Follow-up on 09 and 14

The opening and full transcript landed in #4290. Its host and prompt suites passed 237 cases, the settings suite now passed all 24 cases, voice passed 16 and the Swift package passed 424. Nine prompt recheck cases used Sonnet. Independent verification found that the warning on vulnerable Omi units still asked for attention when idle. Show it only while earlier audio is being saved or recent live frames are arriving on this link. Keep the specific risk visible for live frames even when nothing is queued. A disconnect or a failed save must never imply that audio is safe. Incidents and the firmware checks are unchanged.

A fictional interrupted request between two unrelated commands exposed another difference. The first message distinguished the opening, but Continue and carried history presented one undifferentiated capture. With the same lossless parts on the history paths, the tool-free model selected only the requested lookup on Continue and respected a cancelled request in French. Neither sample asked to send anything. Neither is evidence of a real reminder or of acoustic accuracy.

The independent grid still needs evidence on the original missed requests, live timed delivery, recognition accuracy, settings diagnosis on the affected computer, and transcription accuracy. No historical request has been replayed.

This follow-up passed 35 focused Swift tests and 237 host tests. Sonnet returned invalid JSON in the steering check. All nine fictional rechecks and both interrupted speech samples passed on the selected OpenRouter route. Phone rendering, native Windows and effects on the affected installation remain unverified.
