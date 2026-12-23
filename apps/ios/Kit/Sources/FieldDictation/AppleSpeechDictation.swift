import Foundation

#if !os(watchOS)
    /// On-device dictation backed by Apple's `SpeechAnalyzer`, in the languages of the iPhone's own list at once: the
    /// one Apple is surest of is what he spoke, so nothing detects a language. No audio leaves the phone here;
    /// `AppleThenHost` decides when his paired computer hears it too.
    public struct AppleSpeechDictation: Sendable {
        /// One word (or run of them) with its times in the recording and Apple's confidence in it, 0 to 1.
        public struct Word: Equatable, Sendable {
            public let start: Double
            public let end: Double
            public let confidence: Double

            public init(start: Double, end: Double, confidence: Double) {
                (self.start, self.end, self.confidence) = (start, end, confidence)
            }
        }

        /// Apple's final words and its mean per-word confidence (0 to 1; nil when Apple gave none). Spoken in another
        /// language than the locale, Apple doesn't fail: it writes sound-alike words with a low confidence, or none.
        public struct Heard: Equatable, Sendable {
            public let text: String
            public let words: [Word]
            public var confidence: Double? {
                words.isEmpty ? nil : words.reduce(0) { $0 + $1.confidence } / Double(words.count)
            }

            public init(text: String, words: [Word]) {
                (self.text, self.words) = (text, words)
            }
        }

        /// Which of Apple's two recognizers hears a language: `SpeechTranscriber` is the better one and has fewer.
        internal enum Recognizer: Equatable, Sendable {
            case dictation(Locale)
            case speech(Locale)

            fileprivate var isSpeech: Bool { if case .speech = self { true } else { false } }
        }

        internal protocol Backend: Sendable {
            var isSpeechTranscriberAvailable: Bool { get }
            func speechTranscriberLocale(equivalentTo locale: Locale) async -> Locale?
            func dictationTranscriberLocale(equivalentTo locale: Locale) async -> Locale?
            func hasAnyDictationLocale() async -> Bool
            /// Those of `recognizers` whose models are on the phone. The others' are fetched meanwhile, for next time;
            /// with none there, the first is waited for.
            func ready(_ recognizers: [Recognizer]) async throws -> [Recognizer]
            /// What each hears in the same recording, in the same order.
            func hear(pcm16kMono: Data, with recognizers: [Recognizer]) async throws -> [Heard]
        }

        public static let live: Self = .init(backend: AppleSpeechLiveBackend())

        /// Each language more costs about 0.1 s and a model on the phone.
        private static let mostLanguages: Int = 3

        /// The iPhone's languages, his first one first (`Locale.preferredLanguages` avoids `CFBundleDevelopmentRegion`
        /// forcing English on non-English phones).
        public static var preferredLocales: [Locale] {
            Locale.preferredLanguages.isEmpty ? [.current] : Locale.preferredLanguages.map(Locale.init(identifier:))
        }

        private let backend: any Backend

        internal init(backend: any Backend) {
            self.backend = backend
        }

        /// Joins Apple Speech final segments while preserving Apple's inter-segment spacing across Latin and CJK
        /// scripts without introducing double spaces.
        internal static func joinFinalParts(_ parts: [String]) -> String {
            parts.joined().trimmingCharacters(in: .whitespacesAndNewlines)
        }

        /// Fast local preflight before opening the microphone: verifies on-device module and locale support without
        /// downloading assets or touching the network.
        public func checkAvailability(locales: [Locale] = Self.preferredLocales) async throws {
            _ = try await recognizers(for: locales)
        }

        /// Hears a finished 16 kHz mono little-endian Int16 PCM buffer in each of `locales` and returns the words of
        /// the language Apple is surest of.
        public func hear(pcm16kMono: Data, locales: [Locale] = Self.preferredLocales) async throws -> Heard {
            try Task.checkCancellation()
            let chosen: [Recognizer] = try await recognizers(for: locales)
            guard pcm16kMono.count >= MemoryLayout<Int16>.size else { return Heard(text: "", words: []) }
            let ready: [Recognizer] = try await backend.ready(chosen)
            // The better recognizer first: beside it the other one makes every language take many times
            // longer, so it hears only what the first is unsure of.
            var best: Heard = .init(text: "", words: [])
            for group in [ready.filter(\.isSpeech), ready.filter { !$0.isSpeech }] where !group.isEmpty {
                let heard: [Heard]
                do {
                    heard = try await backend.hear(pcm16kMono: pcm16kMono, with: group)
                } catch  where !(error is CancellationError) && !best.text.isEmpty {
                    break  // the first recognizers' words are better than none
                }
                // Ties go to his first language.
                best = heard.reduce(best) { best, next in
                    (next.confidence ?? 0) > (best.confidence ?? 0) || best.text.isEmpty ? next : best
                }
                if Doubt.of(best, pcm16kMono: pcm16kMono) == .sure { break }
            }
            return best
        }

        /// One recognizer per language, never two of one: `en-FR` and `en-US` are both English.
        private func recognizers(for locales: [Locale]) async throws -> [Recognizer] {
            var languages: Set<String> = []
            var found: [Recognizer] = []
            for locale in locales where found.count < Self.mostLanguages {
                let language: String = locale.language.languageCode?.identifier ?? locale.identifier
                guard !languages.contains(language) else { continue }
                if backend.isSpeechTranscriberAvailable,
                    let resolved: Locale = await backend.speechTranscriberLocale(equivalentTo: locale)
                {
                    found.append(.speech(resolved))
                } else if let resolved: Locale = await backend.dictationTranscriberLocale(equivalentTo: locale) {
                    found.append(.dictation(resolved))
                } else {
                    continue
                }
                languages.insert(language)
            }
            guard found.isEmpty else { return found }
            if !backend.isSpeechTranscriberAvailable, !(await backend.hasAnyDictationLocale()) {
                throw AppleDictationError.unsupportedDevice
            }
            throw AppleDictationError.unsupportedLanguage
        }
    }
#endif
