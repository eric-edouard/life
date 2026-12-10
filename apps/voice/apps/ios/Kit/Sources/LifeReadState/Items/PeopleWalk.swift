/// Going through guessed people one card after the other ("Confirm N people"): where he is, by its place in the list
/// he opened. The card shown may be a newer one that replaced it, so the place is never looked up from the card shown.
public struct PeopleWalk: Equatable, Sendable {
    public let refs: [String]
    public private(set) var at: Int

    /// The first still open; nil when none is.
    public init?(_ refs: [String], isOpen: (String) -> Bool) {
        guard let at = refs.firstIndex(where: isOpen) else { return nil }
        (self.refs, self.at) = (refs, at)
    }

    public var ref: String { refs[at] }

    /// "2 of 12".
    public var counter: String { "\(at + 1) of \(refs.count)" }

    /// The next one after this one still open; nil at the end.
    public func next(isOpen: (String) -> Bool) -> PeopleWalk? {
        guard let at = refs[(at + 1)...].firstIndex(where: isOpen) else { return nil }
        var next = self
        next.at = at
        return next
    }
}
