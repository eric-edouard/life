import Foundation

/// Pure logic for context-biased global search across Life: section ordering by origin tab, case/diacritic-folded
/// substring matching, and snippet cleanup (`\u{0002}`/`\u{0003}` markers from `chat-search.sqlite`).
public enum GlobalSearch {
    public enum SectionKind: Hashable, Sendable {
        case people, chats, messages, matters, life, transcripts, settings
    }

    /// Context-biased section order: from Messaging, Chats & Messages come first (Settings omitted unless on Life);
    /// from Life, People + Chats + Messages + Matters + Life + Transcripts + Settings rank in order.
    public static func sectionOrder(for origin: AppTab) -> [SectionKind] {
        switch origin {
        case .messaging: [.chats, .messages, .people, .matters, .life, .transcripts]
        case .life: [.people, .chats, .messages, .matters, .life, .transcripts, .settings]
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

    /// Strips `chat-search.sqlite`'s `\u{0002}` / `\u{0003}` snippet highlight markers for plain display.
    public static func plainSnippet(_ raw: String) -> String {
        raw.replacingOccurrences(of: "\u{0002}", with: "").replacingOccurrences(of: "\u{0003}", with: "")
    }
}
