import Foundation
@testable import FieldDictation
@testable import ServerAPI
import Testing

@Test func onlyWhatNeverReachedThePaidStepMayGoAgain() {
    let server = { (status: Int) in ServerClient.ClientError.server(status: status, code: nil, message: "") }
    let busy = ServerClient.ClientError.server(status: 503, code: "identity_busy", message: "")
    #expect(DictationFailure(busy) == .notReached, "the route said busy: nothing billed")
    #expect(DictationFailure(server(503)) == .notWritten, "a bare 503 may come from anything in between")
    #expect(DictationFailure(ServerClient.ClientError.notPaired) == .notReached)
    #expect(DictationFailure(URLError(.cannotConnectToHost)) == .notReached, "it never left the phone")
    #expect(DictationFailure(server(502)) == .notWritten, "Thai words missing")
    #expect(DictationFailure(server(400)) == .notWritten)
    #expect(DictationFailure(URLError(.timedOut)) == .notReached, "the server answers the same bytes from its hearing")
    #expect(DictationFailure(URLError(.networkConnectionLost)) == .notReached)
}

@Test func theAnswerOutwaitsTheServersSlotWaitAndItsHearing() throws {
    let client = ServerClient(server: { URL(string: "https://wire.test") }) { "t" }
    let request = try client.dictationRequest(isPreview: false)
    #expect(request.url?.path() == "/dictation/composer" && request.httpMethod == "POST")
    #expect(request.timeoutInterval > 60 + 120)
}

@Test internal func emptyDictationKeepsTheComposerDraftUnsent() {
    for words in ["", "  \n"] {
        let empty: Dictation.Landed = .init(.init(text: words), sends: true, recoveryID: nil)
        #expect(!empty.shouldSend(to: .composer))
        #expect(empty.shouldSend(to: .field))
    }
    #expect(Dictation.Landed(.init(text: "hello"), sends: true, recoveryID: nil).shouldSend(to: .composer))
    #expect(!Dictation.Landed(.init(text: "hello"), sends: false, recoveryID: nil).shouldSend(to: .composer))
    let unsure: Dictation.Landed = .init(.init(text: "hello", isUnsure: true), sends: true, recoveryID: nil)
    #expect(!unsure.shouldSend(to: .composer) && !unsure.shouldSend(to: .field), "he looks at them first")
}

@Test func dictatedWordsGoWhereTheCaretIsWithASpaceWhereAWordWouldTouch() {
    func insert(_ words: String, _ text: String, _ from: Int, _ to: Int? = nil, now: String? = nil) -> (String, Int)? {
        let start = text.index(text.startIndex, offsetBy: from)
        let end = text.index(text.startIndex, offsetBy: to ?? from)
        let now = now ?? text
        return DictatedText.inserting(words, into: now, at: (text, start..<end)).map {
            ($0.text, $0.text.distance(from: $0.text.startIndex, to: $0.caret))
        }
    }
    #expect(DictatedText.inserting(" the keys ", into: "", at: nil)?.text == "the keys")
    #expect(DictatedText.inserting("are here.", into: "The keys", at: nil)?.text == "The keys are here.")
    #expect(insert("keys", "The are here.", 4)! == ("The keys are here.", 8))
    #expect(insert("Keys", "the keys", 0)! == ("Keys the keys", 4))
    #expect(insert("door", "the keys, please", 4, 8)! == ("the door, please", 8), "a selection is replaced")
    #expect(insert("keys", "the keys", 4, 8)! == ("the keys", 8), "the same words over their selection still land")
    #expect(insert("  ", "same", 2) == nil, "no words, nothing lands")
    #expect(insert("here", "The keys", 4, now: "The kays")! == ("The kays here", 13), "changed text: at the end")
    let composed = "caf\u{E9} now"
    #expect(
        insert("today", composed, 6, now: "cafe\u{301} now")! == ("cafe\u{301} now today", 14),
        "a text equal as Swift compares it but not byte for byte takes nothing of the kept indices")
}

