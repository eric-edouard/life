import Foundation
@testable import FieldDictation
import Synchronization
import Testing

@Suite
internal struct AppleSpeechDictationTests {
    internal struct StubState: Sendable {
        internal var failsFromHearing: Int = .max
        internal var speechAvailable: Bool = true
        internal var speechLanguages: Set<String> = ["en", "fr", "de", "es"]
        internal var dictationLanguages: Set<String> = ["en", "fr", "th"]
        internal var notReady: [AppleSpeechDictation.Recognizer] = []
        internal var heard: [AppleSpeechDictation.Heard] = []
        internal var asked: [[AppleSpeechDictation.Recognizer]] = []
    }

    internal final class StubBackend: AppleSpeechDictation.Backend {
        private let state: Mutex<StubState>

        internal var asked: [[AppleSpeechDictation.Recognizer]] { state.withLock(\.asked) }
        internal var isSpeechTranscriberAvailable: Bool { state.withLock(\.speechAvailable) }

        internal init(_ configure: (inout StubState) -> Void) {
            var initial: StubState = .init()
            configure(&initial)
            state = Mutex(initial)
        }

        private static func language(_ locale: Locale) -> String { locale.language.languageCode?.identifier ?? "" }

        internal func speechTranscriberLocale(equivalentTo locale: Locale) async -> Locale? {
            state.withLock { $0.speechLanguages.contains(Self.language(locale)) } ? locale : nil
        }

        internal func dictationTranscriberLocale(equivalentTo locale: Locale) async -> Locale? {
            state.withLock { $0.dictationLanguages.contains(Self.language(locale)) } ? locale : nil
        }

        internal func hasAnyDictationLocale() async -> Bool { state.withLock { !$0.dictationLanguages.isEmpty } }

        internal func ready(_ recognizers: [AppleSpeechDictation.Recognizer]) async throws
            -> [AppleSpeechDictation.Recognizer]
        {
            state.withLock { current in recognizers.filter { !current.notReady.contains($0) } }
        }

        internal func hear(
            pcm16kMono _: Data, with recognizers: [AppleSpeechDictation.Recognizer]
        ) async throws -> [AppleSpeechDictation.Heard] {
            try state.withLock { current in
                current.asked.append(recognizers)
                if current.failsFromHearing <= current.asked.count { throw AppleDictationError.transcriptionFailed }
                return current.heard
            }
        }

        deinit { _ = () }
    }

    private static func locales(_ names: String...) -> [Locale] { names.map(Locale.init(identifier:)) }

    private static func heard(_ text: String, sure confidence: Double) -> AppleSpeechDictation.Heard {
        .init(text: text, words: [.init(start: 0, end: 1, confidence: confidence)])
    }

    private let audio: Data = .init(repeating: 1, count: 64)

    /// Thai has only the other recognizer, which made sure English 10 times slower beside it (measured 23 Dec 2026): it
    /// hears only what the better one is unsure of.
    @Test
    internal func hisFirstThreeLanguagesAreHeardTheSlowerRecognizersOnlyInDoubt() async throws {
        let list: [Locale] = Self.locales("en_FR", "en_US", "th_TH", "fr_FR", "de_DE")
        let voice: Data = pcm([(6, -20)])
        let fast: [AppleSpeechDictation.Recognizer] = [
            .speech(Locale(identifier: "en_FR")), .speech(Locale(identifier: "fr_FR")),
        ]
        let sure: StubBackend = .init { $0.heard = [.init(text: "Hello", words: words(0, 6, sure: 0.95))] }
        #expect(try await AppleSpeechDictation(backend: sure).hear(pcm16kMono: voice, locales: list).text == "Hello")
        #expect(sure.asked == [fast])

        let doubtful: StubBackend = .init { $0.heard = [.init(text: "chuidu", words: words(0, 6, sure: 0.2))] }
        _ = try await AppleSpeechDictation(backend: doubtful).hear(pcm16kMono: voice, locales: list)
        #expect(doubtful.asked == [fast, [.dictation(Locale(identifier: "th_TH"))]])
    }

