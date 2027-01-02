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
        try await AppleThenHost(host: host, limits: limits, phone: .init(hear: { _ in try apple.get() })).words(audio)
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
    }

    /// Apple's engine hangs, or breaks with an error of its own: the computer writes it, and the report says the phone failed.
    @Test
    internal func aPhoneThatHangsOrBreaksAsksTheComputer() async throws {
        var limits: AppleThenHost.Limits = .init()
        limits.phoneWait = .milliseconds(30)
        let hearings: [@Sendable (Data) async throws -> Heard] = [
            { _ in
                try await Task.sleep(for: .seconds(3_600))
                return Self.sure
            },
            // Apple's own need not heed a cancellation.
            { _ in await withUnsafeContinuation { _ in /* never answers */ } },
            { _ in throw AppleHearingFailure(reason: .transcriptionFailed, code: "speech:3") },
            { _ in throw CancellationError() }, { _ in throw URLError(.unknown) },
        ]
        var causes: [String?] = []
        for hear in hearings {
            let computer: Computer = .init()
            let run: AppleThenHost = .init(
                host: computer.host { .init(text: "Bonjour") }, limits: limits,
                phone: .init(modelError: { "speech:99" }, hear: hear))
            #expect(try await run.words(Self.voice) == .init(text: "Bonjour", isFromHost: true))
            let trace = await run.trace
            #expect(trace.phone == .failed && trace.computer == .heard && computer.finals == 1)
            causes.append(trace.appleError)
        }
        #expect(causes == ["life:2", "life:2", "speech:3", nil, nil], "never an older model's error")
    }

    /// A model's download that never ends holds back neither the computer's words nor the reason there are none.
    @Test
    internal func aStuckDownloadHoldsNothingBack() async throws {
        let stuck: AppleThenHost.Phone = .init(
            hearOnceReady: { _, _, _ in await withUnsafeContinuation { _ in /* never answers */ } },
            hear: { _ in throw AppleDictationError.modelUnavailable })
        var limits: AppleThenHost.Limits = Self.quick
        limits.modelWait = .milliseconds(30)
        let answered = AppleThenHost(
            host: Computer().host { .init(text: "Bonjour") }, limits: limits, phone: stuck)
        #expect(try await answered.words(Self.voice) == .init(text: "Bonjour", isFromHost: true))
        let asleep = AppleThenHost(host: Computer().host(Self.never), limits: limits, phone: stuck)
        await #expect(throws: AppleThenHost.HostFailure.self) { try await asleep.words(Self.voice) }
    }

    /// A model that came and a hearing that still failed is no download: the report and the line say so.
    @Test
    internal func aFailureAfterTheModelCameIsNotADownload() async throws {
        let models: Mutex<[String]> = .init(["en"])
        let run: AppleThenHost = .init(
            host: Computer().host(Self.never), limits: Self.quick,
            phone: .init(
                hearOnceReady: { _, _, _ in
                    models.withLock { $0 = [] }
                    throw AppleHearingFailure(reason: .transcriptionFailed, code: "speech:3")
                },
                prepare: { models.withLock { $0 } },
                hear: { _ in throw AppleDictationError.modelUnavailable }))
        await #expect(throws: AppleThenHost.HostFailure.self) { try await run.words(Self.voice) }
        let trace = await run.trace
        #expect(trace.phone == .failed && trace.appleError == "speech:3" && trace.missing.isEmpty)
    }

    /// Words that came late but doubtful never wait for a sleeping computer's whole time (92 s on Apple's real engine).
    @Test(.timeLimit(.minutes(1)))
    internal func lateDoubtfulWordsWaitNoLongerThanQuickOnes() async throws {
        var limits: AppleThenHost.Limits = .init()
        (limits.doubtfulWait, limits.mildWait) = (.milliseconds(30), .milliseconds(30))
        for late in [Self.mild, Self.strong] {
            let run: AppleThenHost = .init(
                host: Computer().host(Self.never), limits: limits,
                phone: .init(
                    hearOnceReady: { _, _, _ in late }, hear: { _ in throw AppleDictationError.modelUnavailable }))
            #expect(try await run.words(Self.voice) == .init(text: late.text, isUnsure: true))
        }
    }

    /// The computer failing meanwhile ends that wait at once, and its own reason stays.
    @Test(.timeLimit(.minutes(1)))
    internal func aComputerThatFailsEndsTheWaitOverLateWords() async throws {
        var limits: AppleThenHost.Limits = .init()
        (limits.doubtfulWait, limits.mildWait) = (.seconds(3_600), .seconds(3_600))
        let run: AppleThenHost = .init(
            host: Computer().host {
                try await Task.sleep(for: .milliseconds(100))
                throw URLError(.cannotConnectToHost)
            }, limits: limits,
            phone: .init(
                hearOnceReady: { _, _, _ in Self.mild }, hear: { _ in throw AppleDictationError.modelUnavailable }))
        #expect(try await run.words(Self.voice) == .init(text: Self.mild.text, isUnsure: true))
        #expect(await run.trace.computer == .unreachable)
    }

    /// He stops waiting: a call of Apple's that heeds nothing is left behind at once.
    @Test(.timeLimit(.minutes(1)))
    internal func cancellingNeverWaitsForAStuckCall() async throws {
        let heard: AppleThenHost = .init(
            host: nil, phone: .init(hear: { _ in await withUnsafeContinuation { _ in /* never answers */ } }))
        let dictation: Task<Dictation.Written, any Error> = .init { try await heard.words(Self.voice) }
        try await Task.sleep(for: .milliseconds(20))
        dictation.cancel()
        await #expect(throws: CancellationError.self) { try await dictation.value }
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
        #expect(await problem(Self.never) == .hostNotReady(Self.voice), "a slow computer is not one out of reach")
        let refused: Dictation.Problem = await problem {
            throw ServerClient.ClientError.server(
                status: 502, code: "transcription_failed", message: "some of its words are missing")
        }
        #expect(refused.line == "Your computer had a problem\nYour recording is saved.")
        #expect(refused.fix?.title == "Try again" && refused.hasSavedAudio)
        for (code, expected) in [
            ("identity_busy", Dictation.Problem.hostNotReady(Self.voice)), ("transcription_off", .hostOff(Self.voice)),
        ] {
            #expect(
                await problem { throw ServerClient.ClientError.server(status: 503, code: code, message: "no") }
                    == expected)
        }
    }

    @Test
    internal func cancellationNeverReachesTheComputer() async throws {
        let computer: Computer = .init()
        let heard: AppleThenHost = .init(
            host: computer.host { .init(text: "x") },
            phone: .init(hear: { _ in
                try await Task.sleep(for: .seconds(3_600))
                return Self.sure
            }))
        let dictation: Task<Dictation.Written, any Error> = .init { try await heard.words(Self.voice) }
        try await Task.sleep(for: .milliseconds(20))
        dictation.cancel()
        await #expect(throws: CancellationError.self) { try await dictation.value }
        #expect(computer.asked.isEmpty)
    }

    /// While he speaks: nothing leaves while his words are sure; from the first doubtful stretch the whole recording
    /// so far goes, and a stretch no longer needs hearing on the phone.
    @Test
    internal func theComputerIsSentARecordingFromItsFirstDoubtfulStretch() async throws {
        let computer: Computer = .init()
        let stretches: Mutex<[Int]> = .init([])
        let next: Mutex<Heard> = .init(.init(text: "sure", words: words(0, 4, sure: 0.95)))
        let heard: AppleThenHost = .init(
            host: computer.host { .init(text: "whole") },
            phone: .init(hear: { pcm in
                stretches.withLock { $0.append(pcm.count) }
                return next.withLock { $0 }
            }))
        await heard.begin()
        await heard.listenAhead(pcm([(3, -20)]))
        #expect(stretches.withLock { $0.isEmpty }, "too short to judge")
        #expect(await heard.listenAhead(pcm([(4, -20)])) == .init(text: "sure"))
        #expect(stretches.withLock { $0 } == [128_000] && computer.asked.isEmpty)
        next.withLock { $0 = .init(text: "sound alike", words: words(0, 4, sure: 0.4)) }
        #expect(await heard.listenAhead(pcm([(8, -20)])) == .init(text: "whole", isFromHost: true))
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

    /// Apple's engine hangs while he still speaks: the computer has the recording long before he stops.
    @Test(.timeLimit(.minutes(1)))
    internal func aLookThatHangsHandsOverWhileHeSpeaks() async throws {
        var limits: AppleThenHost.Limits = .init()
        limits.lookWait = .milliseconds(30)
        let stuck: [AppleThenHost.Phone] = [
            .init(hear: { _ in await withUnsafeContinuation { _ in /* never answers */ } }),
            .init(prepare: { await withUnsafeContinuation { _ in /* never answers */ } }, hear: { _ in Self.sure }),
        ]
        for phone in stuck {
            let computer: Computer = .init()
            let heard: AppleThenHost = .init(
                host: computer.host { .init(text: "whole") }, limits: limits, phone: phone)
            await heard.begin()
            #expect(await heard.listenAhead(Self.voice) == .init(text: "whole", isFromHost: true))
            #expect(computer.asked == [.init(bytes: Self.voice.count, isPreview: true)])
        }
    }

    /// A look that ends after the next recording began says nothing of it.
    @Test(.timeLimit(.minutes(1)))
    internal func aLateLookNeverTouchesTheNextRecording() async throws {
        let computer: Computer = .init()
        let isFirst: Mutex<Bool> = .init(true)
        let hasNextBegun: Mutex<Bool> = .init(false)
        let heard: AppleThenHost = .init(
            host: computer.host { .init(text: "whole") },
            phone: .init(hear: { _ in
                let isLate = isFirst.withLock { first in
                    defer { first = false }
                    return first
                }
                guard isLate else { return Self.sure }
                while !hasNextBegun.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(1)) }
                return Self.strong
            }))
        await heard.begin()
        async let late = heard.listenAhead(Self.voice)
        while isFirst.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(1)) }
        await heard.begin()
        hasNextBegun.withLock { $0 = true }
        #expect(await late == nil)
        #expect(await heard.listenAhead(Self.voice) == .init(text: Self.sure.text))
        #expect(computer.asked.isEmpty)
    }

    /// Slow, not failed: the computer is asked next to it, once, and its good words come first.
    @Test(.timeLimit(.minutes(1)))
    internal func aSlowPhoneHasTheComputerNextToIt() async throws {
        var limits: AppleThenHost.Limits = .init()
        limits.phoneAlone = (.milliseconds(30), .milliseconds(30))
        let bonjour: Dictation.Written = .init(text: "Bonjour", isFromHost: true)
        let computer: Computer = .init()
        let hung: AppleThenHost = .init(
            host: computer.host { .init(text: "Bonjour") }, limits: limits,
            phone: .init(hear: { _ in await withUnsafeContinuation { _ in /* never answers */ } }))
        #expect(try await hung.words(Self.voice) == bonjour && computer.finals == 1)

        // The phone ends doubtful while the computer is at it: the same answer, never a second call.
        let late: AppleThenHost = .init(
            host: computer.host {
                try await Task.sleep(for: .milliseconds(200))
                return .init(text: "Bonjour")
            }, limits: limits,
            phone: .init(hear: { _ in
                try await Task.sleep(for: .milliseconds(60))
                return Self.strong
            }))
        #expect(try await late.words(Self.voice) == bonjour && computer.finals == 2)
    }

    /// A computer that answered nothing while he spoke is likely asleep: his recording is saved soon.
    @Test(.timeLimit(.minutes(1)))
    internal func aSilentComputerIsGivenUpOnSoon() async throws {
        var limits: AppleThenHost.Limits = .init()
        limits.silentHostWait = .milliseconds(30)
        let phone: AppleThenHost.Phone = .init(hear: { _ in throw AppleDictationError.unsupportedLanguage })
        let asleep: AppleThenHost = .init(host: Computer().host(Self.never), limits: limits, phone: phone)
        await #expect(throws: AppleThenHost.HostFailure.self) { try await asleep.words(Self.voice) }
        #expect(await asleep.trace.computer == .timedOut)

        let isPreview: Mutex<Bool> = .init(true)
        let awake: AppleThenHost = .init(
            host: Computer().host {
                if !isPreview.withLock({ $0 }) { try await Task.sleep(for: .milliseconds(100)) }
                return .init(text: "Bonjour")
            }, limits: limits, phone: phone)
        await awake.begin()
        await awake.listenAhead(Self.voice)
        isPreview.withLock { $0 = false }
        #expect(try await awake.words(Self.voice).text == "Bonjour")
    }

    @Test
    internal func anUnpairedPhoneHearsNothingAhead() async {
        let isHeard: Mutex<Bool> = .init(false)
        let heard: AppleThenHost = .init(
            host: nil,
            phone: .init(hear: { _ in
                isHeard.withLock { $0 = true }
                return Self.sure
            }))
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

    private func phone(
        _ now: Result<Heard, AppleDictationError>, late: Heard?, missing: [String] = ["fr"]
    ) -> AppleThenHost.Phone {
        .init(
            hearOnceReady: { _, _, _ in late }, prepare: { missing }, modelError: { "speech:15" },
            hear: { _ in try now.get() })
    }

    /// A French dictation on a phone still fetching its speech model, its computer out of reach.
    @Test
    internal func aModelThatArrivesWritesItWithoutTheComputer() async throws {
        for now: Result<Heard, AppleDictationError> in [.failure(.modelUnavailable), .success(Self.strong)] {
            for host in [nil, Computer().host { throw URLError(.cannotConnectToHost) }, Computer().host(Self.never)] {
                let heard: AppleThenHost = .init(host: host, phone: phone(now, late: Self.sure))
                #expect(try await heard.words(Self.voice) == .init(text: Self.sure.text))
            }
        }
    }

    /// No model and no computer: sound-alikes never stand in for his words, and the recording is kept for a next try.
    @Test
    internal func soundAlikesOfAMissingLanguageNeverLand() async throws {
        let alone: AppleThenHost = .init(host: nil, phone: phone(.success(Self.strong), late: nil))
        let missing = await #expect(throws: AppleDictationError.self) { try await alone.words(Self.voice) }
        #expect(Dictation.Problem.forFailure(missing!, audio: Self.voice) == .localUnavailable(Self.voice))
        let trace = await alone.trace
        #expect(trace.phone == .modelMissing && trace.computer == .notPaired)
        #expect(trace.missing == ["fr"])

        let away: AppleThenHost = .init(
            host: Computer().host { throw URLError(.cannotConnectToHost) },
            phone: phone(.success(Self.strong), late: nil))
        // The line says what the phone lacks, not that its stand-in was away.
        let unreached = await #expect(throws: AppleDictationError.self) { try await away.words(Self.voice) }
        #expect(Dictation.Problem.forFailure(unreached!, audio: Self.voice) == .localUnavailable(Self.voice))
        #expect(await away.trace.computer == .unreachable)
        #expect(await away.trace.appleError == "speech:15")
    }

    /// A phone missing one of his languages sends the recording from its first look, never waiting for a doubtful one.
    @Test
    internal func aMissingModelStartsTheComputerAtOnce() async throws {
        let computer: Computer = .init()
        let heard: AppleThenHost = .init(
            host: computer.host { .init(text: "je voudrais réserver") },
            phone: phone(.failure(.modelUnavailable), late: nil))
        await heard.begin()
        await heard.listenAhead(pcm([(2, -20)]))
        #expect(computer.asked == [.init(bytes: 64_000, isPreview: true)])
        #expect(try await heard.words(Self.voice) == .init(text: "je voudrais réserver", isFromHost: true))
        #expect(await heard.trace.computer == .heard)
    }

    /// An unsure computer answer never replaces fuller phone words or preempts a phone model that is still arriving.
    @Test
    internal func anUnsureComputerNeverReplacesFullerPhoneWordsOrPreemptsReadyModel() async throws {
        let mildPhone = Heard(
            text: "First sentence and second sentence here",
            words: [
                .init(start: 0, end: 1.5, confidence: 0.65),
                .init(start: 1.5, end: 3.0, confidence: 0.65),
            ])
        let shorterUnsure = AppleThenHost(
            host: Computer().host { .init(text: "second sentence", isUnsure: true) },
            phone: .init(hear: { _ in mildPhone }))
        let kept = try await shorterUnsure.words(Self.voice)
        #expect(kept == .init(text: mildPhone.text, isUnsure: true))

        // Strong doubt while a missing model arrives: an immediate unsure computer answer must not preempt the sure phone result.
        let arriving = AppleThenHost(
            host: Computer().host { .init(text: "garbled", isUnsure: true) },
            phone: .init(
                hearOnceReady: { _, _, _ in
                    try await Task.sleep(for: .milliseconds(40))
                    return Self.sure
                },
                prepare: { ["fr"] },
                hear: { _ in Self.strong }))
        #expect(try await arriving.words(Self.voice) == .init(text: Self.sure.text))

        // Strong initial doubt (even with more sound-alike words), then an arriving model yields mild-doubt words:
        // a shorter unsure computer answer must not overwrite them regardless of arrival order.
        let longStrong = Heard(
            text: "one two three four five six seven eight",
            words: [
                .init(start: 0, end: 1.5, confidence: 0.25),
                .init(start: 1.5, end: 3.0, confidence: 0.25),
            ])
        let phoneFirst = AppleThenHost(
            host: Computer().host {
                try await Task.sleep(for: .milliseconds(40))
                return .init(text: "second sentence", isUnsure: true)
            },
            phone: .init(
                hearOnceReady: { _, _, _ in mildPhone },
                prepare: { ["fr"] },
                hear: { _ in longStrong }))
        #expect(try await phoneFirst.words(Self.voice) == .init(text: mildPhone.text, isUnsure: true))

        let computerFirst = AppleThenHost(
            host: Computer().host { .init(text: "second sentence", isUnsure: true) },
            phone: .init(
                hearOnceReady: { _, _, _ in
                    try await Task.sleep(for: .milliseconds(40))
                    return mildPhone
                },
                prepare: { ["fr"] },
                hear: { _ in longStrong }))
        #expect(try await computerFirst.words(Self.voice) == .init(text: mildPhone.text, isUnsure: true))

        // With no host, an arriving model that yields different strong-doubt words replaces the stale initial ones.
        let improvedStrong = Heard(
            text: "bonjour demain",
            words: [.init(start: 0, end: 1.5, confidence: 0.4), .init(start: 1.5, end: 3.0, confidence: 0.4)])
        let noHostArrivingStrong = AppleThenHost(
            host: nil,
            phone: .init(
                hearOnceReady: { _, _, _ in improvedStrong },
                prepare: { ["fr"] },
                hear: { _ in Self.strong }))
        #expect(try await noHostArrivingStrong.words(Self.voice) == .init(text: improvedStrong.text, isUnsure: true))
    }
}
