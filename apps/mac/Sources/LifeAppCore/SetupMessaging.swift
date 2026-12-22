import Foundation
import LifeWire

extension Setup {
    public var messagingAnswer: String { hasEnabledMessaging ? "Continue" : "Skip for now" }

    /// Restarts Life's local bridge supervisor when a messaging bridge fails without requiring re-sign-in.
    public func restartBridge(_ integration: Integration) async {
        guard restartingBridge == nil else { return }
        restartingBridge = integration.id
        defer { restartingBridge = nil }
        await supervisor.restart()
        await refresh()
    }
}
