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
        /// Apple couldn't hear it and his computer, asked instead, refused or failed: its own reason, the recording kept
        /// for Try again (`AppleThenHost`).
        case hostFailed(reason: String, audio: Data)
        /// On-device Apple Speech could not finish (model asset download failed or timed out); the same recording
        /// may be retried locally without touching the host.
        case localUnavailable(Data)
        /// Nothing reached the paid step, or its answer was lost on the way: the same recording may go again
        /// (`DictationFailure`).
        case notReached(Data)
        case notStarted
        case notWritten
        /// Transcription returned empty or incomplete words, while the recording is preserved on disk for Try again.
        case notWrittenRetry(Data)
        case refused
        case unsupportedDevice
        case unsupportedLanguage

        public var line: String {
            switch self {
            case .notReached: "Your computer did not answer."
            case .hostFailed(let reason, _): "Your computer could not write it: \(reason)."
            case .localUnavailable: "On-device dictation isn’t ready. Check your connection and try again."
            case .notWritten: "Not written. Please say it again."
            case .notWrittenRetry: "Error during transcription.\nYour audio is saved."
            case .refused: "Life cannot use the microphone."
            case .busy: "The microphone is busy. Try again after your call."
            case .notStarted: "Dictation could not start. Try again."
            case .unsupportedDevice: "On-device dictation isn’t supported on this iPhone."
            case .unsupportedLanguage: "On-device dictation doesn’t support this language."
            }
        }

        /// The quiet link after the line, when one fixes it: "Try again" retries the same saved recording;
        /// "Speak again" opens the microphone when no audio exists.
        public var fix: (title: String, symbol: String)? {
            switch self {
            case .notReached, .hostFailed, .localUnavailable, .notWrittenRetry: ("Try again", "mic")
            case .notWritten: ("Speak again", "mic")
            case .refused: ("Open Settings", "arrow.up.right")
            case .busy, .notStarted, .unsupportedDevice, .unsupportedLanguage: nil
            }
        }

        /// True when a saved recording is held for retry (caller can also offer Discard).
        public var hasSavedAudio: Bool {
            switch self {
            case .notReached, .hostFailed, .localUnavailable, .notWrittenRetry: true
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

        internal static func forFailure(_ error: any Error, audio: Data, isLocal: Bool) -> Self {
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
            if isLocal {
                if let urlError: URLError = error as? URLError, urlError.code == .timedOut {
                    return .localUnavailable(audio)
                }
                return audio.isEmpty ? .notWritten : .notWrittenRetry(audio)
            }
            if DictationFailure(error) == .notReached {
                return .notReached(audio)
            }
            return audio.isEmpty ? .notWritten : .notWrittenRetry(audio)
        }

        /// The host's own refusal says its reason; a host never reached says so.
        private static func forHostFailure(_ error: any Error, audio: Data) -> Self {
            if case ServerClient.ClientError.server(_, _, let message) = error, !message.isEmpty {
                return .hostFailed(reason: message, audio: audio)
            }
            if DictationFailure(error) == .notReached { return .notReached(audio) }
            return audio.isEmpty ? .notWritten : .notWrittenRetry(audio)
        }
    }
}