/// The crash of 21 Nov: Send empties the text, the field's caret stays where the last words ended, and the next run
/// kept that caret with the empty text. A caret outside its text, or inside a character, lands at the end.
@Test func aCaretLeftFromAnEarlierTextLandsAtTheEnd() {
    let earlier = "The keys are here."
    let stale = earlier.endIndex..<earlier.endIndex
    #expect(DictatedText.inserting("Hello", into: "", at: ("", stale))?.text == "Hello")
    #expect(DictatedText.inserting("there", into: "Hi", at: ("Hi", stale))?.text == "Hi there")
    let accent = "caf\u{E9}"
    let inside = accent.utf8.index(accent.utf8.startIndex, offsetBy: 4)
    #expect(DictatedText.inserting("now", into: accent, at: (accent, inside..<inside))?.text == "caf\u{E9} now")
}

/// A fake microphone and Mac: each `begin` and each ask waits until the test lets it go.
@MainActor private final class Rig {
    var begins: [CheckedContinuation<Void, Never>] = []
    var asks: [(ogg: Data, answer: CheckedContinuation<Result<String, any Error>, Never>)] = []
    var finished = 0
    var recordings = 0
    var ended: (@MainActor () -> Void)?
    var refused = false
    /// The last run's recording, alive only while something keeps the run.
    weak var recording: Recording?

    lazy var dictation = Dictation(
        begin: { ended in
            self.ended = ended
            await withCheckedContinuation { self.begins.append($0) }
            try Task.checkCancellation()
            self.recordings += 1
            let recording = Recording(Data("run \(self.recordings)".utf8))
            self.recording = recording
            return DictationRun(
                level: { 0.1 },
                audioSoFar: { Data("so far".utf8) },
                finish: {
                    self.finished += 1
                    return recording.bytes
                })
        },
        words: { ogg in
            .init(
                text: try await withCheckedContinuation { continuation in
                    Task { @MainActor in self.asks.append((ogg, continuation)) }
                }.get())
        },
        refused: { self.refused })
}

/// Waits for `condition` by the clock, not by a count of yields (a loaded Mac starves those first), and stops the test
/// when it never holds, so nothing after reads a run that never came (the "Index out of range" of #1215).
@MainActor func until(
    _ condition: () -> Bool, within limit: Duration = .seconds(30), sourceLocation: SourceLocation = #_sourceLocation
) async throws {
    let deadline = ContinuousClock.now + limit
    while !condition(), ContinuousClock.now < deadline { try await Task.sleep(for: .milliseconds(1)) }
    try #require(condition(), sourceLocation: sourceLocation)
}

/// #1215: a wait that never holds stops its test, so the read after it never indexes a run that never came.
@MainActor @Test func aWaitThatNeverHoldsStopsItsTestBeforeTheReadAfterIt() async throws {
    let begins: [Int] = []
    await withKnownIssue("the wait runs out") {
        try await until({ !begins.isEmpty }, within: .zero)
        _ = begins[0]
    }
}

private final class Recording: Sendable {
    let bytes: Data
    init(_ bytes: Data) { self.bytes = bytes }
}

@MainActor @Test func nothingKeepsARunsRecordingOnceItLandedOrWasCancelled() async throws {
    let rig = Rig()
    rig.dictation.tap()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.tap()
    try await until { rig.asks.count == 1 }
    rig.asks[0].answer.resume(returning: .success("the keys"))
    try await until { rig.dictation.landed != nil && rig.recording == nil }

    rig.dictation.tap()
    try await until { rig.begins.count == 2 }
    rig.begins[1].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.tap()
    try await until { rig.asks.count == 2 }
    rig.dictation.cancel()  // while the Mac's answer is pending
    try await until { rig.recording == nil }

    rig.dictation.tap()
    try await until { rig.begins.count == 3 }
    rig.begins[2].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.cancel()  // while listening: this closes it
    try await until { rig.recording == nil && rig.finished == 3 }
    rig.asks[1].answer.resume(returning: .success("dropped"))
    #expect(rig.finished == 3, "each run closed once")
}

@MainActor @Test func aRunPausedWhileTheMicrophoneIsAskedForClosesOnceAndItsWordsLand() async throws {
    let rig = Rig()
    rig.dictation.tap()
    #expect(rig.dictation.phase == .starting)
    rig.dictation.tap()  // let go during the permission sheet
    #expect(rig.dictation.phase == .writing)
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { rig.asks.count == 1 }
    #expect(rig.finished == 1)
    rig.asks[0].answer.resume(returning: .success("the keys"))
    try await until { rig.dictation.phase == .rest }
    #expect(rig.dictation.landed?.words == "the keys")
}

