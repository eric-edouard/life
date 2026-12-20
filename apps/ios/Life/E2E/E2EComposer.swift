#if DEBUG && targetEnvironment(simulator)
    import FieldDictation
    import Foundation

    internal enum E2EComposer {
        /// Mode for composer E2E replay (`pairedHost` by default; `apple` exercises the 1-row no-preview fold).
        internal static var mode: PhoneDictationMode {
            ProcessInfo.processInfo.environment["E2E_COMPOSER_MODE"].flatMap(PhoneDictationMode.init(rawValue:))
                ?? .pairedHost
        }

        /// Replay short, wrapped and corrected partials in the real composer without opening the microphone.
        @MainActor internal static var replay: DictationDestination? {
            guard E2E.isOn, let script = ProcessInfo.processInfo.environment["E2E_COMPOSER_WORDS"],
                let path = UserDefaults.standard.string(forKey: "e2eDir")
            else { return nil }
            let directory = URL(filePath: path)
            let phrases = script.components(separatedBy: "\n")
            return DictationDestination(
                begin: { _ in
                    var sample = 0
                    return DictationRun(
                        level: {
                            sample += 1
                            return 0.003 + 0.05 * abs(sin(Float(sample) * 0.29) * cos(Float(sample) * 0.12))
                        },
                        previewAudio: {
                            let next = FakeLife.step(in: directory)
                            guard next >= 0, next < phrases.count - 1 else { return nil }
                            return Data(phrases[next].utf8)
                        },
                        finish: { Data((phrases.last ?? "").utf8) })
                },
                words: { String(decoding: $0, as: UTF8.self) })
        }
    }
#endif
