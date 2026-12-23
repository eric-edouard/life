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

@MainActor @Test func onlyARecordingThatNeverReachedTheMacGoesAgain() async throws {
    let rig = Rig()
    rig.dictation.tap()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    rig.ended?()  // the cap, a call: the run pauses on its own
    try await until { rig.asks.count == 1 }
    rig.asks[0].answer.resume(returning: .failure(URLError(.cannotConnectToHost)))
    try await until { rig.dictation.problem != nil }
    #expect(rig.dictation.problem?.fix?.title == "Try again")
    rig.dictation.fix {}
    try await until { rig.asks.count == 2 }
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
    #expect(dictation.problem == .localUnavailable(Data("ogg".utf8)) && dictation.phase == .rest)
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
    func composes(listenAhead: (@Sendable (Data) async -> Void)? = nil) {
        configure(for: .composer, begin: begin, words: words, listenAhead: listenAhead)
    }
}

/// While he speaks the recording so far is heard ahead, never two at once; stopping ends that, and only the whole
/// recording's words land.
@MainActor @Test func theRecordingSoFarIsHeardAheadUntilHeStops() async throws {
    let rig = Rig()
    let ahead = ManualWait()
    let run = rig.dictation
    run.composes { _ in try? await ahead.wait() }
    run.aheadEvery = .milliseconds(5)
    run.start()
    try await until { rig.begins.count == 1 }
    rig.begins[0].resume()
    try await until { ahead.waits.count == 1 }
    try await Task.sleep(for: .milliseconds(30))
    #expect(ahead.waits.count == 1, "one at a time")
    ahead.waits[0].finish()
    try await until { ahead.waits.count == 2 }
    run.send()
    try await until { ahead.cancelled == 1 && rig.asks.count == 1 }
    #expect(rig.asks[0].ogg == Data("run 1".utf8))
    rig.asks[0].answer.resume(returning: .success("complete"))
    try await until { run.landed != nil }
    #expect(run.landed?.words == "complete" && run.landed?.shouldSend(to: .composer) == true)
    try await Task.sleep(for: .milliseconds(30))
    #expect(ahead.waits.count == 2)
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
    #expect(run.landed == nil && run.problem == .notWrittenRetry(audio))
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
