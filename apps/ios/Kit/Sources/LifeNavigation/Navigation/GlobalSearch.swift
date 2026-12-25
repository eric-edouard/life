import Foundation
import LifeWire

/// Pure logic for context-biased global search across Life: section ordering by origin tab, case/diacritic-folded
/// substring matching, and snippet cleanup (`\u{0002}`/`\u{0003}` markers from `chat-search.sqlite`).
public enum GlobalSearch {
    public enum SectionKind: Hashable, Sendable {
        case people, chats, messages, life, screen, transcripts, settings
    }

    /// Context-biased section order: from Messaging, Chats & Messages come first (Settings omitted unless on Life);
    /// from Life, People + Chats + Messages + Life + On your screen + Transcripts + Settings rank in order.
    public static func sectionOrder(for origin: AppTab) -> [SectionKind] {
        switch origin {
        case .messaging: [.chats, .messages, .people, .life, .screen, .transcripts]
        case .life: [.people, .chats, .messages, .life, .screen, .transcripts, .settings]
        }
    }

    /// Lowercased, diacritic-folded query tokens. Empty when the query has no searchable words.
    public static func tokens(of query: String) -> [String] {
        query
            .folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
            .split(whereSeparator: { !$0.isLetter && !$0.isNumber })
            .map(String.init)
            .filter { !$0.isEmpty }
    }

    /// True when every token in `queryTokens` appears in `haystack` (case + diacritic insensitive).
    public static func matches(_ haystack: String, tokens queryTokens: [String]) -> Bool {
        guard !queryTokens.isEmpty else { return false }
        let folded = haystack.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: .current)
        return queryTokens.allSatisfy { folded.contains($0) }
    }

    /// Where the tokens stand in `text`, in order and never overlapping: what a result draws in full ink.
    public static func matchRanges(in text: String, tokens queryTokens: [String]) -> [Range<String.Index>] {
        var found: [Range<String.Index>] = []
        for token in queryTokens {
            var from = text.startIndex
            while let range = text.range(
                of: token, options: [.caseInsensitive, .diacriticInsensitive], range: from..<text.endIndex)
            {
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

    /// `text` on one line, from a few words before its first match when that match stands too deep for a row to show.
    public static func excerpt(of text: String, tokens queryTokens: [String], lead: Int = 24) -> String {
        let flat = text.split(whereSeparator: \.isWhitespace).joined(separator: " ")
        guard let first = matchRanges(in: flat, tokens: queryTokens).first,
            flat.distance(from: flat.startIndex, to: first.lowerBound) > lead * 2
        else { return flat }
        let start = flat.index(first.lowerBound, offsetBy: -lead)
        guard let space = flat[start..<first.lowerBound].firstIndex(of: " ") else {
            return "…" + flat[first.lowerBound...]
        }
        return "…" + flat[flat.index(after: space)...]
    }

    /// Strips `chat-search.sqlite`'s `\u{0002}` / `\u{0003}` snippet highlight markers for plain display.
    public static func plainSnippet(_ raw: String) -> String {
        raw.replacingOccurrences(of: "\u{0002}", with: "").replacingOccurrences(of: "\u{0003}", with: "")
    }

    /// Merges deep semantic screen hits into fast lexical hits, skipping duplicates by id, ref, or same
    /// `(appName, title)` within a 10-minute stint window.
    public static func mergeScreenHits(fast: [PhoneSearchHit], deep: [PhoneSearchHit]) -> [PhoneSearchHit] {
        var merged = fast
        for hit in deep where !merged.contains(where: { isSameScreenStint($0, hit) }) {
            merged.append(hit)
        }
        return merged
    }

    private static let screenStintWindowSeconds: TimeInterval = 10 * 60

    private static func isSameScreenStint(_ a: PhoneSearchHit, _ b: PhoneSearchHit) -> Bool {
        if a.id == b.id { return true }
        if let refA = a.screenRef, let refB = b.screenRef, refA == refB { return true }
        let titleA = a.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let titleB = b.title.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !titleA.isEmpty, titleA == titleB else { return false }
        let appA = (a.appName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let appB = (b.appName ?? "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard appA == appB else { return false }
        guard let dateA = parseWireInstant(a.at), let dateB = parseWireInstant(b.at) else {
            return !a.at.isEmpty && a.at == b.at
        }
        return abs(dateA.timeIntervalSince(dateB)) <= screenStintWindowSeconds
    }

    private static func parseWireInstant(_ text: String) -> Date? {
        do {
            return try Date.ISO8601FormatStyle(includingFractionalSeconds: true).parse(text)
        } catch {
            do {
                return try Date.ISO8601FormatStyle().parse(text)
            } catch {
                return nil
            }
        }
    }
}
