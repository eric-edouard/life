import Foundation
@testable import FieldDictation
@testable import ServerAPI
import Synchronization
import Testing

/// The phone's words, with his paired computer behind them (the owner's rulings of 21 and 23 Dec 2026).
@Suite
internal struct AppleThenHostTests {
    internal struct Ask: Equatable {
        internal var bytes: Int
        internal var isPreview: Bool
    }

    /// His computer: what it was sent, and what it says.
    internal final class Computer: Sendable {
        private let sent: Mutex<[Ask]> = .init([])
        internal var asked: [Ask] { sent.withLock { $0 } }
        internal var finals: Int { asked.count { !$0.isPreview } }

        internal func host(
            _ answer: @escaping @Sendable () async throws -> ComposerWords
        ) -> AppleThenHost.Host {
            .init(hear: { pcm, isPreview in
                self.sent.withLock { $0.append(.init(bytes: pcm.count, isPreview: isPreview)) }
                return try await answer()
            })
        }

        deinit { _ = () }
    }

    private typealias Heard = AppleSpeechDictation.Heard

    private static let voice: Data = pcm([(6, -20)])
    private static let sure: Heard = .init(text: "Book a table.", words: words(0, 6, sure: 0.93))
    private static let mild: Heard = .init(text: "Book a tabel.", words: words(0, 6, sure: 0.7))
    private static let strong: Heard = .init(text: "je vous dreis", words: words(0, 6, sure: 0.44))
    private static let nothing: Heard = .init(text: " ", words: [])
    private static let never: @Sendable () async throws -> ComposerWords = {
        try await Task.sleep(for: .seconds(3_600))
        return .init(text: "never")
    }

    private static var quick: AppleThenHost.Limits {
        var limits: AppleThenHost.Limits = .init()
        (limits.hostWait, limits.doubtfulWait, limits.mildWait) = (
            .milliseconds(30), .milliseconds(30), .milliseconds(30)
        )
        return limits
    }

    private func said(
        _ apple: Result<AppleSpeechDictation.Heard, AppleDictationError>, _ host: AppleThenHost.Host?,
        audio: Data = voice, limits: AppleThenHost.Limits = .init()
    ) async throws -> Dictation.Written {
        try await AppleThenHost(host: host, limits: limits) { _ in try apple.get() }.words(audio)
    }

    @Test
    internal func sureWordsNeverLeaveThePhone() async throws {
        let computer: Computer = .init()
        let written = try await said(.success(Self.sure), computer.host { .init(text: "unused") })
        #expect(written == .init(text: "Book a table.") && computer.asked.isEmpty)
    }

    @Test
    internal func doubtfulWordsTakeTheComputersWholeRecording() async throws {
        for heard in [Self.mild, Self.strong] {
            let computer: Computer = .init()
            let written = try await said(.success(heard), computer.host { .init(text: "je voudrais réserver") })
            #expect(written == .init(text: "je voudrais réserver", isFromHost: true))
            #expect(computer.asked == [.init(bytes: Self.voice.count, isPreview: false)])
        }
    }

