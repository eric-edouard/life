import Foundation

/// Which of a live transcript's words are newly heard, so only those fade in (the composer's dictation preview, a
/// "Hey Life" bubble). A recognizer can change punctuation or retract a few words and restore them on the next
/// update: those positions are corrected in place. Only words beyond the furthest read position are new.
public struct WordReveal: Equatable, Sendable {
    /// The words already shown, drawn as they are.
    public let steady: String
    /// The newly heard words, from the first new word to the end (with the whitespace before them in `steady`).
    public let fresh: String
    let shownCount: Int
    let lastWord: String?

    public var hasNewWords: Bool { !fresh.isEmpty }

    public init(previous: Self?, current: String) {
        let tokens: [Substring] = current.split(whereSeparator: \.isWhitespace)
        let shown: Int = previous?.shownCount ?? 0
        shownCount = max(shown, tokens.count)
        lastWord = tokens.last.map(Self.spelling)

        // An insertion before the previous last word can move it to the right. Leave it lit too.
        var firstNew: Int = shown
        if let prior = previous?.lastWord, tokens.count > shown,
            let match = tokens.dropFirst(max(0, shown - 1)).firstIndex(where: { Self.spelling($0) == prior })
        {
            firstNew = match + 1
        }
        let split: String.Index = tokens.count > firstNew ? tokens[firstNew].startIndex : current.endIndex
        steady = String(current[..<split])
        fresh = String(current[split...])
    }

    private static func spelling(_ word: Substring) -> String {
        word.trimmingCharacters(in: .punctuationCharacters).lowercased()
    }
}
