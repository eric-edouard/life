# Gemini plan review: PR D (9 Dec 2026), PLAN BLOCKED (7): apply all

Blocking
1. Expanded notification: build explicit draft-ready actions in NotificationViewController when DraftReadyNotification.keptKey is present (Later omitted or dismiss-only on suggestions); IncidentNotifier routes Edit… to open; answerSuggestion refuses send when asksFaceID && category == "life.suggestion.send".
2. Suggestion send: fromSuggestion is the "sug_…" string (§4.6); 1-bubble drafts as text (+translation), 2–6 as bubbles (+translations).
3. AskField.upload keeps a local copy only when owner is not .chat(_) (SECURITY S1).
4. Add ChatStrip.swift, ActionState.swift, AnswerWords.swift to D: DraftDelivery is sent only when the last bubble is confirmed (a `stopped` is never .sent), notificationOutcome surfaces partial stops, textRuns reads bubbleWords[0].
5. LifeStore.commitDraftEdit returns String? (the edited card's ref); RootView.send() passes mayQueue from SendTap.of (false for chat-draft cards).
6. D writes philosophy picks P4 and P5 too, ChatHead's P5 tap/menu in DraftBlock.swift, and updates thread-covers.test.ts to allow MessagingTab's .safeAreaBar.
7. ReadAlongSource.seekTime(ofWord:) in seconds: Double(words[i][0]) / 1000.

Should
- PlaybackStore keeps the chosen rate across pause/resume/seek (defaultRate or playImmediately(atRate:)).
- FaceIDRow notes the change only when PhoneSettings.setFaceIDBeforeSend succeeds.
- AskFullScreenView resets `tapped` when answerTapped cancels.
- project.yml Face ID usage text covers in-app sends.
