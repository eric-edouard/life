#if DEBUG && targetEnvironment(simulator)
    import FieldDictation
    import Foundation

    internal enum E2EComposer {
        /// Lands made-up words in the real composer without opening the microphone; `E2E_COMPOSER_UNSURE` marks them.
        @MainActor internal static var replay: (begin: Dictation.Begin, words: Dictation.Words)? {
            let words: String
            let isUnsure: Bool
            if E2E.isOn, let envWords = ProcessInfo.processInfo.environment["E2E_COMPOSER_WORDS"] {
                words = envWords
                isUnsure = ProcessInfo.processInfo.environment["E2E_COMPOSER_UNSURE"] != nil
            } else if PluginChatPreview.selected == "dictating" {
                words = "Can you compare the two notes?"
                isUnsure = false
            } else {
                return nil
            }
            return (
                begin: { _ in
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
