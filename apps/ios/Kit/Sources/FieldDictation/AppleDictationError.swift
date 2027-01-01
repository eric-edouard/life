import Foundation

/// Why on-device Apple Speech dictation could not produce words. Never falls back to Apple's network speech; with a
/// paired computer the recording goes to it once instead (`AppleThenHost`, the owner's ruling of 21 Dec 2026).
public enum AppleDictationError: Error, Equatable, Sendable {
    case modelUnavailable
    case transcriptionFailed
    case unsupportedDevice
    case unsupportedLanguage
}

/// One hearing that failed, with its own cause: an error's family and number ("speech:15"), "life:1" when Apple takes no
/// sound, "life:3" when the recording could not be given to it. Carried by the error, so no other dictation's is ever told.
internal struct AppleHearingFailure: Error, Equatable {
    internal let reason: AppleDictationError
    internal let code: String
}
