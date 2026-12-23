/// What one reply confirmed, a row per change, in write order. Durable on Life's side (`receiptOf`,
/// `wire/main-session-wire.ts`); none when the reply confirmed nothing.
public struct MemoryReceipt: Codable, Equatable, Sendable {
    /// One confirmed change.
    public struct Row: Codable, Equatable, Sendable {
        /// What a tap on it opens.
        public enum Destination: Equatable, Sendable {
            /// The instruction it wrote, or what stands in its place now.
            case instruction(String)
            /// Words kept to memory, and the line they are (`msg:told-life|…`), which Remove takes; nil on an older reply.
            case savedWords(String, ref: String?)
            /// A record with a page of its own (a matter, a person, a project).
            case record(String)
        }

        /// The change as its writer said it (`Added project "…"`, `New instruction`, `Saved to memory`).
        public let what: String
        /// His words it kept, to memory or as an instruction.
        public let savedWords: String?
        /// What it changed, when one opens.
        public let ref: String?

        public init(what: String, savedWords: String? = nil, ref: String? = nil) {
            (self.what, self.savedWords, self.ref) = (what, savedWords, ref)
        }

        public var title: String { savedWords ?? what }
        /// Under the title, when that is his words: what became of them.
        public var detail: String? { savedWords == nil ? nil : what }
        /// Nil: nothing opens, so the row is plain words.
        public var destination: Destination? {
            if let ref, ref.hasPrefix("ins_") { return .instruction(ref) }
            if let savedWords {
                return .savedWords(savedWords, ref: ref.flatMap { $0.hasPrefix("msg:told-life|") ? $0 : nil })
            }
            return ref.map(Destination.record)
        }
    }

    public let rows: [Row]
    public var isEmpty: Bool { rows.isEmpty }

    public init(rows: [Row]) { self.rows = rows }

    /// Unrelated acts and empty replies produce no receipt.
    public init?(acts: [MainSessionAct]) {
        let rows = acts.compactMap { act -> Row? in
            guard case .done(_, let saved, let what, let ref) = act else { return nil }
            let words = saved.flatMap { $0.isEmpty ? nil : $0 }
            let said = what.flatMap { $0.isEmpty ? nil : $0 } ?? words.map { _ in Self.savedToMemory }
            return said.map { Row(what: $0, savedWords: words, ref: ref) }
        }
        if rows.isEmpty { return nil }
        self.rows = rows
    }

    private static let savedToMemory = "Saved to memory"

    private enum CodingKeys: String, CodingKey { case rows, words, changes }

    /// A receipt this phone cached before `rows` keeps its lines, then the words it saved.
    public init(from decoder: any Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let rows = try c.decodeIfPresent([Row].self, forKey: .rows) {
            self.rows = rows
            return
        }
        let changes = try c.decodeIfPresent([String].self, forKey: .changes) ?? []
        let words = try c.decodeIfPresent([String].self, forKey: .words) ?? []
        rows = changes.map { Row(what: $0) } + words.map { Row(what: Self.savedToMemory, savedWords: $0) }
    }

    public func encode(to encoder: any Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(rows, forKey: .rows)
    }
}
