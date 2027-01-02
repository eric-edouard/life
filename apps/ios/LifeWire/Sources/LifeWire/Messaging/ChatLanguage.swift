import NaturalLanguage
import os

/// The chat's language and whether it is translated for him (§6.3), worked out on the phone, never stored: the
/// server sends data (`chat.languages`, his languages), never a guess.
public enum ChatLanguage {
    /// What `detect` already answered, by text (nil: it could not say): views ask per message on every draw, and
    /// each detection runs a language model. Emptied whole at `answeredMax` texts.
    private static let answered: OSAllocatedUnfairLock<[String: String?]> = .init(initialState: [:])
    private static let answeredMax: Int = 4096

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

    /// One language detection for all Messaging reads and composers, run once per text (`answered`); uncertain text
    /// stays untranslated.
    public static func detect(_ text: String) -> String? {
        if let known = answered.withLock({ $0[text] }) { return known }
        let recognizer = NLLanguageRecognizer()
        recognizer.processString(withoutLinks(text))
        let top: (key: NLLanguage, value: Double)? = recognizer.languageHypotheses(withMaximum: 1).first
        let language: String? = top.flatMap { $0.value >= 0.8 ? $0.key.rawValue : nil }
        answered.withLock { memo in
            if memo.count >= answeredMax { memo.removeAll(keepingCapacity: true) }
            memo.updateValue(language, forKey: text)
        }
        return language
    }

    private static func indexOf(_ language: String, _ list: [String]) -> Int { list.firstIndex(of: language) ?? 0 }

    /// Whether `language` is translated for him: his languages are known and its base is none of theirs
    /// (`language-rule.json`, the server's table).
    public static func isTranslated(_ language: String?, owner: [String]?) -> Bool {
        guard let language, let owner else { return false }
        return !owner.map(base).contains(base(language))
    }

    /// A link is in no language, as on his computer (`message-readability.ts`): read as words, its letters pass for one.
    private static func withoutLinks(_ text: String) -> String {
        text.replacing(#/https?://\S+/#.ignoresCase(), with: " ")
    }

    /// Whether `words` go as typed in a chat in `language`: already in it, or nothing to translate ("👍", "555", a link).
    public static func isWritten(_ words: String, in language: String) -> Bool {
        !withoutLinks(words).contains(where: \.isLetter) || detect(words).map { isSame($0, language) } == true
    }

    /// Whether two codes name the same language ("fr-FR" and "fr").
    public static func isSame(_ one: String, _ other: String) -> Bool { base(one) == base(other) }

    private static func base(_ code: String) -> String { String(code.lowercased().split(separator: "-").first ?? "") }
}
