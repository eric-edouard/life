import Foundation
import Library
import Timeline

extension ServerClient {
    // MARK: Health

    /// Posts a report the `Health` outbox already encoded: `diagnostics` or `health/heartbeat`.
    public func postReport(_ path: String, json body: Data) async throws {
        var request = try request(path, method: "POST")
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        _ = try await send(request, body: body)
    }

    /// The app's push token (hex), for the server's silent pushes and alerts (a push names its kind and ids, never words).
    public func setNotificationPushToken(_ hex: String) async throws {
        struct Body: Encodable { var token: String }
        _ = try await send("notifications/push-token", method: "PUT", Body(token: hex))
    }
}
