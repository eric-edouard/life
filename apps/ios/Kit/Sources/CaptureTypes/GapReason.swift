import Foundation
import PendantProtocol

/// Why a page could not be kept. A gap is recorded with its evidence before sync may move past it.
public enum GapReason: Sendable, Equatable, Codable {
    case deviceReadFailed
    case deviceCorrupt
    /// A page we couldn't decode, which the owner chose to let go from the Pendant (`HeldReason.undecodable`).
    case undecodable(detail: String)
    /// Encrypted audio the owner chose to let go from the Pendant. The encrypted bytes are the evidence.
    case encrypted

    /// Plain words for the incident that records it.
    public var detail: String {
        switch self {
        case .deviceReadFailed: "the Pendant couldn’t read it"
        case .deviceCorrupt: "the Pendant reported it corrupt"
        case .undecodable(let detail): "it arrived unreadable: \(detail)"
        case .encrypted: "encrypted"
        }
    }
}
