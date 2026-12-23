import Foundation
import LifeAppWire
import LifeWire

extension Setup {
    public var messagingAnswer: String { hasEnabledMessaging ? "Continue" : "Skip for now" }

    /// Restarts Life's local messaging bridges job without disturbing archive or agent services.
    public func restartBridge(_ integration: Integration) async {
        guard restartingBridge == nil else { return }
        restartingBridge = integration.id
        saveWhy = nil
        defer { restartingBridge = nil }
        let ran = await host.run(["bridge", "restart"])
        if ran.code != 0 {
            let err = ran.err.trimmed
            saveWhy =
                err.isEmpty
                ? catalog?.messaging.map { MessagingWords.on($0.restartFailed, app: integration.name) } : err
        }
        await refresh()
    }
}
