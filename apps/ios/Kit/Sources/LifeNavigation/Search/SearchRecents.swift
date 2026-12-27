import Foundation

/// What he last opened from Search and last searched, on this phone alone. Only things with a name of their own are kept:
/// a mail's or a recording's words never are.
public struct SearchRecents: Codable, Equatable, Sendable {
    public struct Opened: Codable, Equatable, Identifiable, Sendable {
        public let kind: SearchKind
        public let title: String
        public let opens: SearchFind.Opens
        public var id: SearchFind.Opens { opens }
    }

    private static let openedKept = 5
    private static let searchedKept = 4

    public private(set) var opened: [Opened] = []
    public private(set) var searched: [String] = []

    public init() {}
    public var isEmpty: Bool { opened.isEmpty && searched.isEmpty }

    /// He opened `find`, found by `words`.
    public mutating func note(_ find: SearchFind, words: String) {
        switch find.opens {
        case .matter, .person, .project, .setting:
            opened.removeAll { $0.opens == find.opens }
            opened.insert(Opened(kind: find.kind, title: find.title, opens: find.opens), at: 0)
            opened = Array(opened.prefix(Self.openedKept))
        case .turn, .evidence: break
        }
        note(words: words)
    }

    /// Words he searched: longer ones take the place of what he had typed of them.
    public mutating func note(words raw: String) {
        let words = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !words.isEmpty else { return }
        searched.removeAll { words.lowercased().hasPrefix($0.lowercased()) }
        searched.insert(words, at: 0)
        searched = Array(searched.prefix(Self.searchedKept))
    }
}