    @Test
    internal func theFirstWordsStandWhenTheSlowerRecognizerFails() async throws {
        let backend: StubBackend = .init {
            $0.heard = [.init(text: "chuidu", words: words(0, 6, sure: 0.2))]
            $0.failsFromHearing = 2
        }
        let heard = try await AppleSpeechDictation(backend: backend)
            .hear(pcm16kMono: pcm([(6, -20)]), locales: Self.locales("en_US", "th_TH"))
        #expect(heard.text == "chuidu")
        #expect(backend.asked.count == 2)
    }

    @Test
    internal func theLanguageAppleIsSurestOfWinsAndATieIsHisFirst() async throws {
        func said(_ heard: [AppleSpeechDictation.Heard]) async throws -> String {
            try await AppleSpeechDictation(backend: StubBackend { $0.heard = heard }).hear(
                pcm16kMono: audio, locales: Self.locales("en_US", "fr_FR")
            ).text
        }
        #expect(
            try await said([Self.heard("bone jaw", sure: 0.33), Self.heard("Bonjour", sure: 0.94)]) == "Bonjour")
        #expect(try await said([Self.heard("Okay", sure: 0.9), Self.heard("Ok", sure: 0.9)]) == "Okay")
        #expect(try await said([.init(text: "", words: []), Self.heard("Oui", sure: 0.6)]) == "Oui")
        #expect(try await said([.init(text: "", words: []), .init(text: "", words: [])]).isEmpty)
    }

    @Test
    internal func aLanguageStillDownloadingIsLeftOut() async throws {
        let french: AppleSpeechDictation.Recognizer = .speech(Locale(identifier: "fr_FR"))
        let backend: StubBackend = .init { $0.notReady = [french] }
        _ = try await AppleSpeechDictation(backend: backend).hear(
            pcm16kMono: audio, locales: Self.locales("en_US", "fr_FR"))
        #expect(backend.asked == [[.speech(Locale(identifier: "en_US"))]])
    }

    @Test
    internal func anOlderDeviceHearsWithTheOtherRecognizer() async throws {
        let backend: StubBackend = .init { $0.speechAvailable = false }
        _ = try await AppleSpeechDictation(backend: backend).hear(pcm16kMono: audio, locales: Self.locales("en_US"))
        #expect(backend.asked == [[.dictation(Locale(identifier: "en_US"))]])
    }

    @Test
    internal func aDeviceOrLanguageAppleCannotHearSaysWhich() async {
        let noDevice: StubBackend = .init { ($0.speechAvailable, $0.dictationLanguages) = (false, []) }
        await #expect(throws: AppleDictationError.unsupportedDevice) {
            try await AppleSpeechDictation(backend: noDevice).checkAvailability(locales: Self.locales("en_US"))
        }
        await #expect(throws: AppleDictationError.unsupportedLanguage) {
            try await AppleSpeechDictation(backend: StubBackend { _ in _ = () }).checkAvailability(
                locales: Self.locales("xx_XX"))
        }
        await #expect(throws: AppleDictationError.unsupportedLanguage) {
            try await AppleSpeechDictation.live.checkAvailability(locales: Self.locales("xx_XX"))
        }
    }

    @Test
    internal func noAudioIsNoWordsAndFinalPartsJoinWithoutDoubleSpaces() async throws {
        let backend: StubBackend = .init { _ in _ = () }
        for nothing in [Data(), Data([0])] {
            let heard = try await AppleSpeechDictation(backend: backend).hear(
                pcm16kMono: nothing, locales: Self.locales("en_US"))
            #expect(heard.text.isEmpty)
        }
        #expect(backend.asked.isEmpty)
        #expect(
            AppleSpeechDictation.joinFinalParts(["Hello, world.", " Second sentence."])
                == "Hello, world. Second sentence.")
        #expect(AppleSpeechDictation.joinFinalParts(["  ", "Only one  "]) == "Only one")
        #expect(AppleSpeechDictation.joinFinalParts([]).isEmpty)
    }
}
