import Foundation
import PendantProtocol

public enum DisconnectReason: Sendable, Equatable, Hashable {
    case linkLost(String?)
    case connectFailed(String?)
    case cancelled
}
