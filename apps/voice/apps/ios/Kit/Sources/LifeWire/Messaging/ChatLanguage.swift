import Foundation
import NaturalLanguage

/// The chat's language and whether it is translated for him (§6.3), worked out on the phone, never stored: the
/// server sends data (`chat.languages`, his languages), never a guess.
public enum ChatLanguage {
    /// How many of their newest messages the language is read from.
    static let theirs = 30

    /// The most common language detected in `texts` (theirs, newest first; only the first 30 read), else
    /// `languages[0]`; nil when neither says.
    public static func of(theirs texts: [String], languages: [String]?) -> String? {
        let detected = texts.prefix(theirs).compactMap { text -> String? in
            guard text.count >= 4 else { return nil }  // "ok", "👍": too short to say
            return detect(text)
        }
        let counts = Dictionary(grouping: detected, by: { $0 }).mapValues(\.count)
        // Most common; a tie goes to the newest.
        let most = detected.max {
            (counts[$0] ?? 0, -indexOf($0, detected)) < (counts[$1] ?? 0, -indexOf($1, detected))
        }
        return most ?? languages?.first
    }

    /// One language detection for all Messaging reads and composers; uncertain text stays untranslated.
    public static func detect(_ text: String) -> String? {
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(text)
        guard let (language, confidence) = recognizer.languageHypotheses(withMaximum: 1).first, confidence >= 0.8
        else { return nil }
        return language.rawValue
    }

    private static func indexOf(_ language: String, _ list: [String]) -> Int { list.firstIndex(of: language) ?? 0 }

    /// Whether `language` is translated for him: his languages are known and its base is none of theirs
    /// (`language-rule.json`, the server's table).
    public static func isTranslated(_ language: String?, owner: [String]?) -> Bool {
        guard let language, let owner else { return false }
        return !owner.map(base).contains(base(language))
    }

    /// Whether two codes name the same language ("fr-FR" and "fr").
    public static func isSame(_ one: String, _ other: String) -> Bool { base(one) == base(other) }

    private static func base(_ code: String) -> String {
        String(code.lowercased().split(separator: "-").first ?? "")
    }
}
