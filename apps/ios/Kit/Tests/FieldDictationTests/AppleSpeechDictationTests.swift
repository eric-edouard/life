import Foundation
@testable import FieldDictation
import Synchronization
import Testing

@Suite
internal struct AppleSpeechDictationTests {
    internal struct StubState: Sendable {
        internal var speechAvailable: Bool = true
        internal var speechLocales: [String: Locale] = ["en-US": Locale(identifier: "en_US")]
        internal var dictationLocales: [String: Locale] = ["en-US": Locale(identifier: "en_US")]
        internal var speechResult: Result<String, any Error> = .success("hello from speech")
        internal var dictationResult: Result<String, any Error> = .success("hello from dictation")
        internal var speechCalls: [(Data, String)] = []
        internal var dictationCalls: [(Data, String)] = []
    }

    internal final class StubBackend: AppleSpeechDictation.Backend {
        private let state: Mutex<StubState>

        internal var snapshot: StubState { state.withLock { $0 } }

        internal var isSpeechTranscriberAvailable: Bool { state.withLock(\.speechAvailable) }

        internal init(_ configure: (inout StubState) -> Void) {
            var initial: StubState = .init()
            configure(&initial)
            state = Mutex(initial)
        }

        internal func speechTranscriberLocale(equivalentTo locale: Locale) async -> Locale? {
            await Task.yield()
            let key: String = locale.identifier(.bcp47)
            return state.withLock { $0.speechLocales[key] }
        }

        internal func dictationTranscriberLocale(equivalentTo locale: Locale) async -> Locale? {
            await Task.yield()
            let key: String = locale.identifier(.bcp47)
            return state.withLock { $0.dictationLocales[key] }
        }

        internal func hasAnyDictationLocale() async -> Bool {
            await Task.yield()
            return state.withLock { !$0.dictationLocales.isEmpty }
        }

        internal func transcribeWithSpeechTranscriber(
            pcm16kMono: Data, locale: Locale
        ) async throws -> AppleSpeechDictation.Heard {
            await Task.yield()
            let result: Result<String, any Error> = state.withLock { current -> Result<String, any Error> in
                current.speechCalls.append((pcm16kMono, locale.identifier(.bcp47)))
                return current.speechResult
            }
            return AppleSpeechDictation.Heard(text: try result.get(), confidence: 0.9)
        }

        internal func transcribeWithDictationTranscriber(
            pcm16kMono: Data, locale: Locale
        ) async throws -> AppleSpeechDictation.Heard {
            await Task.yield()
            let result: Result<String, any Error> = state.withLock { current -> Result<String, any Error> in
                current.dictationCalls.append((pcm16kMono, locale.identifier(.bcp47)))
                return current.dictationResult
            }
            return AppleSpeechDictation.Heard(text: try result.get(), confidence: 0.9)
        }

        deinit { _ = () }
    }

    @MainActor
    internal final class ManualWait {
        internal private(set) var waits: [AsyncStream<Void>.Continuation] = []
        internal private(set) var cancelled: Int = 0

        internal func wait() async throws {
            let (stream, release): (AsyncStream<Void>, AsyncStream<Void>.Continuation) = AsyncStream<Void>.makeStream()
            waits.append(release)
            for await _ in stream { _ = () }
            if Task.isCancelled { cancelled += 1 }
            try Task.checkCancellation()
        }

        deinit { _ = waits.count }
    }

    internal struct RoutingSpy: Sendable {
        internal var appleBeginCalls: Int = 0
        internal var hostBeginCalls: Int = 0
        internal var appleWordsCalls: [Data] = []
        internal var hostWordsCalls: [Data] = []
        internal var nextAppleResult: Result<String, any Error> = .failure(AppleDictationError.modelUnavailable)
        internal var nextHostResult: Result<String, any Error> = .failure(URLError(.cannotConnectToHost))
    }

    @Test
    internal func iosAppleLocalDictationPrefersSpeechTranscriberAndReturnsFinalTextOnly() async throws {
        let backend: StubBackend = .init { $0.speechResult = .success("Hello world.") }
        let engine: AppleSpeechDictation = .init(backend: backend)
        let pcm: Data = .init(repeating: 1, count: 64)
        try await engine.checkAvailability(locale: Locale(identifier: "en_US"))
        let words: String = try await engine.transcribe(pcm16kMono: pcm, locale: Locale(identifier: "en_US"))
        #expect(words == "Hello world.")
        #expect(backend.snapshot.speechCalls.count == 1)
        #expect(backend.snapshot.dictationCalls.isEmpty)
    }

    @Test
    internal func appleDictationFallsBackToOnDeviceDictationTranscriberForOlderDeviceOrExtraLocale() async throws {
        let olderDevice: StubBackend = .init { state in
            state.speechAvailable = false
            state.dictationLocales = ["en-US": Locale(identifier: "en_US")]
            state.dictationResult = .success("older device words")
        }
        let engineOlder: AppleSpeechDictation = .init(backend: olderDevice)
        #expect(
            try await engineOlder.transcribe(
                pcm16kMono: Data(repeating: 2, count: 32), locale: Locale(identifier: "en_US"))
                == "older device words")
        #expect(olderDevice.snapshot.speechCalls.isEmpty && olderDevice.snapshot.dictationCalls.count == 1)