/// His report of 22 Dec: under half a second of dictation left him on the spinner for seconds. It closes at once.
@MainActor @Test func aRunStoppedWithinHalfASecondClosesAtOnceAndAsksNothing() async throws {
    let rig = Rig()
    rig.dictation.start()
    try await until { rig.begins.count == 1 }
    rig.dictation.stop(at: rig.dictation.runStarted + 0.4)  // before the microphone opened
    #expect(rig.dictation.phase == .rest)
    rig.begins[0].resume()

    rig.dictation.start()
    try await until { rig.begins.count == 2 }
    rig.begins[1].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.stop(at: rig.dictation.runStarted + 0.4)
    #expect(rig.dictation.phase == .rest)
    try await until { rig.finished == 1 && rig.recording == nil }
    #expect(rig.asks.isEmpty && rig.dictation.landed == nil && rig.dictation.problem == nil)

    rig.dictation.start()
    try await until { rig.begins.count == 3 }
    rig.begins[2].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.stop(at: rig.dictation.runStarted + 0.5)
    #expect(rig.dictation.phase == .writing, "half a second may hold a word")
    try await until { rig.asks.count == 1 }
    rig.asks[0].answer.resume(returning: .success("Yes"))
    try await until { rig.dictation.landed?.words == "Yes" }
}

@MainActor @Test func aRunPausedThenCancelledWhileTheMicrophoneIsAskedForNeverOpensIt() async throws {
    let rig = Rig()
    rig.dictation.tap()
    rig.dictation.tap()
    rig.dictation.cancel()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    for _ in 0..<100 { await Task.yield() }
    #expect(rig.recordings == 0 && rig.dictation.phase == .rest && rig.dictation.problem == nil)
}

@MainActor @Test func aCancelledRunsWordsNeverLandAndTheNextRunsDo() async throws {
    let rig = Rig()
    rig.dictation.tap()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.tap()
    try await until { rig.asks.count == 1 }
    rig.dictation.cancel()
    rig.dictation.tap()
    try await until { rig.begins.count == 2 }
    rig.begins[1].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.tap()
    try await until { rig.asks.count == 2 }
    rig.asks[0].answer.resume(returning: .success("old words"))
    rig.asks[1].answer.resume(returning: .success("new words"))
    try await until { rig.dictation.landed != nil }
    #expect(rig.dictation.landed?.words == "new words")
}

@MainActor @Test(arguments: [true, false])
func onlyARecordingThatNeverReachedTheMacGoesAgain(answer: Bool) async throws {
    let rig = Rig()
    let original = answer ? "composer:draft:call:answer:v1:called" : "composer:matter:m1"
    let current = answer ? "composer:draft:call:answer:v1:other" : "composer:thread"
    rig.dictation.recoveryTarget = original
    rig.dictation.tap()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    rig.ended?()  // the cap, a call: the run pauses on its own
    try await until { rig.asks.count == 1 }
    rig.dictation.recoveryTarget = current
    rig.asks[0].answer.resume(returning: .failure(URLError(.cannotConnectToHost)))
    try await until { rig.dictation.problem != nil }
    #expect(rig.dictation.problem?.fix?.title == "Try again")
    rig.dictation.fix {}
    try await until { rig.asks.count == 2 }
    #expect(rig.dictation.recordingTarget == (answer ? original : current))
    #expect(rig.asks[1].ogg == rig.asks[0].ogg, "the same bytes")
    rig.asks[1].answer.resume(
        returning: .failure(ServerClient.ClientError.server(status: 502, code: "transcription_failed", message: "")))
    try await until { rig.dictation.problem == .notWrittenRetry(rig.asks[0].ogg) }
    #expect(rig.dictation.problem?.fix?.title == "Try again")
    rig.dictation.fix {}
    try await until { rig.asks.count == 3 }
    #expect(rig.asks[2].ogg == rig.asks[0].ogg, "audio is never lost on 502; user can explicitly retry")
    #expect(rig.finished == 1)
}

@MainActor @Test func aRefusedMicrophoneSaysSoAndOpensNothing() {
    let rig = Rig()
    rig.refused = true
    rig.dictation.tap()
    #expect(rig.dictation.problem == .refused && rig.dictation.phase == .rest && rig.begins.isEmpty)
}

