/// One line of a setup's steps: what happens, and how far it is.
public struct FinishLine: Hashable, Sendable {
    public enum Mark: Hashable, Sendable {
        case done, now, next
        /// It stopped here.
        case stopped
    }

    public let words: String
    public let mark: Mark
    public var note: String?

    public init(_ words: String, _ mark: Mark, note: String? = nil) {
        (self.words, self.mark, self.note) = (words, mark, note)
    }
}
