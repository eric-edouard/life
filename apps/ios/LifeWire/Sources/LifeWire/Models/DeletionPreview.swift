/// What `delete_from_memory` would take, read before anything goes: repeated with its `confirm`, that exact set does.
public struct DeletionPreview: Decodable, Equatable, Sendable {
    public struct Copy: Decodable, Equatable, Sendable {
        /// `instruction`, `quiet line`, `reminder` or `thread entry`.
        public let kind: String
    }

    public let confirm: String
    /// What else holds the same words, and goes with them.
    public let copies: [Copy]

    /// What goes besides the saved words, said before he confirms.
    public var warning: String {
        let kinds = Set(copies.map(\.kind))
        let also = [
            ("thread entry", "the messages in this chat that say it"),
            ("instruction", "instructions with the same words"),
            ("reminder", "reminders with the same words"),
        ].filter { kinds.contains($0.0) }.map(\.1)
        return also.isEmpty ? "Life forgets this." : "Life forgets this. Also removed: \(also.joined(separator: ", "))."
    }
}