/// Back from the system's settings, the line goes only once the microphone is allowed, and nothing records by itself.
@MainActor @Test func aRefusalLiftedInSettingsNoLongerShowsAndOpensNothing() async throws {
    let rig = Rig()
    rig.refused = true
    rig.dictation.tap()
    rig.dictation.recheckPermission()
    #expect(rig.dictation.problem == .refused && rig.dictation.isRefused, "he came back without allowing it")
    rig.refused = false
    rig.dictation.recheckPermission()
    #expect(rig.dictation.problem == nil && !rig.dictation.isRefused)
    #expect(rig.dictation.phase == .rest && rig.begins.isEmpty)
    rig.dictation.markUnsure()
    rig.dictation.recheckPermission()
    #expect(rig.dictation.problem == .unsure, "another line stays")
}

/// The stream follows his voice: a quiet room is flat, close speech fills the bar, a syllable rises at once and a pause
/// falls away by halves.
@Test func aBarFollowsTheLoudnessOfItsMoment() {
    #expect(Dictation.bar(0, after: 0) == 0)
    #expect(Dictation.bar(0.001, after: 0) < 1e-6, "-60 dB: the room")
    #expect(abs(Dictation.bar(0.01, after: 0) - 0.5) < 1e-6, "-40 dB: soft speech, half a bar")
    #expect(Dictation.bar(0.1, after: 0) == 1, "-20 dB: close speech, a full bar at once")
    #expect(Dictation.bar(0, after: 1) == 0.5, "a pause falls by half")
    #expect(Dictation.bar(0, after: 0.5) == 0.25)
}

@MainActor @Test func aListeningRunSamplesItsMicrophoneIntoTheStream() async throws {
    let rig = Rig()  // its microphone hears 0.1: a full bar
    rig.dictation.tap()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { rig.dictation.levels.last == 1 }
    rig.dictation.cancel()
}

/// Each wait ends only when the test releases it or its task is cancelled, never on the real clock.
@MainActor private final class ManualWait {
    private(set) var waits: [AsyncStream<Void>.Continuation] = []
    private(set) var cancelled = 0

    func wait() async throws {
        let (stream, release) = AsyncStream<Void>.makeStream()
        waits.append(release)
        for await _ in stream {}
        if Task.isCancelled { cancelled += 1 }
        try Task.checkCancellation()
    }
}

/// #1786: an answer that never comes ends after a bounded time, never a spinner; the stalled Mac
/// of 30 Nov: its recording is kept for Try again, never lost.
@MainActor @Test func anAnswerThatNeverComesEndsInAFailureAfterABoundedTime() async throws {
    let deadline = ManualWait()
    let answer = ManualWait()
    let dictation = Dictation(
        begin: { _ in DictationRun(level: { 0.1 }) { Data("ogg".utf8) } },
        words: { _ in
            try await answer.wait()
            return .init(text: "never")
        },
        refused: { false })
    dictation.waitForAnswerTimeout = deadline.wait
    dictation.tap()
    try await until { dictation.phase == .listening }
    dictation.tap()
    #expect(dictation.phase == .writing)
    try await until { deadline.waits.count == 2 && answer.waits.count == 1 }
    #expect(deadline.cancelled == 1, "closing the microphone finished before its deadline")
    #expect(dictation.problem == nil)
    deadline.waits[1].finish()
    try await until { dictation.problem != nil }
    #expect(dictation.problem == .notWrittenRetry(Data("ogg".utf8)) && dictation.phase == .rest)
    #expect(answer.cancelled == 1, "the stalled Mac answer was cancelled")
}

/// Send pressed while the microphone opens, and it never opens: nothing is left to send, and the next run never sends.
@MainActor @Test func aSendWhoseMicrophoneNeverOpenedLeavesTheNextRunUnsent() async throws {
    var opens = 0
    let dictation = Dictation(
        begin: { _ in
            opens += 1
            if opens == 1 { throw Dictation.StartFailure.busy }
            return DictationRun(level: { 0 }, finish: { Data() })
        },
        words: { _ in .init(text: "later words") }, refused: { false })
    dictation.start()
    dictation.send()
    #expect(dictation.isSending)
    try await until { dictation.phase == .rest }
    #expect(dictation.problem == .busy && !dictation.isSending)
    dictation.start()
    try await until { dictation.phase == .listening }
    dictation.pause()
    try await until { dictation.landed != nil }
    #expect(dictation.landed?.words == "later words" && dictation.landed?.shouldSend(to: .composer) == false)
}

