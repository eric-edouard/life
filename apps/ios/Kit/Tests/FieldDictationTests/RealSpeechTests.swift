#if os(macOS)
    import Foundation
    import Speech
    import Testing
    @testable import FieldDictation

    /// A first dictation on Apple's real engine, in every language Apple hears and this Mac has a voice for: an English
    /// phone with that language's keyboard, no speech model yet, and a computer that never answers. Every other test fakes
    /// the engine, so none of them sees Apple withhold a model or hear nothing. It downloads Apple's models:
    /// `LIFE_REAL_SPEECH=1` runs it. An iPhone simulator has no engine to hear with, and an iPhone's own may still differ.
    @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["LIFE_REAL_SPEECH"] == "1"))
    internal struct RealSpeechTests {
        /// The real engine as an iPhone without Apple's better recognizer has it.
        private struct OlderPhone: AppleSpeechDictation.Backend {
            private let live: AppleSpeechLiveBackend = .init()
            var isSpeechTranscriberAvailable: Bool { false }
            var modelError: String? { live.modelError }

            func speechTranscriberLocale(equivalentTo _: Locale) async -> Locale? { nil }
            func dictationTranscriberLocale(equivalentTo locale: Locale) async -> Locale? {
                await live.dictationTranscriberLocale(equivalentTo: locale)
            }
            func hasAnyDictationLocale() async -> Bool { await live.hasAnyDictationLocale() }
            func ready(
                _ recognizers: [AppleSpeechDictation.Recognizer]
            ) async throws -> [AppleSpeechDictation.Recognizer] { try await live.ready(recognizers) }
            func hear(
                pcm16kMono: Data, with recognizers: [AppleSpeechDictation.Recognizer]
            ) async throws -> [AppleSpeechDictation.Heard] {
                try await live.hear(pcm16kMono: pcm16kMono, with: recognizers)
            }
        }

        private struct Voice {
            let name: String
            let locale: Locale
            /// What the voice says of itself, in its own language.
            let sample: String
        }

        private static func say(_ arguments: [String]) throws -> Data {
            let (say, out) = (Process(), Pipe())
            say.executableURL = URL(filePath: "/usr/bin/say")
            say.arguments = arguments
            say.standardOutput = out
            try say.run()
            let said = out.fileHandleForReading.readDataToEndOfFile()
            say.waitUntilExit()
            try #require(say.terminationStatus == 0, "this Mac has no voices")
            return said
        }

        /// One voice a language: never an American one (most are jokes), nor one that introduces itself in English only.
        private static func voices() throws -> [Voice] {
            var languages: Set<String> = []
            return try #require(String(bytes: try say(["-v", "?"]), encoding: .utf8)).split(separator: "\n").compactMap
            { line in
                guard let parts = line.wholeMatch(of: /([^(]+?)\s+([a-z]{2,3}_[A-Z0-9]+)\s+# (.+)/) else { return nil }
                let locale = Locale(identifier: String(parts.2))
                let language = AppleSpeechDictation.language(of: locale)
                guard parts.2 != "en_US", language == "en" || !parts.3.hasPrefix("Hello!"),
                    languages.insert(language).inserted
                else { return nil }
                return .init(name: String(parts.1), locale: locale, sample: String(parts.3))
            }
        }

        private static func spoken(by voice: Voice) throws -> Data {
            let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).wav")
            defer { try? FileManager.default.removeItem(at: file) }
            _ = try say([
                "-v", voice.name, "--file-format=WAVE", "--data-format=LEI16@16000", "-o", file.path, voice.sample,
            ])
            // `say` pads the WAVE header to 4096 bytes.
            return Data(try Data(contentsOf: file).dropFirst(4_096))
        }

        /// How much of `sample` came through, 0 to 1, by letters in order: a name is often spelled another way.
        private static func share(of sample: String, in written: String) -> Double {
            let (said, got) = (sample.lowercased().filter(\.isLetter), written.lowercased().filter(\.isLetter))
            let missed = got.difference(from: said).removals.count
            return 1 - Double(missed) / Double(max(said.count, 1))
        }

        @Test(arguments: [false, true])
        internal func aFirstDictationNeedsNoComputer(isOlderPhone: Bool) async throws {
            let speech: AppleSpeechDictation = isOlderPhone ? .init(backend: OlderPhone()) : .live
            let voices = try Self.voices()
            var (heardLanguages, missing): ([String], Int) = ([], 0)
            for voice in voices {
                let language = AppleSpeechDictation.language(of: voice.locale)
                do { try await speech.checkAvailability(locales: [voice.locale]) } catch { continue }
                // As on a fresh install, whatever this Mac heard before.
                for reserved in await AssetInventory.reservedLocales {
                    _ = await AssetInventory.release(reservedLocale: reserved)
                }
                let asleep: AppleThenHost.Host = .init(hear: { _, _ in
                    try await Task.sleep(for: .seconds(3_600))
                    throw CancellationError()
                })
                let locales = AppleSpeechDictation.spokenLocales(
                    preferred: [.init(identifier: "en-US")], keyboards: ["en-US", voice.locale.identifier(.bcp47)])
                print("real speech: asking", language, isOlderPhone ? "older" : "newer")
                fflush(nil)
                let heard: AppleThenHost = .init(host: asleep, phone: .init(speech, locales: { locales }))
                let start = ContinuousClock.now
                var written: Dictation.Written?
                var failure = ""
                do { written = try await heard.words(try Self.spoken(by: voice)) } catch { failure = "\(error)" }
                let trace = await heard.trace
                let share = Self.share(of: voice.sample, in: written?.text ?? "")
                print(
                    "real speech:", language, isOlderPhone ? "older" : "newer", start.duration(to: .now), share,
                    written?.text ?? failure, trace)
                #expect(share >= 0.5, "\(language): \(written?.text ?? failure)")
                heardLanguages.append(language)
                missing += trace.phone == .modelMissing || !trace.missing.isEmpty ? 1 : 0
            }
            #expect(heardLanguages.count > 1, "one language proves nothing of the others")
            #expect(missing > 0, "every model was here already")
        }
    }
#endif
