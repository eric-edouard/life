import Foundation
@testable import FieldDictation
import ServerAPI
import Synchronization
import Testing

/// Apple dictation with his paired computer behind it (the owner's ruling of 21 Dec 2026).
@Suite
internal struct AppleThenHostTests {
    internal final class Calls: Sendable {
        private let sent: Mutex<[Data]> = .init([])
        internal var count: Int { sent.withLock(\.count) }
        internal var all: [Data] { sent.withLock { $0 } }

        internal func host(_ result: Result<String, any Error>) -> @Sendable (Data) async throws -> String {
            { pcm in
                self.sent.withLock { $0.append(pcm) }
                return try result.get()
            }
        }

        deinit { _ = () }
    }

    private let pcm: Data = .init("pcm-audio".utf8)

    private func apple(_ result: Result<AppleSpeechDictation.Heard, any Error>)
        -> @Sendable (Data) async throws -> AppleSpeechDictation.Heard
    {
        { _ in try result.get() }
    }

    @Test(arguments: [
        AppleDictationError.unsupportedLanguage, .modelUnavailable, .unsupportedDevice, .transcriptionFailed,
    ])
    internal func eachAppleFailureAsksTheHostOnceWithTheSameRecording(_ failure: AppleDictationError) async throws {
        let calls: Calls = .init()
        let words: String = try await AppleThenHost.words(
            pcm16kMono: pcm, apple: apple(.failure(failure)), host: calls.host(.success("สวัสดีครับ")))
        #expect(words == "สวัสดีครับ")
        #expect(calls.all == [pcm])
    }

    @Test
    internal func withNoPairedComputerApplesOwnErrorStands() async {
        await #expect(throws: AppleDictationError.unsupportedLanguage) {
            try await AppleThenHost.words(
                pcm16kMono: pcm, apple: apple(.failure(AppleDictationError.unsupportedLanguage)), host: nil)
        }
    }

    @Test
    internal func emptyAppleWordsAskTheHost() async throws {
        let calls: Calls = .init()
        let words: String = try await AppleThenHost.words(
            pcm16kMono: pcm, apple: apple(.success(.init(text: "  ", confidence: nil))),
            host: calls.host(.success("Bonjour")))
        #expect(words == "Bonjour" && calls.count == 1)
    }

    @Test
    internal func confidentAppleWordsNeverLeaveThePhone() async throws {
        let calls: Calls = .init()
        let words: String = try await AppleThenHost.words(
            pcm16kMono: pcm, apple: apple(.success(.init(text: "Book a table.", confidence: 0.93))),
            host: calls.host(.success("unused")))
        #expect(words == "Book a table." && calls.all.isEmpty)
    }

    @Test
    internal func doubtfulAppleWordsTakeTheHostsAndStandWhenItFails() async throws {
        // French spoken under en_US: Apple's sound-alikes at 0.44 (Mac probe, 21 Dec 2026).
        let doubtful: AppleSpeechDictation.Heard = .init(text: "je vous dreis reservée", confidence: 0.44)
        let asked: Calls = .init()
        #expect(
            try await AppleThenHost.words(
                pcm16kMono: pcm, apple: apple(.success(doubtful)),
                host: asked.host(.success("je voudrais réserver"))) == "je voudrais réserver")
        #expect(asked.count == 1)

        let unreachable: Calls = .init()
        #expect(
            try await AppleThenHost.words(
                pcm16kMono: pcm, apple: apple(.success(doubtful)),
                host: unreachable.host(.failure(URLError(.cannotConnectToHost)))) == doubtful.text)
        #expect(unreachable.count == 1)
    }

    @Test
    internal func cancellationNeverReachesTheHost() async {
        let calls: Calls = .init()
        await #expect(throws: CancellationError.self) {
            try await AppleThenHost.words(
                pcm16kMono: pcm, apple: apple(.failure(CancellationError())), host: calls.host(.success("x")))
        }
        #expect(calls.all.isEmpty)
    }

    @Test
    internal func hostUnreachableSaysTheComputerDidNotAnswer() async throws {
        let calls: Calls = .init()
        let error: any Error =
            await #expect(throws: AppleThenHost.HostFailure.self) {
                try await AppleThenHost.words(
                    pcm16kMono: pcm, apple: apple(.failure(AppleDictationError.unsupportedLanguage)),
                    host: calls.host(.failure(URLError(.cannotConnectToHost))))
            } ?? CancellationError()
        #expect(Dictation.Problem.forFailure(error, audio: pcm, isLocal: true) == .notReached(pcm))
        #expect(calls.count == 1)
    }

    @Test
    internal func hostFailureSaysTheHostsOwnReasonWithTryAgain() async throws {
        let refusal: ServerClient.ClientError = .server(
            status: 502, code: "transcription_failed", message: "some of its words are missing")
        let error: any Error =
            await #expect(throws: AppleThenHost.HostFailure.self) {
                try await AppleThenHost.words(
                    pcm16kMono: pcm, apple: apple(.failure(AppleDictationError.modelUnavailable)),
                    host: Calls().host(.failure(refusal)))
            } ?? CancellationError()
        let problem: Dictation.Problem = .forFailure(error, audio: pcm, isLocal: true)
        #expect(problem == .hostFailed(reason: "some of its words are missing", audio: pcm))
        #expect(problem.line == "Your computer could not write it: some of its words are missing.")
        #expect(problem.fix?.title == "Try again" && problem.hasSavedAudio)
    }

    @MainActor
    @Test
    internal func aFieldRunLandsTheHostsWordsAfterOneSend() async throws {
        let calls: Calls = .init()
        let host: @Sendable (Data) async throws -> String = calls.host(.success("ciao a tutti"))
        let field: Dictation = .init(
            begin: { _ in DictationRun(level: { 0.1 }, finish: { Data("pcm-run".utf8) }) },
            words: { pcm in
                try await AppleThenHost.words(
                    pcm16kMono: pcm, apple: { _ in throw AppleDictationError.unsupportedLanguage }, host: host)
            },
            refused: { false })
        field.isLocal = true
        field.tap()
        try await until { field.phase == .listening }
        field.tap()
        try await until { field.landed != nil }
        #expect(field.landed?.words == "ciao a tutti")
        #expect(field.problem == nil)
        #expect(calls.all == [Data("pcm-run".utf8)])
    }
}