/// Cancelling dictation at rest (e.g. when the composer changes owner or pairing) discards any retained offline retry
/// audio so tapping Try again makes zero transcription requests.
@MainActor @Test func cancelAtRestDiscardsPendingOfflineRetryAudio() async throws {
    let rig = Rig()
    rig.dictation.tap()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.tap()
    try await until { rig.asks.count == 1 }
    rig.asks[0].answer.resume(returning: .failure(URLError(.notConnectedToInternet)))
    try await until { rig.dictation.phase == .rest && rig.dictation.problem != nil }
    #expect(rig.asks.count == 1)

    rig.dictation.cancel()
    #expect(rig.dictation.problem == nil)
    rig.dictation.fix {}
    try await Task.sleep(for: .milliseconds(30))
    #expect(rig.asks.count == 1)
}

extension Dictation {
    /// The same microphone and words, in a composer.
    func composes(listenAhead: (@Sendable (Data) async -> Written?)? = nil) {
        configure(for: .composer, begin: begin, words: words, listenAhead: listenAhead)
    }
}

/// While he speaks the recording so far is heard ahead, never two at once; stopping ends that, and only the whole
/// recording's words land.
@MainActor @Test func theRecordingSoFarIsHeardAheadUntilHeStops() async throws {
    let rig = Rig()
    let ahead = ManualWait()
    let run = rig.dictation
    run.composes { _ in
        try? await ahead.wait()
        return .init(text: "what he says ")
    }
    run.aheadEvery = .milliseconds(5)
    run.start()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { ahead.waits.count == 1 }
    try await Task.sleep(for: .milliseconds(30))
    #expect(ahead.waits.count == 1, "one at a time")
    #expect(run.heardSoFar == nil)
    ahead.waits[0].finish()
    try await until { ahead.waits.count == 2 }
    #expect(run.heardSoFar == "what he says" && run.preview.isEmpty, "the phone's own stretch is no preview")
    run.send()
    try await until { ahead.cancelled == 1 && rig.asks.count == 1 }
    #expect(rig.asks[0].ogg == Data("run 1".utf8))
    rig.asks[0].answer.resume(returning: .success("complete"))
    try await until { run.landed != nil }
    #expect(run.landed?.words == "complete" && run.landed?.shouldSend(to: .composer) == true)
    try await Task.sleep(for: .milliseconds(30))
    #expect(ahead.waits.count == 2)
    run.start()
    #expect(run.heardSoFar == nil, "the next one starts over")
    run.cancel()
}

@MainActor @Test func anEmptyFinalNeverSendsAnExistingComposerDraftAndKeepsAudioForRetry() async throws {
    let audio = Data(count: 16_000)
    let run = Dictation(
        begin: { _ in DictationRun(level: { 0 }, finish: { audio }) }, words: { _ in .init(text: " ") },
        refused: { false })
    run.composes()
    run.start()
    try await until { run.phase == .listening }
    run.send()
    try await until { run.phase == .rest }
    #expect(run.landed == nil && run.problem == .nothingHeard(audio))
}

/// Unsure words are marked where they landed, until he changes them or speaks again.
@MainActor @Test func theUnsureMarkStaysUntilHeChangesTheWords() async throws {
    let run = Dictation(
        begin: { _ in DictationRun(level: { 0 }, finish: { Data(count: 16_000) }) },
        words: { _ in .init(text: "sound alike", isUnsure: true) }, refused: { false })
    run.composes()
    run.start()
    try await until { run.phase == .listening }
    run.send()
    try await until { run.landed != nil }
    #expect(run.landed?.isUnsure == true && run.landed?.shouldSend(to: .composer) == false)
    run.markUnsure()
    #expect(run.problem == .unsure && run.problem?.fix == nil && run.problem?.hasSavedAudio == false)
    run.clearUnsure()
    #expect(run.problem == nil)
    run.markUnsure()
    run.start()
    #expect(run.problem == nil)
}

@MainActor @Test(arguments: [Dictation.StartFailure.unsupportedDevice, .unsupportedLanguage])
func aPhoneThatCannotHearSaysWhichWithoutAskingForWords(_ failure: Dictation.StartFailure) async throws {
    let run = Dictation(
        begin: { _ in throw failure },
        words: { _ in
            Issue.record("nothing was recorded")
            return .init(text: "")
        },
        refused: { false })
    run.start()
    try await until { run.problem != nil }
    #expect(run.problem == Dictation.Problem(failure) && run.problem?.fix == nil)
}

