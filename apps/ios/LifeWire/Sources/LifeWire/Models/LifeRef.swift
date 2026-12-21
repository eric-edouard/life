/// A `life:` ref read by the server's one grammar (`parseRef`, `memory/refs.ts`): what it names, a subject read's part,
/// and whether it is a matter's thread. Held to the server by its fixture (`ref_kinds.json`, `RefKindsTests`). Lenient
/// where the server refuses: a malformed ref reads as its nearest kind, and `fetch` says what is wrong with it.
public struct LifeRef: Sendable, Equatable {
    public typealias Kind = RequestForOwner.LifeLink.Kind

    public let kind: Kind
    /// A person's, project's or area's read part (`now`, `latest`, `reach`…); nil for the whole record or another kind.
    public let part: String?
    /// A matter's thread: `<matter or step id>/thread[/before/<day>]`.
    public let isThread: Bool

    public init(_ ref: String) { (kind, part, isThread) = Self.parsed(ref) }

    internal static func isPersonRef(_ ref: String) -> Bool { ref.hasPrefix("person:") }

    /// The server's order: ask pages, subjects, messages and chats, threads, files, payments, slips, ids by their form,
    /// turns, and any other id a conversation's.
    private static func parsed(_ ref: String) -> (Kind, String?, Bool) {
        if ref.wholeMatch(of: /ask\/[a-z_]+/) != nil { return (.ask, nil, false) }
        if ["person:", "project:", "area:"].contains(where: { ref.hasPrefix($0) }) {
            let part = ref.split(separator: "/", omittingEmptySubsequences: false).dropFirst().first
            return (.person, part.flatMap { $0.isEmpty ? nil : String($0) }, false)
        }
        if ref.hasPrefix("msg:") { return (.message, nil, false) }
        if ref.hasPrefix("chat:") { return (.chat, nil, false) }
        if ref.wholeMatch(of: /[^\/]+\/thread(\/before\/[^\/]+)?/) != nil { return (.matter, nil, true) }
        if ref.hasPrefix("file:") { return (.file, nil, false) }
        if ref.hasPrefix("payments-days:") { return (.payments, nil, false) }
        if ref.hasPrefix("payment-slip:") { return (.slip, nil, false) }
        if ref.wholeMatch(of: /visual:[1-9]\d*(?::(?:0|[1-9]\d*))?/) != nil { return (.visual, nil, false) }
        // Ids told by their form: a prefix, then 12 lowercase hex. A to-do item's key opens the matter holding it.
        let forms: [(String, Kind)] = [
            ("apt_", .appointment), ("dec_", .requestForOwner), ("ep_", .episode), ("matter_", .matter),
            ("entry_", .matter), ("obs_", .observation), ("unit_", .unit),
        ]
        if let form = forms.first(where: { ref.hasPrefix($0.0) && isHex12(ref.dropFirst($0.0.count)) }) {
            return (form.1, nil, false)
        }
        if ref.wholeMatch(of: /[^:\s]+:\d+@\S+/) != nil { return (.turn, nil, false) }
        return (.conversation, nil, false)
    }

    private static func isHex12(_ id: Substring) -> Bool {
        id.count == 12 && id.allSatisfy { "0123456789abcdef".contains($0) }
    }
}
