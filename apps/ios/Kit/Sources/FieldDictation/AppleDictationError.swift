import Foundation

/// Why on-device Apple Speech dictation could not produce words. Never falls back to Apple's network speech; with a
/// paired computer the recording goes to it once instead (`AppleThenHost`, the owner's ruling of 21 Dec 2026).
public enum AppleDictationError: Error, Equatable, Sendable {
    case modelUnavailable
    case transcriptionFailed
    case unsupportedDevice
    case unsupportedLanguage
}