/// R3: Shared dictation survives Matter -> main while listening or writing, inserts the final transcript exactly once
/// across duplicate observers, disarms any pending auto-send, handles cancel + late results, and resets on reverse nav.
@MainActor @Test func matterToMainContinuityKeepsTranscriptOnceDisarmsSendAndHandlesCancelAndReverseNav() async throws {
    let rig = Rig()
    rig.dictation.composes()

    // 1. Listening on Matter -> navigate to main -> stop -> transcript lands once after interim text, zero auto-send.
    var composerText = "Check flights"
    let caret = (text: composerText, selection: composerText.endIndex..<composerText.endIndex)
    rig.dictation.start()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { rig.dictation.phase == .listening }

    // Non-suspending reconfigure simulates Root's AskComposer appearing while Matter pops.
    rig.dictation.configure(
        for: .composer, begin: rig.dictation.begin, words: rig.dictation.words, suspending: false)
    rig.dictation.disarmSend()
    #expect(rig.dictation.phase == .listening)

    rig.dictation.pause()
    try await until { rig.asks.count == 1 }
    rig.asks[0].answer.resume(returning: .success("for Tuesday"))
    try await until { rig.dictation.landed != nil }
    let firstLanded = try #require(rig.dictation.landed)
    #expect(!firstLanded.shouldSend(to: .composer))
    // Both Root and popping Matter observe the same `landed`: only the first claims and inserts it.
    #expect(rig.dictation.claimLanded(firstLanded))
    #expect(!rig.dictation.claimLanded(firstLanded))
    composerText = try #require(DictatedText.inserting(firstLanded.words, into: composerText, at: caret)).text
    #expect(composerText == "Check flights for Tuesday")

    // 2. Writing with pending Send on Matter -> navigate to main -> late result lands once without auto-sending.
    rig.dictation.start()
    try await until { rig.begins.count == 2 }
    rig.begins[1].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.send()
    #expect(rig.dictation.phase == .writing && rig.dictation.isSending)
    try await until { rig.asks.count == 2 }

    // Transition Matter -> main disarms send while keeping the in-flight transcription alive.
    rig.dictation.disarmSend()
    rig.dictation.configure(
        for: .composer, begin: rig.dictation.begin, words: rig.dictation.words, suspending: false)
    #expect(rig.dictation.phase == .writing && !rig.dictation.isSending)
    rig.asks[1].answer.resume(returning: .success("Move meeting to 3pm"))
    try await until { rig.dictation.landed?.id != firstLanded.id }
    let lateLanded = try #require(rig.dictation.landed)
    #expect(lateLanded.words == "Move meeting to 3pm")
    #expect(!lateLanded.shouldSend(to: .composer), "disarmed on Matter -> main: never auto-sends to main")
    #expect(rig.dictation.claimLanded(lateLanded))
    #expect(!rig.dictation.claimLanded(lateLanded))

    // 3. Cancel after Matter -> main drops late transcription callback and deletes recovery audio.
    let fileManager = FileManager()
    let dir = fileManager.temporaryDirectory.appending(path: "dictation-r3-\(UUID().uuidString)")
    defer { try? fileManager.removeItem(at: dir) }
    let store = DictationRecoveryStore(directory: dir)
    let started = try store.begin(target: "composer:matter:m1", createdAt: .now)
    try Data([1, 2, 3, 4]).write(to: started.pcmURL)
    let cancelRun = Dictation(
        begin: { _ in
            DictationRun(level: { 0.1 }, recoveryID: started.recording.id, finish: { Data("pcm".utf8) })
        },
        words: { _ in
            .init(
                text: try await withCheckedContinuation { continuation in
                    Task { @MainActor in rig.asks.append((Data(), continuation)) }
                }.get())
        },
        refused: { false })
    cancelRun.composes()
    cancelRun.recoveryStore = store
    cancelRun.recoveryTarget = "composer:matter:m1"
    cancelRun.start()
    try await until { cancelRun.phase == .listening }
    cancelRun.pause()
    try await until { rig.asks.count == 3 }
    // Navigate Matter -> main: recoveryTarget updates without suspending; then user cancels on main.
    cancelRun.recoveryTarget = "composer:thread"
    cancelRun.cancel()
    #expect(cancelRun.phase == .rest)
    #expect(store.latestPending(forTarget: "composer:matter:m1") == nil)
    rig.asks[2].answer.resume(returning: .success("cancelled words"))
    for _ in 0..<20 { await Task.yield() }
    #expect(cancelRun.landed == nil)

    // 4. Reverse navigation (main -> Matter) suspends in-flight dictation and drops its late callback.
    rig.dictation.start()
    try await until { rig.begins.count == 3 }
    rig.begins[2].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.pause()
    try await until { rig.asks.count == 4 }
    rig.dictation.suspend(clearProblem: true)
    #expect(rig.dictation.phase == .rest)
    rig.asks[3].answer.resume(returning: .success("main words must not leak"))
    for _ in 0..<20 { await Task.yield() }
    #expect(rig.dictation.landed?.id == lateLanded.id)

    // 5. Another pairing: words no field took go with the computer they were said for.
    rig.dictation.dropLanded()
    #expect(rig.dictation.landed == nil)
}

