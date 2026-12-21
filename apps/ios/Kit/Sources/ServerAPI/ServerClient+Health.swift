import Dispatch
import Foundation

extension ServerClient {
    // MARK: Health

    /// Looks up a client pinned to the current pairing, or nil while unpaired.
    public typealias ReportClientProvider = @Sendable () -> ServerClient?

    /// Resolve the current pairing on a fresh dispatch stack. Both Keychain and Mac link parsing have
    /// faulted on the reporting task's stack. Never reuse a client across deliveries.
    public static func forReportDelivery(_ makeClient: @escaping ReportClientProvider) async -> ServerClient {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                continuation.resume(returning: makeClient() ?? .unpaired)
            }
        }
    }

    /// Posts a report the `Health` outbox already encoded: `diagnostics` or `health/heartbeat`.
    public func postReport(_ path: String, json body: Data) async throws {
        var request = try request(path, method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        _ = try await send(request, body: body)
    }

    /// A Live Activity push token (hex): with no `askId`, the app's push-to-start one; with one, the token of the
    /// activity showing that ask (`HeyLifeState.id`), which the Mac pushes the ask's states to.
    public func setLiveActivityToken(_ hex: String, askId: UUID?) async throws {
        struct Body: Encodable {
            var askId: UUID?
            var token: String
        }
        _ = try await send("notifications/live-activity-token", method: "PUT", Body(askId: askId, token: hex))
    }

    /// The app's push token (hex), for the server's silent pushes and alerts (a push names its kind and ids, never words).
    public func setNotificationPushToken(_ hex: String) async throws {
        struct Body: Encodable { var token: String }
        _ = try await send("notifications/push-token", method: "PUT", Body(token: hex))
    }
}
