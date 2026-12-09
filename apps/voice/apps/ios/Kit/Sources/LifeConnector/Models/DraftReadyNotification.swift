import CryptoKit
import Foundation

/// A draft-ready notification (an agent's chat-draft card, or a quick suggestion): its words, and what it keeps.
/// iOS stores a notification's userInfo on disk until it goes, so it keeps the words shown and ids only (spec §8.1):
/// never the chat ref, the draft's `to`, `networkIdentity`, `recent` or `forMessage`. The tap and the answer read the
/// draft again from Life in memory, and go on only when its bubbles' digest is the kept one.
public enum DraftReadyNotification {
    /// Where the service extension keeps `Kept` (JSON) in the notification's `userInfo`, beside the pairing stamp
    /// (`DecisionNotification.lifeKey`, `pairingKey`).
    public static let keptKey = "draftReady"

    /// What a draft-ready notification keeps: the suggestion's id (none for a card: its push id names it) and the
    /// digest of the bubbles it shows.
    public struct Kept: Codable, Sendable, Equatable {
        public let suggestion: String?
        public let digest: String

        public init(suggestion: String? = nil, digest: String) {
            (self.suggestion, self.digest) = (suggestion, digest)
        }
    }

    /// SHA-256, lowercase hex, over the bubbles in order, each written `<its UTF-8 byte count>:<its text>` so no two
    /// lists of bubbles join to the same bytes.
    public static func digest(of bubbles: [String]) -> String {
        let joined = bubbles.map { "\($0.utf8.count):\($0)" }.joined()
        return SHA256.hash(data: Data(joined.utf8)).map { String(format: "%02x", $0) }.joined()
    }

    /// Whether the bubbles read again are the ones the notification showed.
    public static func isUnchanged(_ bubbles: [String], kept: Kept) -> Bool { digest(of: bubbles) == kept.digest }

    public static func title(to name: String) -> String { "Draft for \(name) is ready" }

    /// Every bubble whole, one per line, in order: what he sends is what he read, never clipped.
    public static func body(_ bubbles: [String]) -> String { bubbles.joined(separator: "\n") }

    /// The fixed words of a push the service couldn't read (gone, none, timed out, the Mac asleep): no Send.
    public static let fallback = "A draft is ready"
    /// The answer refused: the draft read again is not the one shown.
    public static let changed = "That draft changed. Open the chat"
    /// The tap found the draft gone: answered, withdrawn or replaced.
    public static let handled = "That draft was already handled"
}