/// R3 review P1: if transcription finishes after Back before SwiftUI runs `onChange(of: owner)` (or finishes just
/// before `disarmSend()` runs), `Landed` keeps the words for the field and never auto-sends across destinations.
@MainActor @Test func sendCompletionBeforeDisarmOrOwnerChangeNeverAutoSendsAcrossDestinations() async throws {
    @MainActor final class DestinationBox { var value: String? = "composer:matter:m1" }
    let rig = Rig()
    let liveDestination = DestinationBox()
    rig.dictation.composes()
    rig.dictation.liveDestination = { liveDestination.value }

    // 1. Completion BEFORE disarm, consumption AFTER disarm: text stays, auto-send is blocked.
    rig.dictation.start()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.send()
    try await until { rig.asks.count == 1 }
    rig.asks[0].answer.resume(returning: .success("Keep this draft"))
    try await until { rig.dictation.landed != nil }
    let completedBeforeDisarm = try #require(rig.dictation.landed)
    rig.dictation.disarmSend()
    #expect(rig.dictation.claimLanded(completedBeforeDisarm))
    #expect(completedBeforeDisarm.words == "Keep this draft")
    #expect(!rig.dictation.shouldSend(completedBeforeDisarm, to: .composer))

    // 2. Back changes live destination BEFORE SwiftUI owner onChange calls `disarmSend()`: text stays, never sends.
    liveDestination.value = "composer:matter:m1"
    rig.dictation.start()
    try await until { rig.begins.count == 2 }
    rig.begins[1].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.send()
    try await until { rig.asks.count == 2 }
    // User popped Matter -> main; SwiftUI has not yet called `disarmSend()`.
    liveDestination.value = "composer:thread"
    rig.asks[1].answer.resume(returning: .success("Matter text after back"))
    try await until { rig.dictation.landed?.id != completedBeforeDisarm.id }
    let landedAfterBack = try #require(rig.dictation.landed)
    #expect(rig.dictation.claimLanded(landedAfterBack))
    #expect(landedAfterBack.words == "Matter text after back")
    #expect(!rig.dictation.shouldSend(landedAfterBack, to: .composer))

    // 3. Staying on the same destination still auto-sends normally.
    liveDestination.value = "composer:matter:m1"
    rig.dictation.start()
    try await until { rig.begins.count == 3 }
    rig.begins[2].resume()
    try await until { rig.dictation.phase == .listening }
    rig.dictation.send()
    try await until { rig.asks.count == 3 }
    rig.asks[2].answer.resume(returning: .success("Same matter send"))
    try await until { rig.dictation.landed?.id != landedAfterBack.id }
    let sameDestinationLanded = try #require(rig.dictation.landed)
    #expect(rig.dictation.claimLanded(sameDestinationLanded))
    #expect(rig.dictation.shouldSend(sameDestinationLanded, to: .composer))
}

