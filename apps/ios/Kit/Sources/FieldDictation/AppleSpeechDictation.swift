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
            /// The languages it was heard in, by code ("fr"): never what was said.
            public var languages: [String] = []
            public var confidence: Double? {
                words.isEmpty ? nil : words.reduce(0) { $0 + $1.confidence } / Double(words.count)
            }

            public init(text: String, words: [Word]) {
                (self.text, self.words) = (text, words)
            }
        }

        /// Which of Apple's two recognizers hears a language: `SpeechTranscriber` is the better one and has fewer.
        internal enum Recognizer: Hashable, Sendable {
            case dictation(Locale)
            case speech(Locale)

            fileprivate var isSpeech: Bool { if case .speech = self { true } else { false } }

            internal var language: String {
                switch self {
                case .dictation(let locale), .speech(let locale): AppleSpeechDictation.language(of: locale)
                }
            }
        }

        internal protocol Backend: Sendable {
            var isSpeechTranscriberAvailable: Bool { get }
            /// Why the last fetch of a model failed, nil when none did (`AppleThenHost.Trace.appleError`).
            var modelError: String? { get }
            func speechTranscriberLocale(equivalentTo locale: Locale) async -> Locale?
            func dictationTranscriberLocale(equivalentTo locale: Locale) async -> Locale?
            func hasAnyDictationLocale() async -> Bool
            /// Those of `recognizers` whose models are on the phone, never waiting. The others' are fetched meanwhile, and
            /// nothing a dictation does stops that.
            func ready(_ recognizers: [Recognizer]) async throws -> [Recognizer]
            /// What each hears in the same recording, in the same order, or `AppleHearingFailure`.
            func hear(pcm16kMono: Data, with recognizers: [Recognizer]) async throws -> [Heard]
        }

        public static let live: Self = .init(backend: AppleSpeechLiveBackend())

        /// Each language more costs about 0.1 s and a model on the phone.
        private static let mostLanguages: Int = 4
        /// How many of the iPhone's list come before his keyboards'.
        private static let listedFirst: Int = 3

        /// The iPhone's languages, his first one first (`Locale.preferredLanguages` avoids `CFBundleDevelopmentRegion`
        /// forcing English on non-English phones).
        public static var preferredLocales: [Locale] {
            Locale.preferredLanguages.isEmpty ? [.current] : Locale.preferredLanguages.map(Locale.init(identifier:))
        }

        /// The languages he may speak: the first three of the iPhone's list, then his keyboards', since someone with an
        /// English iPhone and a French keyboard writes French.
        public static func spokenLocales(
            preferred: [Locale] = Self.preferredLocales, keyboards: [String]
        ) -> [Locale] {
            var languages: Set<String> = []
            let listed: [Locale] = preferred.filter { languages.insert(language(of: $0)).inserted }
            let typed: [Locale] = keyboards.map(Locale.init(identifier:)).filter {
                languages.insert(language(of: $0)).inserted
            }
            return Array(listed.prefix(listedFirst)) + typed + Array(listed.dropFirst(listedFirst))
        }

        public static func language(of locale: Locale) -> String {
            locale.language.languageCode?.identifier ?? locale.identifier
        }

        internal var modelError: String? { backend.modelError }
        private let backend: any Backend
        private let checkEvery: Duration

        internal init(backend: any Backend, checkEvery: Duration = .seconds(1)) {
            (self.backend, self.checkEvery) = (backend, checkEvery)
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

        /// Has the models of `locales` fetched before he needs them, and gives the languages still missing one ("und"
        /// when Apple hears none of them here).
        @discardableResult
        public func prepare(locales: [Locale]) async -> [String] {
            do {
                let chosen: [Recognizer] = try await recognizers(for: locales)
                let ready: [Recognizer] = try await backend.ready(chosen)
                return chosen.filter { !ready.contains($0) }.map(\.language)
            } catch {
                return ["und"]  // nothing to fetch: the next dictation says why
            }
        }

        /// Hears it again each time a model missing from `heard` arrives, until Apple's words are good or `limit` is
        /// over: the best of them, nil when none was missing or none came. Throws when one came and hearing still failed.
        public func hearOnceReady(
            pcm16kMono: Data, locales: [Locale], heardIn heard: [String], within limit: Duration
        ) async throws -> Heard? {
            let chosen: [Recognizer] = try await recognizers(for: locales)
            var ready: Int = heard.count
            var best: Heard?
            var failure: (any Error)?
            let deadline: ContinuousClock.Instant = .now + limit
            while ready < chosen.count {
                let now: Int = try await backend.ready(chosen).count
                if now > ready {
                    ready = now
                    do {
                        let again: Heard = try await hear(pcm16kMono: pcm16kMono, locales: locales)
                        failure = nil
                        if !again.text.isEmpty {
                            best = again
                            if Doubt.of(again, pcm16kMono: pcm16kMono) != .strong { break }
                        }
                    } catch  where !(error is CancellationError) {
                        failure = error  // another model may still come
                    }
                }
                guard ready < chosen.count, ContinuousClock.now < deadline else { break }
                try await Task.sleep(for: checkEvery)
            }
            if best == nil, let failure { throw failure }
            return best
        }

        /// Hears a finished 16 kHz mono little-endian Int16 PCM buffer in each of `locales` and returns the words of
        /// the language Apple is surest of.
        public func hear(pcm16kMono: Data, locales: [Locale] = Self.preferredLocales) async throws -> Heard {
            try Task.checkCancellation()
            let chosen: [Recognizer] = try await recognizers(for: locales)
            guard pcm16kMono.count >= MemoryLayout<Int16>.size else { return Heard(text: "", words: []) }
            let ready: [Recognizer] = try await backend.ready(chosen)
            guard !ready.isEmpty else { throw AppleDictationError.modelUnavailable }
            // The better recognizer first: beside it the other one makes every language take many times
            // longer, so it hears only what the first is unsure of.
            var best: Heard = .init(text: "", words: [])
            for group in [ready.filter(\.isSpeech), ready.filter { !$0.isSpeech }] where !group.isEmpty {
                let heard: [Heard]
                do {
                    heard = try await hearEach(pcm16kMono, with: group)
                } catch  where !(error is CancellationError) && !best.text.isEmpty {
                    break  // the first recognizers' words are better than none
                }
                // Ties go to his first language.
                best = heard.reduce(best) { best, next in
                    (next.confidence ?? 0) > (best.confidence ?? 0) || best.text.isEmpty ? next : best
                }
                if Doubt.of(best, pcm16kMono: pcm16kMono) == .sure { break }
            }
            best.languages = ready.map(\.language)
            return best
        }

        /// All of `group` at once, and each alone when that fails: one language Apple can't hear never takes the others'
        /// words with it.
        private func hearEach(_ pcm: Data, with group: [Recognizer]) async throws -> [Heard] {
            do {
                return try await backend.hear(pcm16kMono: pcm, with: group)
            } catch let error where !(error is CancellationError) && group.count > 1 {
                var heard: [Heard] = []
                for recognizer in group {
                    do { heard += try await backend.hear(pcm16kMono: pcm, with: [recognizer]) } catch {
                        try Task.checkCancellation()
                    }
                }
                guard !heard.isEmpty else { throw error }
                return heard
            }
        }

        /// One recognizer per language, never two of one: `en-FR` and `en-US` are both English.
        private func recognizers(for locales: [Locale]) async throws -> [Recognizer] {
            var languages: Set<String> = []
            var found: [Recognizer] = []
            for locale in locales where found.count < Self.mostLanguages {
                let language: String = Self.language(of: locale)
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