        let thaiLocale: StubBackend = .init { state in
            state.speechAvailable = true
            state.speechLocales = ["en-US": Locale(identifier: "en_US")]
            state.dictationLocales = ["th-TH": Locale(identifier: "th_TH")]
            state.dictationResult = .success("สวัสดี")
        }
        let engineThai: AppleSpeechDictation = .init(backend: thaiLocale)
        #expect(
            try await engineThai.transcribe(
                pcm16kMono: Data(repeating: 3, count: 32), locale: Locale(identifier: "th_TH"))
                == "สวัสดี")
        #expect(thaiLocale.snapshot.speechCalls.isEmpty && thaiLocale.snapshot.dictationCalls.count == 1)
    }

    @Test
    internal func appleDictationReportsUnsupportedDeviceAndUnsupportedLanguageWithoutNetworkFallback() async {
        let unsupportedDevice: StubBackend = .init { state in
            state.speechAvailable = false
            state.speechLocales = [:]
            state.dictationLocales = [:]
        }
        await #expect(throws: AppleDictationError.unsupportedDevice) {
            try await AppleSpeechDictation(backend: unsupportedDevice).checkAvailability(
                locale: Locale(identifier: "en_US"))
        }

        let unsupportedLanguage: StubBackend = .init { state in
            state.speechAvailable = true
            state.speechLocales = ["en-US": Locale(identifier: "en_US")]
            state.dictationLocales = ["en-US": Locale(identifier: "en_US")]
        }
        await #expect(throws: AppleDictationError.unsupportedLanguage) {
            try await AppleSpeechDictation(backend: unsupportedLanguage).checkAvailability(
                locale: Locale(identifier: "xx_XX"))
        }

        let assetUnsupported: StubBackend = .init { state in
            state.speechAvailable = true
            state.speechLocales = ["en-US": Locale(identifier: "en_US")]
            state.dictationLocales = [:]
            state.speechResult = .failure(AppleDictationError.unsupportedLanguage)
        }
        await #expect(throws: AppleDictationError.unsupportedLanguage) {
            _ = try await AppleSpeechDictation(backend: assetUnsupported).transcribe(
                pcm16kMono: Data(repeating: 1, count: 16), locale: Locale(identifier: "en_US"))
        }
    }

    @Test
    internal func appleDictationEmptyPCMReturnsEmptyAndFinalPartsJoinWithoutDoubleSpaces() async throws {
        let backend: StubBackend = .init { _ in _ = () }
        let engine: AppleSpeechDictation = .init(backend: backend)
        let empty: String = try await engine.transcribe(pcm16kMono: Data(), locale: Locale(identifier: "en_US"))
        let singleByte: String = try await engine.transcribe(
            pcm16kMono: Data([0]), locale: Locale(identifier: "en_US"))
        #expect(empty.isEmpty && singleByte.isEmpty)
        #expect(backend.snapshot.speechCalls.isEmpty)

        #expect(
            AppleSpeechDictation.joinFinalParts(["Hello, world.", " Second sentence."])
                == "Hello, world. Second sentence.")
        #expect(AppleSpeechDictation.joinFinalParts(["  ", "Only one  "]) == "Only one")
        #expect(AppleSpeechDictation.joinFinalParts([]).isEmpty)
    }

    @Test
    internal func appleDictationLiveRejectsUnknownLocaleCleanly() async {
        await #expect(throws: AppleDictationError.unsupportedLanguage) {
            try await AppleSpeechDictation.live.checkAvailability(locale: Locale(identifier: "xx_XX"))
        }
    }

    @MainActor
    @Test
    internal func localAppleModeHandlesTimeoutCancelAndUnsupportedStartFailures() async throws {
        let deadline: ManualWait = .init()
        let stalled: ManualWait = .init()
        let localTimeout: Dictation = .init(
            begin: { _ in DictationRun(level: { 0.1 }, finish: { Data("pcm-timeout".utf8) }) },
            words: { _ in
                try await stalled.wait()
                return "never"
            },
            refused: { false })
        localTimeout.isLocal = true
        localTimeout.waitForAnswerTimeout = deadline.wait
        localTimeout.tap()
        try await until { localTimeout.phase == .listening }
        localTimeout.tap()
        try await until { deadline.waits.count == 2 && stalled.waits.count == 1 }
        deadline.waits[1].finish()
        try await until { localTimeout.problem != nil }
        #expect(localTimeout.problem == .localUnavailable(Data("pcm-timeout".utf8)))
        #expect(stalled.cancelled == 1)

        localTimeout.cancel()
        #expect(localTimeout.problem == nil)
        localTimeout.fix { _ = () }
        #expect(localTimeout.phase == .rest)

        let spy: Mutex<RoutingSpy> = .init(RoutingSpy())
        for (failure, expected) in [
            (Dictation.StartFailure.unsupportedDevice, Dictation.Problem.unsupportedDevice),
            (.unsupportedLanguage, .unsupportedLanguage),
        ] {
            let blocked: Dictation = .init(
                begin: { _ in throw failure },
                words: { audio in
                    spy.withLock { state in state.hostWordsCalls.append(audio) }
                    return ""
                },
                refused: { false })
            blocked.isLocal = true
            blocked.start()
            try await until { blocked.phase == .rest && blocked.problem != nil }
            #expect(blocked.problem == expected && blocked.problem?.fix == nil)
        }
        #expect(spy.withLock(\.hostWordsCalls).isEmpty)
    }
}