    /// Refused, silent or without words, the phone's own doubtful words land marked, however mild the doubt.
    @Test
    internal func withoutTheComputersWordsThePhonesDoubtfulOnesLandMarked() async throws {
        let answers: [@Sendable () async throws -> ComposerWords] = [
            { throw URLError(.cannotConnectToHost) }, { .init(text: " ") }, Self.never,
        ]
        for answer in answers {
            let host: AppleThenHost.Host = Computer().host(answer)
            #expect(
                try await said(.success(Self.mild), host, limits: Self.quick)
                    == .init(text: Self.mild.text, isUnsure: true))
            #expect(
                try await said(.success(Self.strong), host, limits: Self.quick)
                    == .init(text: Self.strong.text, isUnsure: true))
        }
        #expect(try await said(.success(Self.strong), nil) == .init(text: Self.strong.text, isUnsure: true))
        #expect(try await said(.success(Self.mild), nil) == .init(text: Self.mild.text, isUnsure: true))
    }

    @Test
    internal func aComputerUnsureOfItsOwnWordsSaysSo() async throws {
        let host: AppleThenHost.Host = Computer().host { .init(text: "sawadee", isUnsure: true) }
        #expect(
            try await said(.success(Self.strong), host) == .init(text: "sawadee", isUnsure: true, isFromHost: true))
    }

    @Test
    internal func noWordsAskOnlyWhereSomeoneSpeaksForASecond() async throws {
        let computer: Computer = .init()
        let host: AppleThenHost.Host = computer.host { .init(text: "Bonjour") }
        #expect(try await said(.success(Self.nothing), host).text == "Bonjour" && computer.finals == 1)
        for quiet in [pcm([(5, -60)]), pcm([(0.9, -20)])] {
            let written = try await said(.success(Self.nothing), host, audio: quiet)
            #expect(written.text == " " && !written.isUnsure)
        }
        #expect(computer.finals == 1)
        let deaf = try await said(.success(Self.nothing), Computer().host { .init(text: "") })
        #expect(deaf.text.isEmpty && !deaf.isUnsure)
    }

    @Test(arguments: [
        AppleDictationError.unsupportedLanguage, .modelUnavailable, .unsupportedDevice, .transcriptionFailed,
    ])
    internal func eachAppleFailureAsksTheComputerOnce(_ failure: AppleDictationError) async throws {
        let computer: Computer = .init()
        #expect(try await said(.failure(failure), computer.host { .init(text: "สวัสดีครับ") }).text == "สวัสดีครับ")
        #expect(computer.finals == 1)
        await #expect(throws: failure) { try await said(.failure(failure), nil) }
        // A computer with no local speech of its own leaves Apple's more precise reason.
        let busy: ServerClient.ClientError = .server(status: 503, code: "identity_busy", message: "busy or off")
        await #expect(throws: failure) { try await said(.failure(failure), Computer().host { throw busy }) }
    }

    private func problem(_ answer: @escaping @Sendable () async throws -> ComposerWords) async -> Dictation.Problem {
        let error: (any Error)? = await #expect(throws: AppleThenHost.HostFailure.self) {
            try await said(.failure(.unsupportedLanguage), Computer().host(answer), limits: Self.quick)
        }
        return .forFailure(error ?? CancellationError(), audio: Self.voice)
    }

    @Test
    internal func whenBothFailTheComputersReasonIsSaidAndTheRecordingKept() async {
        #expect(await problem { throw URLError(.cannotConnectToHost) } == .notReached(Self.voice))
        #expect(await problem(Self.never) == .notReached(Self.voice))
        let refused: Dictation.Problem = await problem {
            throw ServerClient.ClientError.server(
                status: 502, code: "transcription_failed", message: "some of its words are missing")
        }
        #expect(refused.line == "Couldn’t turn that into text. Try again.")
        #expect(refused.fix?.title == "Try again" && refused.hasSavedAudio)
    }

    @Test
    internal func cancellationNeverReachesTheComputer() async {
        let computer: Computer = .init()
        let heard: AppleThenHost = .init(host: computer.host { .init(text: "x") }) { _ in throw CancellationError() }
        await #expect(throws: CancellationError.self) { try await heard.words(Self.voice) }
        #expect(computer.asked.isEmpty)
    }

    /// While he speaks: nothing leaves while his words are sure; from the first doubtful stretch the whole recording
    /// so far goes, and a stretch no longer needs hearing on the phone.
    @Test
    internal func theComputerIsSentARecordingFromItsFirstDoubtfulStretch() async throws {
        let computer: Computer = .init()
        let stretches: Mutex<[Int]> = .init([])
        let next: Mutex<Heard> = .init(.init(text: "sure", words: words(0, 4, sure: 0.95)))
        let heard: AppleThenHost = .init(host: computer.host { .init(text: "whole") }) { pcm in
            stretches.withLock { $0.append(pcm.count) }
            return next.withLock { $0 }
        }
        await heard.begin()
        await heard.listenAhead(pcm([(3, -20)]))
        #expect(stretches.withLock { $0.isEmpty }, "too short to judge")
        await heard.listenAhead(pcm([(4, -20)]))
        #expect(stretches.withLock { $0 } == [128_000] && computer.asked.isEmpty)
        next.withLock { $0 = .init(text: "sound alike", words: words(0, 4, sure: 0.4)) }
        await heard.listenAhead(pcm([(8, -20)]))
        await heard.listenAhead(pcm([(12, -20)]))
        #expect(stretches.withLock { $0 } == [128_000, 128_000])
        #expect(computer.asked == [.init(bytes: 256_000, isPreview: true), .init(bytes: 384_000, isPreview: true)])

        // Sure of the whole of it after all: his words land at once, without the computer's.
        next.withLock { $0 = .init(text: "all of it", words: words(0, 12, sure: 0.95)) }
        #expect(try await heard.words(pcm([(12, -20)])) == .init(text: "all of it"))
        #expect(computer.finals == 0)

        // The next recording starts over.
        await heard.begin()
        await heard.listenAhead(pcm([(4, -20)]))
        #expect(computer.asked.count == 2)
    }

    @Test
    internal func anUnpairedPhoneHearsNothingAhead() async {
        let isHeard: Mutex<Bool> = .init(false)
        let heard: AppleThenHost = .init(host: nil) { _ in
            isHeard.withLock { $0 = true }
            return Self.sure
        }
        await heard.listenAhead(Self.voice)
        #expect(!isHeard.withLock { $0 })
    }

    @Test
    internal func theMicrophoneOpensWhereOnlyTheComputerCanHear() async throws {
        let called: Mutex<Int> = .init(0)
        let check: @Sendable () async throws -> Void = {
            called.withLock { $0 += 1 }
            throw AppleDictationError.unsupportedLanguage
        }
        try await AppleThenHost.preflight(isPaired: true, check: check)()
        #expect(called.withLock { $0 } == 0, "a paired phone skips Apple preflight so the mic opens at once")
        await #expect(throws: AppleDictationError.unsupportedLanguage) {
            try await AppleThenHost.preflight(isPaired: false, check: check)()
        }
        #expect(called.withLock { $0 } == 1)
    }
}
