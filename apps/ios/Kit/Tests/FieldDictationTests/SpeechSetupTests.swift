import Foundation
import LifeWire
import ServerAPI
import Synchronization
import Testing
import Wire

@testable import FieldDictation

/// "Speech isn’t set up" leads to the step that is really left, and back to the same recording.
@MainActor
@Suite
internal struct SpeechSetupTests {
    private static let audio: Data = pcm([(2, -20)])

    /// A read of his computer, with its speech models and its `transcription` step where given.
    private static func read(models: String? = nil, mode: String = "full", step: String? = nil) throws -> SettingsView {
        let models = models.map { #","speechModels":{"state":"\#($0)","mode":"\#(mode)"}"# } ?? ""
        let step = step.map {
            #"{"id":"transcription","label":"A","section":"pendant","status":"\#($0)","canOpen":true}"#
        }
        return try JSONDecoder.json().decode(
            SettingsView.self,
            from: Data(#"{"sections":[],"settings":[],"macSteps":[\#(step ?? "")]\#(models)}"#.utf8))
    }

    @Test
    internal func itOpensTheStepThatIsLeft() throws {
        #expect(SpeechSetup(try Self.read(models: "needs_consent", step: "needed")) == .models)
        #expect(SpeechSetup(try Self.read(models: "needs_consent", step: "done")) == .models)
        #expect(SpeechSetup(try Self.read(step: "needed")) == .computerStep(isRepair: false))
        #expect(SpeechSetup(try Self.read(step: "waiting")) == .computerStep(isRepair: false))
        #expect(SpeechSetup(try Self.read(step: "broken")) == .computerStep(isRepair: true))
    }

    @Test
    internal func whatIsNotMissingIsNeverSetUp() throws {
        #expect(SpeechSetup(nil) == nil)
        #expect(SpeechSetup(try Self.read()) == nil)
        for step in ["done", "unknown", "a later state"] { #expect(SpeechSetup(try Self.read(step: step)) == nil) }
        for state in ["downloading", "failed", "ready"] {
            #expect(SpeechSetup(try Self.read(models: state, step: "done")) == nil)
        }
        // Only who speaks is missing there, not the words.
        #expect(SpeechSetup(try Self.read(models: "needs_consent", mode: "recognition", step: "done")) == nil)
    }

    @Test
    internal func onlyAComputerWithNoSpeechIsOfferedIt() throws {
        let needed = try Self.read(models: "needs_consent", step: "needed")
        let shown = Dictation.Problem.hostOff(Self.audio).shown(in: needed)
        #expect(shown.line == "Speech isn’t set up\nYour recording is saved." && shown.setup == .models)
        for problem: Dictation.Problem in [
            .notReached(Self.audio), .hostNotReady(Self.audio), .hostFailed(reason: "no", audio: Self.audio),
            .localUnavailable(Self.audio), .nothingHeard(Self.audio), .notWrittenRetry(Self.audio), .refused,
        ] {
            #expect(problem.shown(in: needed).setup == nil && problem.shown(in: needed).line == problem.line)
        }
        let done = Dictation.Problem.hostOff(Self.audio).shown(in: try Self.read(step: "done"))
        #expect(done.line == "Not written yet\nYour recording is saved." && done.setup == nil)
    }

    /// Nothing is asked again and no microphone opens until his tap, which sends the same recording.
    @Test
    internal func backFromSetupTheSameRecordingGoesAgainOnHisTap() async throws {
        let heard: Mutex<[Data]> = .init([])
        var opened = 0
        let dictation = Dictation(
            begin: { _ in
                opened += 1
                return DictationRun(level: { 0.1 }) { Self.audio }
            },
            words: { audio in
                let count = heard.withLock { heard in
                    heard.append(audio)
                    return heard.count
                }
                if count < 3 {
                    throw AppleThenHost.HostFailure(
                        ServerClient.ClientError.server(status: 503, code: "transcription_off", message: "off"))
                }
                return .init(text: "Bonjour", isFromHost: true)
            },
            refused: { false })
        dictation.waitForRetry = { _ in }
        dictation.tap()
        try await until { dictation.phase == .listening }
        dictation.tap()
        try await until { dictation.problem == .hostOff(Self.audio) }
        // Cancelled, or still at it: Life waits.
        try await Task.sleep(for: .milliseconds(40))
        #expect(heard.withLock(\.count) == 1 && dictation.problem == .hostOff(Self.audio))
        // Still blocked: the same recording, still saved.
        dictation.fix {}
        try await until { dictation.phase == .rest && heard.withLock(\.count) == 2 }
        #expect(dictation.problem == .hostOff(Self.audio))
        dictation.fix {}
        try await until { dictation.landed != nil }
        #expect(dictation.landed?.words == "Bonjour" && dictation.landed?.sends == false)
        #expect(heard.withLock { $0 } == Array(repeating: Self.audio, count: 3) && opened == 1)
    }
}
