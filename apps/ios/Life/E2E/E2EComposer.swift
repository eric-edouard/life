#if DEBUG && targetEnvironment(simulator)
    import FieldDictation
    import Foundation
    import ServerAPI
    import Synchronization

    internal enum E2EComposer {
        @MainActor private static var endBefore: (@MainActor () -> Void)?

        /// How many more tries the computer answers that speech isn't set up (`E2E_COMPOSER_HOST_OFF`).
        nonisolated private static let hostOffLeft: Mutex<Int> = .init(
            ProcessInfo.processInfo.environment["E2E_COMPOSER_HOST_OFF"].flatMap { Int($0) } ?? 0)

        /// Lands made-up words in any real field without opening the microphone; `E2E_COMPOSER_UNSURE` marks them, and
        /// with `E2E_COMPOSER_LIVE` the computer hears them while he speaks.
        @MainActor internal static var replay:
            (begin: Dictation.Begin, words: Dictation.Words, ahead: @Sendable (Data) async -> Dictation.Written?)?
        {
            let words: String
            let isUnsure: Bool
            let isLive = ProcessInfo.processInfo.environment["E2E_COMPOSER_LIVE"] != nil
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
                begin: { ended in
                    // One microphone, as on a phone: a new recording ends the one before it.
                    endBefore?()
                    endBefore = ended
                    var sample = 0
                    return DictationRun(
                        level: {
                            sample += 1
                            return 0.003 + 0.05 * abs(sin(Float(sample) * 0.29) * cos(Float(sample) * 0.12))
                        },
                        audioSoFar: { Data(words.utf8) },
                        finish: { Data(words.utf8) })
                },
                words: { audio in
                    let isOff = hostOffLeft.withLock { left in
                        left -= 1
                        return left >= 0
                    }
                    if isOff {
                        throw AppleThenHost.HostFailure(
                            ServerClient.ClientError.server(status: 503, code: "transcription_off", message: "off"))
                    }
                    return .init(text: String(decoding: audio, as: UTF8.self), isUnsure: isUnsure)
                },
                ahead: { _ in .init(text: words, isFromHost: isLive) }
            )
        }
    }
#endif
