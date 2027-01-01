import Foundation
@testable import FieldDictation
import Synchronization
import Testing

@Suite
internal struct AppleSpeechDictationTests {
    internal struct StubState: Sendable {
        internal var failsFromHearing: Int = .max
        /// A language whose recognizer breaks every hearing it takes part in.
        internal var broken: String?
        internal var speechAvailable: Bool = true
        internal var speechLanguages: Set<String> = ["en", "fr", "de", "es"]
        internal var dictationLanguages: Set<String> = ["en", "fr", "th"]
        internal var notReady: [AppleSpeechDictation.Recognizer] = []
        internal var heard: [AppleSpeechDictation.Heard] = []
        internal var asked: [[AppleSpeechDictation.Recognizer]] = []
    }

    internal final class StubBackend: AppleSpeechDictation.Backend {
        internal let modelError: String? = nil
        private let state: Mutex<StubState>

        internal var asked: [[AppleSpeechDictation.Recognizer]] { state.withLock(\.asked) }
        internal var isSpeechTranscriberAvailable: Bool { state.withLock(\.speechAvailable) }

        internal init(_ configure: (inout StubState) -> Void) {
            var initial: StubState = .init()
            configure(&initial)
            state = Mutex(initial)
        }

        internal func install(_ recognizer: AppleSpeechDictation.Recognizer) {
            state.withLock { $0.notReady.removeAll { $0 == recognizer } }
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
                if let broken = current.broken {
                    if recognizers.contains(where: { $0.language == broken }) {
                        throw AppleDictationError.transcriptionFailed
                    }
                    return recognizers.map { AppleSpeechDictationTests.heard($0.language, sure: 0.9) }
                }
                return current.heard
            }
        }

        deinit { _ = () }
    }

    private static func locales(_ names: String...) -> [Locale] { names.map(Locale.init(identifier:)) }

    fileprivate static func heard(_ text: String, sure confidence: Double) -> AppleSpeechDictation.Heard {
        .init(text: text, words: [.init(start: 0, end: 1, confidence: confidence)])
    }

    private let audio: Data = .init(repeating: 1, count: 64)

    /// Thai has only the other recognizer, which made sure English 10 times slower beside it (measured 23 Dec 2026): it
    /// hears only what the better one is unsure of.
    @Test
    internal func hisFirstFourLanguagesAreHeardTheSlowerRecognizersOnlyInDoubt() async throws {
        let list: [Locale] = Self.locales("en_FR", "en_US", "th_TH", "fr_FR", "de_DE", "es_ES")
        let voice: Data = pcm([(6, -20)])
        let fast: [AppleSpeechDictation.Recognizer] = [
            .speech(Locale(identifier: "en_FR")), .speech(Locale(identifier: "fr_FR")),
            .speech(Locale(identifier: "de_DE")),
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

    @Test(arguments: ["en", "fr", "de"])
    internal func oneBrokenLanguageNeverTakesTheOthersWords(broken: String) async throws {
        let backend: StubBackend = .init { $0.broken = broken }
        let speech: AppleSpeechDictation = .init(backend: backend)
        let heard = try await speech.hear(
            pcm16kMono: pcm([(6, -20)]), locales: Self.locales("en_US", "fr_FR", "de_DE"))
        #expect(heard.text == (broken == "en" ? "fr" : "en"))
        await #expect(throws: AppleDictationError.transcriptionFailed) {
            try await speech.hear(pcm16kMono: audio, locales: [Locale(identifier: broken)])
        }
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

    /// An English iPhone with a French keyboard: French is heard too, before the languages far down his list.
    @Test
    internal func hisKeyboardsLanguagesAreSpokenToo() {
        let spoken: [Locale] = AppleSpeechDictation.spokenLocales(
            preferred: Self.locales("en_US", "en_GB", "de_DE", "it_IT", "es_ES"), keyboards: ["en-US", "fr-FR"])
        #expect(spoken.map(AppleSpeechDictation.language(of:)) == ["en", "de", "it", "fr", "es"])
        #expect(AppleSpeechDictation.spokenLocales(preferred: Self.locales("en_US"), keyboards: ["fr-FR"]).count == 2)
    }

    /// The first dictation in a language never waits on Apple's download, and is heard once the model came.
    @Test
    internal func aRecordingIsHeardOnceItsModelCame() async throws {
        let voice: Data = pcm([(6, -20)])
        let french: AppleSpeechDictation.Recognizer = .speech(Locale(identifier: "fr_FR"))
        let backend: StubBackend = .init {
            $0.notReady = [french]
            $0.heard = [.init(text: "Bonjour", words: words(0, 6, sure: 0.95))]
        }
        let speech: AppleSpeechDictation = .init(backend: backend, checkEvery: .milliseconds(5))
        let list: [Locale] = Self.locales("fr_FR")
        #expect(await speech.prepare(locales: list) == ["fr"])
        await #expect(throws: AppleDictationError.modelUnavailable) {
            try await speech.hear(pcm16kMono: voice, locales: list)
        }
        let none = try await speech.hearOnceReady(
            pcm16kMono: voice, locales: list, heardIn: [], within: .milliseconds(20))
        #expect(none == nil && backend.asked.isEmpty)

        async let late = speech.hearOnceReady(pcm16kMono: voice, locales: list, heardIn: [], within: .seconds(30))
        try await Task.sleep(for: .milliseconds(20))
        backend.install(french)
        #expect(try await late?.text == "Bonjour")
        #expect(await speech.prepare(locales: list).isEmpty)
    }
}
