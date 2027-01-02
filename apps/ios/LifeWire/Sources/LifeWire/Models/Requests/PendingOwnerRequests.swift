import Foundation
import Wire

/// `read_pending_owner_requests`: every open request, with how many wait on him now.
public struct PendingOwnerRequests: Decodable, Sendable, Equatable {
    public let requestsForOwner: [RequestForOwner]
    public let counts: [String: Int]
    public let total: Int
    public let deadlinesToday: Int
    /// The badge: agents' questions and broken setup (`isWaitingOnOwner`), never his own steps.
    public let waiting: Int
    /// Every open card is in it, none cut off by the read's limit: only then does a card it lacks no longer wait.
    public var isWhole: Bool { requestsForOwner.count >= total }
    public let version: String?

    /// The badge a reply gives, for the reads that keep only one card of it: the service extension sets the app's badge
    /// from the same answer it writes a notification with. Nil when it does not decode.
    public static func badge(in reply: String) -> Int? {
        struct Waiting: Decodable { let waiting: Int }
        return (try? JSONDecoder.wire.decode(Waiting.self, from: Data(reply.utf8)))?.waiting
    }
}
