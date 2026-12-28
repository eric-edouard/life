#if DEBUG && targetEnvironment(simulator)
    import FieldDictation
    import Foundation

    internal enum E2EComposer {
        /// Lands made-up words in the real composer without opening the microphone; `E2E_COMPOSER_UNSURE` marks them,
        /// `E2E_COMPOSER_DELAY_MS` delays microphone open, and `E2E_COMPOSER_FAIL` simulates a start failure.
        @MainActor internal static var replay: (begin: Dictation.Begin, words: Dictation.Words)? {
            let env = ProcessInfo.processInfo.environment
            guard E2E.isOn, let words = env["E2E_COMPOSER_WORDS"] else { return nil }
            let isUnsure = env["E2E_COMPOSER_UNSURE"] != nil
            let delayMs = env["E2E_COMPOSER_DELAY_MS"].flatMap(Int.init) ?? 0
            let shouldFail = env["E2E_COMPOSER_FAIL"] != nil
            return (
                begin: { _ in
                    if delayMs > 0 { try await Task.sleep(for: .milliseconds(delayMs)) }
                    if shouldFail { throw Dictation.StartFailure.notStarted }
                    var sample = 0
                    return DictationRun(
                        level: {
                            sample += 1
                            return 0.003 + 0.05 * abs(sin(Float(sample) * 0.29) * cos(Float(sample) * 0.12))
                        },
                        finish: { Data(words.utf8) })
                },
                words: { .init(text: String(decoding: $0, as: UTF8.self), isUnsure: isUnsure) }
            )
        }
    }
#endif
