#if os(macOS)
    import Foundation
    import Speech
    import Testing
    @testable import FieldDictation

    /// A pilot's first dictation on Apple's real engine: an English phone with a French keyboard, no speech model yet,
    /// French spoken, and a computer that never answers. Every other test fakes the engine, so none of them sees Apple
    /// withhold a model or hear nothing. It downloads Apple's models: `LIFE_REAL_SPEECH=1` runs it, on a Mac with a French
    /// voice. An iPhone simulator has no engine to hear with, and an iPhone's own may still differ.
    @Suite(.serialized, .enabled(if: ProcessInfo.processInfo.environment["LIFE_REAL_SPEECH"] == "1"))
    internal struct RealSpeechTests {
        /// The real engine as an iPhone without Apple's better recognizer has it.
        private struct OlderPhone: AppleSpeechDictation.Backend {
            private let live: AppleSpeechLiveBackend = .init()
            internal var isSpeechTranscriberAvailable: Bool { false }
            internal var whyMissing: String? { live.whyMissing }

            internal func speechTranscriberLocale(equivalentTo _: Locale) async -> Locale? { nil }
            internal func dictationTranscriberLocale(equivalentTo locale: Locale) async -> Locale? {
                await live.dictationTranscriberLocale(equivalentTo: locale)
            }
            internal func hasAnyDictationLocale() async -> Bool { await live.hasAnyDictationLocale() }
            internal func ready(
                _ recognizers: [AppleSpeechDictation.Recognizer]
            ) async throws -> [AppleSpeechDictation.Recognizer] { try await live.ready(recognizers) }
            internal func hear(
                pcm16kMono: Data, with recognizers: [AppleSpeechDictation.Recognizer]
            ) async throws -> [AppleSpeechDictation.Heard] {
                try await live.hear(pcm16kMono: pcm16kMono, with: recognizers)
            }
        }

        private static func spoken(_ words: String) throws -> Data {
            let file = FileManager.default.temporaryDirectory.appending(path: "\(UUID().uuidString).wav")
            defer { try? FileManager.default.removeItem(at: file) }
            let say = Process()
            say.executableURL = URL(filePath: "/usr/bin/say")
            say.arguments = [
                "-v", "Thomas", "--file-format=WAVE", "--data-format=LEI16@16000", "-o", file.path, words,
            ]
            try say.run()
            say.waitUntilExit()
            try #require(say.terminationStatus == 0, "this Mac has no French voice")
            // `say` pads the WAVE header to 4096 bytes.
            return Data(try Data(contentsOf: file).dropFirst(4_096))
        }

        @Test(arguments: [false, true])
        internal func aFirstFrenchDictationNeedsNoComputer(isOlderPhone: Bool) async throws {
            let speech: AppleSpeechDictation = isOlderPhone ? .init(backend: OlderPhone()) : .live
            let locales: [Locale] = AppleSpeechDictation.spokenLocales(
                preferred: [.init(identifier: "en-US")], keyboards: ["en-US", "fr-FR"])
            // As on a fresh install, whatever this Mac heard before.
            for reserved in await AssetInventory.reservedLocales {
                _ = await AssetInventory.release(reservedLocale: reserved)
            }
            let asleep: AppleThenHost.Host = .init(hear: { _, _ in
                try await Task.sleep(for: .seconds(3_600))
                throw CancellationError()
            })
            let heard: AppleThenHost = .init(host: asleep, phone: .init(speech, locales: { locales }))
            let audio = try Self.spoken("Rappelle-moi demain matin d'appeler le dentiste.")
            let start = ContinuousClock.now
            let written = try await heard.words(audio)
            let trace = await heard.trace
            print("real speech:", isOlderPhone, start.duration(to: .now), trace)
            #expect(trace.phone == .modelMissing, "the model was here already")
            #expect(written.text.lowercased().contains("dentiste") && !written.isUnsure && !written.isFromHost)
        }
    }
#endif
