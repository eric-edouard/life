import Foundation
import ServerAPI

extension Dictation {
    /// Why a run couldn't open the microphone or start dictation (thrown by `begin`).
    public enum StartFailure: Error {
        case busy
        case notStarted
        case refused
        case unsupportedDevice
        case unsupportedLanguage
    }

    /// Why the last press brought no words, said on the field's top line, with what fixes it.
    public enum Problem: Equatable {
        case busy
        /// His computer refused or failed: its own reason for the record, the recording kept (`AppleThenHost`).
        case hostFailed(reason: String, audio: Data)
        /// His computer answered that its speech service is starting or busy, or gave no answer in time.
        case hostNotReady(Data)
        /// His computer has no speech service at all.
        case hostOff(Data)
        /// The phone's speech model isn't here yet and no computer is paired to write it meanwhile.
        case localUnavailable(Data)
        /// His computer, or its answer, was never reached (`DictationFailure`).
        case notReached(Data)
        case notStarted
        case notWritten
        /// It failed some other way, or it was found on disk: the recording waits for Try again.
        case notWrittenRetry(Data)
        /// Heard through, and no word in it.
        case nothingHeard(Data)
        case refused
        case unsupportedDevice
        case unsupportedLanguage
        /// Its words are in the field, but may be another language's sound-alikes: a Send waits for his look.
        case unsure

        /// What happened, then a muted line with what comes next. The first stays on one line beside its button.
        public var line: String {
            switch self {
            case .notReached: "Can’t reach your computer\nYour recording is saved. Life keeps trying."
            case .hostNotReady: "Your computer isn’t ready\nYour recording is saved. Life keeps trying."
            case .localUnavailable: "Speech is downloading\nYour recording is saved. Life keeps trying."
            case .hostOff: "Speech isn’t set up\nTurn it on in Life on your computer. Your recording is saved."
            case .hostFailed: "Your computer had a problem\nYour recording is saved."
            case .nothingHeard: "No words heard\nYour recording is saved."
            case .notWrittenRetry: "Not written yet\nYour recording is saved."
            case .notWritten: "Nothing was recorded"
            case .refused: "Life cannot use the microphone."
            case .busy: "The microphone is busy. Try again after your call."
            case .notStarted: "Dictation could not start. Try again."
            case .unsupportedDevice: "On-device dictation isn’t supported on this iPhone."
            case .unsupportedLanguage: "On-device dictation doesn’t support this language."
            case .unsure: "Some words may be wrong.\nCheck them before you send."
            }
        }

        /// What happened, without what to do about it.
        public var title: String { String(line.prefix { $0 != "\n" }) }

        /// The quiet link after the line, when one fixes it: "Try again" retries the same saved recording;
        /// "Speak again" opens the microphone when no audio exists.
        public var fix: (title: String, symbol: String)? {
            switch self {
            case _ where hasSavedAudio: ("Try again", "mic")
            case .notWritten: ("Speak again", "mic")
            case .refused: ("Open Settings", "arrow.up.right")
            default: nil
            }
        }

        /// The recording held for another try.
        public var savedAudio: Data? {
            switch self {
            case .notReached(let audio), .hostFailed(_, let audio), .hostNotReady(let audio), .hostOff(let audio),
                .localUnavailable(let audio), .notWrittenRetry(let audio), .nothingHeard(let audio):
                audio
            default: nil
            }
        }

        /// True when a saved recording is held for retry (caller can also offer Discard).
        public var hasSavedAudio: Bool { savedAudio != nil }

        /// It passes without him: a computer waking up, a speech model arriving. Life tries again by itself.
        internal var passesByItself: Bool {
            switch self {
            case .notReached, .hostNotReady, .localUnavailable: true
            default: false
            }
        }

        internal init(_ failure: StartFailure) {
            switch failure {
            case .refused: self = .refused
            case .busy: self = .busy
            case .notStarted: self = .notStarted
            case .unsupportedDevice: self = .unsupportedDevice
            case .unsupportedLanguage: self = .unsupportedLanguage
            }
        }

        internal static func forFailure(_ error: any Error, audio: Data) -> Self {
            if let host: AppleThenHost.HostFailure = error as? AppleThenHost.HostFailure {
                return .forHostFailure(host.underlying, audio: audio)
            }
            if let apple: AppleDictationError = error as? AppleDictationError {
                switch apple {
                case .unsupportedDevice: return .unsupportedDevice
                case .unsupportedLanguage: return .unsupportedLanguage
                case .modelUnavailable: return .localUnavailable(audio)
                case .transcriptionFailed: return audio.isEmpty ? .notWritten : .notWrittenRetry(audio)
                }
            }
            return audio.isEmpty ? .notWritten : .notWrittenRetry(audio)
        }

        /// The host's own refusal, or a host never reached.
        private static func forHostFailure(_ error: any Error, audio: Data) -> Self {
            switch error {
            case is AppleThenHost.OutOfTime: return .hostNotReady(audio)
            case ServerClient.ClientError.server(status: 503, code: "identity_busy", message: _):
                return .hostNotReady(audio)
            case ServerClient.ClientError.server(status: 503, code: "transcription_off", message: _):
                return .hostOff(audio)
            case ServerClient.ClientError.server(_, _, let message) where !message.isEmpty:
                return .hostFailed(reason: message, audio: audio)
            default: break
            }
            if DictationFailure(error) == .notReached { return .notReached(audio) }
            return audio.isEmpty ? .notWritten : .notWrittenRetry(audio)
        }
    }
}
