import Foundation
import Wire

/// `read_pending_owner_requests`: every open ask, what blocks first then most urgent, with the counts the badge and the tabs show.
public struct Inbox: Decodable, Sendable, Equatable {
    public let decisions: [RequestForOwner]
    public let counts: [String: Int]
    public let total: Int
    public let deadlinesToday: Int
    /// How many cards are `now` (`openingPart`): the badge; absent in a read kept before Life sent it.
    public let now: Int?
    /// The badge: the `now` cards (every card in a read kept before Life sent `now`).
    public var badge: Int { now ?? total }
    /// Every open card is in it, none cut off by the read's limit: only then does a card it lacks no longer wait.
    public var isWhole: Bool { decisions.count >= total }
    public let version: String?

    /// The badge a `read_pending_owner_requests` reply gives (`badge`), for the reads that keep only one card of it: the service
    /// extension sets the app's badge from the same answer it writes a notification with. Nil when it does not decode.
    public static func badge(in inbox: String) -> Int? {
        (try? JSONDecoder.wire.decode(Self.self, from: Data(inbox.utf8)))?.badge
    }
}
