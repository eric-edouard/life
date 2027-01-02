import Foundation
import LifeWire

/// Fetching custom notification sound audio files from the paired computer.
public protocol NotificationSoundsLifeAPI: Sendable {
    /// A notification sound's audio (`GET /notification-sounds/<id>`), bound to `target`: its caller's, to move or delete.
    func readNotificationSound(_ id: String, for target: PairingTarget) async throws -> URL
}
