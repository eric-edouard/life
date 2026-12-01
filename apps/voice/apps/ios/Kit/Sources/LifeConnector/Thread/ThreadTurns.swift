import Foundation

/// The words the phone answers itself.
public enum ThreadTurns {
    /// A phone turn's answer (docs/glossary.md): a headline, then the phone's live settings block with the keys it shows;
    /// `opened`, the screen it stands for, noted for his next words.
    public struct PhoneAnswer: Equatable, Sendable {
        public let answer: String
        public let opened: PhoneChange.Value?
    }

    /// The few words the app answers itself, at once and offline, never sent to Life (the design's "app-made turns"):
    /// each the phone's own block. Any other words go to Life.
    public static func phoneAnswer(to words: String) -> PhoneAnswer? {
        let block = { (keys: String) in "```life:settings\n{\"keys\":[\(keys)]}\n```" }
        return switch words.trimmingCharacters(in: .whitespacesAndNewlines.union(.punctuationCharacters)).lowercased() {
        case "settings": PhoneAnswer(answer: "Your settings.\n\n```life:settings\n{}\n```", opened: .settings)
        case "connection": PhoneAnswer(answer: "Your connection.\n\n" + block(#""connection""#), opened: .connection)
        case "diagnostics": PhoneAnswer(answer: "Diagnostics.\n\n" + block(#""diagnostics""#), opened: .diagnostics)
        case "backup": PhoneAnswer(answer: "Back up this phone.\n\n" + block(#""backup""#), opened: nil)
        case "pair": PhoneAnswer(answer: "Pair with your computer.\n\n" + block(#""pair""#), opened: nil)
        default: nil
        }
    }
}
