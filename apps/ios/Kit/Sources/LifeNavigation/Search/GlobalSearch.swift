import Foundation
import LifeWire

/// How his words are matched on the phone, as the server's `startsWords` does: from a word's beginning, case and accents
/// aside; and snippet cleanup (`\u{0002}`/`\u{0003}` markers from `chat-search.sqlite`).
public enum GlobalSearch {
    /// Lowercased, diacritic-folded query tokens. Empty when the query has no searchable words.
    public static func tokens(of query: String) -> [String] {
        query
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map(String.init)
            .filter { !$0.isEmpty }
    }

    /// Whether `token` is of a script written without spaces (Thai, Chinese, Japanese, Korean): it starts anywhere.
    private static func isUnspaced(_ token: String) -> Bool {
        token.unicodeScalars.contains {
            switch $0.value {
            case 0x0E00...0x0E7F, 0x3040...0x30FF, 0x3400...0x9FFF, 0xAC00...0xD7AF: true
            default: false
            }
        }
    }

    /// Whether every token starts a word of `haystack`: "lea" finds "lease", "lease" never finds "please".
    public static func matches(_ haystack: String, tokens queryTokens: [String]) -> Bool {
        matches(folded: folded(haystack), tokens: queryTokens)
    }

    /// A text as `matches(folded:)` compares it: folded once, looked through for every letter he types.
    public static func folded(_ haystack: String) -> String { " " + tokens(of: haystack).joined(separator: " ") }

    public static func matches(folded: String, tokens queryTokens: [String]) -> Bool {
        !queryTokens.isEmpty && queryTokens.allSatisfy { folded.contains(isUnspaced($0) ? $0 : " \($0)") }
    }

    /// Where the tokens stand in `text`, in order and never overlapping: what a result draws in full ink.
    public static func matchRanges(in text: String, tokens queryTokens: [String]) -> [Range<String.Index>] {
        var found: [Range<String.Index>] = []
        for token in queryTokens {
            var from = text.startIndex
            while let range = firstRange(of: token, in: text, from: from) {
                found.append(range)
                from = range.upperBound
            }
        }
        found.sort { $0.lowerBound < $1.lowerBound }
        return found.reduce(into: []) { kept, range in
            guard let last = kept.last, range.lowerBound < last.upperBound else { return kept.append(range) }
            kept[kept.count - 1] = last.lowerBound..<max(last.upperBound, range.upperBound)
        }
    }

    private static func firstRange(of token: String, in text: String, from start: String.Index) -> Range<String.Index>?
    {
        let isAnywhere = isUnspaced(token)
        var from = start
        while let range = text.range(
            of: token, options: [.caseInsensitive, .diacriticInsensitive], range: from..<text.endIndex)
        {
            let before = range.lowerBound > text.startIndex ? text[text.index(before: range.lowerBound)] : " "
            if isAnywhere || !(before.isLetter || before.isNumber) { return range }
            from = range.upperBound
        }
        return nil
    }

    /// `text` on one line.
    public static func flat(_ text: String) -> String {
        text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
    }

    /// More than a row's two lines ever show: a whole answer laid out for them costs a frame.
    private static let excerptLength = 240

    /// `text` on one line, from a few words before its first match when that match stands too deep for a row to show.
    public static func excerpt(of text: String, tokens queryTokens: [String], lead: Int = 24) -> String {
        let flat = flat(text)
        let clip = { (part: Substring) in String(part.prefix(excerptLength)) }
        let firsts = queryTokens.compactMap { firstRange(of: $0, in: flat, from: flat.startIndex) }
        guard let first = firsts.min(by: { $0.lowerBound < $1.lowerBound }),
            flat.distance(from: flat.startIndex, to: first.lowerBound) > lead * 2
        else { return clip(flat[...]) }
        let start = flat.index(first.lowerBound, offsetBy: -lead)
        guard let space = flat[start..<first.lowerBound].firstIndex(of: " ") else {
            return "…" + clip(flat[first.lowerBound...])
        }
        return "…" + clip(flat[flat.index(after: space)...])
    }

    /// Strips `chat-search.sqlite`'s `\u{0002}` / `\u{0003}` snippet highlight markers for plain display.
    public static func plainSnippet(_ raw: String) -> String {
        raw.replacingOccurrences(of: "\u{0002}", with: "").replacingOccurrences(of: "\u{0003}", with: "")
    }
}