@MainActor
@Test(arguments: [
    ("composer:draft:call:answer:v1:called", true), ("composer:draft:call:answer:v1:called", false),
    ("composer:matter:m1", true),
])
func ordinaryTranscriptFinishingAsTheFieldChanges(destination: String, hasRecovery: Bool) async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = hasRecovery ? DictationRecoveryStore(directory: dir) : nil
    let original = "composer:thread"
    let audio = try store?.begin(target: original, createdAt: .now)
    if let audio { try Data([1, 2, 3, 4]).write(to: audio.pcmURL) }
    let run = Dictation(
        begin: { _ in DictationRun(level: { 0.1 }, recoveryID: audio?.recording.id, finish: { Data("pcm".utf8) }) },
        words: { _ in .init(text: "Thread words") }, refused: { false })
    run.composes()
    run.recoveryStore = store
    run.recoveryTarget = original
    run.start()
    try await until { run.phase == .listening }
    run.send()
    try await until { run.landed != nil }
    let result = try #require(run.landed)
    run.suspend(clearProblem: true)
    run.recoveryTarget = destination
    let claimed = run.claimLanded(result, in: destination)
    if destination == "composer:matter:m1" {
        #expect(claimed)
    } else if !hasRecovery {
        #expect(claimed)
        #expect(result.words == "Thread words")
        #expect(!run.shouldSend(result, to: .composer))
    } else {
        #expect(!claimed)
        #expect(run.landed == nil)
        #expect(!run.shouldSend(result, to: .composer))
        let saved = try #require(audio)
        #expect(store?.latestPending(forTarget: original)?.id == saved.recording.id)
    }
}

/// Words said for a draft's edit never land in his own message, his own never in an edit, nor one edit's in another's.
@MainActor
@Test(arguments: [
    ("composer:draft:dec_1:change", "composer:chat:chat:whatsapp|nora", false),
    ("composer:draft:dec_1:0", "composer:chat:chat:whatsapp|nora", false),
    ("composer:chat:chat:whatsapp|nora", "composer:draft:dec_1:change", false),
    ("composer:draft:dec_1:0", "composer:draft:dec_1:1", false),
    ("composer:draft:dec_1:0", "composer:draft:dec_1:0", true),
    ("composer:chat:chat:whatsapp|nora", "composer:chat:chat:whatsapp|nora", true),
])
func wordsLandOnlyInTheEditTheyWereSaidFor(said: String, field: String, lands: Bool) async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
    defer { try? FileManager.default.removeItem(at: dir) }
    let store = DictationRecoveryStore(directory: dir)
    let audio = try store.begin(target: said, createdAt: .now)
    try Data([1, 2, 3, 4]).write(to: audio.pcmURL)
    let run = Dictation(
        begin: { _ in DictationRun(level: { 0.1 }, recoveryID: audio.recording.id, finish: { Data("pcm".utf8) }) },
        words: { _ in .init(text: "make it shorter") }, refused: { false })
    run.composes()
    run.recoveryStore = store
    run.recoveryTarget = said
    run.start()
    try await until { run.phase == .listening }
    run.send()
    try await until { run.landed != nil }
    let landed = try #require(run.landed)
    run.recoveryTarget = field
    #expect(run.claimLanded(landed, in: field) == lands)
    if !lands {
        #expect(run.landed == nil && !run.shouldSend(landed, to: .composer))
        #expect(store.latestPending(forTarget: said)?.id == audio.recording.id)
    }
}

/// Regression for build 20261225.0212 watchdog (BE30D5DD): `DictationStream` must bound bar counts on
/// pathological or non-finite layout widths and clamp sub-sample drift so Canvas can never hang or trap.
@Test func dictationStreamBoundsBarCountAndClampsDrift() {
    #expect(Dictation.streamBarCount(forWidth: 0) == 0)
    #expect(Dictation.streamBarCount(forWidth: -50) == 0)
    #expect(Dictation.streamBarCount(forWidth: .nan) == 0)
    #expect(Dictation.streamBarCount(forWidth: .infinity) == 0)
    #expect(Dictation.streamBarCount(forWidth: 280) == 57)
    #expect(Dictation.streamBarCount(forWidth: 1_000_000) == 512)
    #expect(Dictation.streamBarCount(forWidth: .greatestFiniteMagnitude) == 512)
    #expect(Dictation.streamBarCount(forWidth: 280, pitch: 0) == 0)

    #expect(Dictation.streamDrift(elapsed: -0.5) == 0)
    #expect(Dictation.streamDrift(elapsed: .nan) == 0)
    #expect(Dictation.streamDrift(elapsed: 0.03) == 2.5)
    #expect(Dictation.streamDrift(elapsed: 10) == 5)
}
