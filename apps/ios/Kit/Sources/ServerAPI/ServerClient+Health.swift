import Dispatch
import Foundation

extension ServerClient {
    // MARK: Health

    /// Looks up a client pinned to the current pairing, or nil while unpaired. A struct, never a bare closure: a
    /// closure read out of a `Mutex` comes back wrapped once more on each read, until calling it overflows the stack.
    public struct ReportClientProvider: Sendable {
        public let client: @Sendable () -> ServerClient?
        @preconcurrency public init(client: @escaping @Sendable () -> ServerClient?) { self.client = client }
    }

    /// Resolve the current pairing off the reporting task: the Keychain read blocks. Never reuse a client across
    /// deliveries.
    public static func forReportDelivery(_ provider: ReportClientProvider) async -> ServerClient {
        await withCheckedContinuation { continuation in
            DispatchQueue.global(qos: .utility).async {
                continuation.resume(returning: provider.client() ?? .unpaired)
            }
        }
    }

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
