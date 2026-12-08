import Foundation

/// Whether the owner's Mac answers the phone's requests, told to him once each way: down when it stayed silent for
/// `downAfter` with the phone online all along, back at its next answer. The phone is the watcher because a Mac that
/// is down can't say so; it judges only when it runs (in front, or woken by the Pendant's Bluetooth or a background
/// task). A change counts as told only once its notification was posted (`told`).
public struct MacReach: Codable, Equatable, Sendable {
    public static let downAfter: TimeInterval = 120

    public enum Change: Equatable, Sendable { case down, back }

    /// What one request's outcome says about the Mac.
    enum Evidence: Equatable { case answered, silent, phoneOffline, unknown }

    private var silentSince: Date?
    private var isToldDown = false
    /// The newest outcome taken: one landing late, out of order, changes nothing.
    private var lastHeard = Date.distantPast

    public init() {}

    /// A request to the paired Mac ended at `at`, with `error` or not; `hasPath`: the phone had a network. Returns the
    /// change to tell him, if any.
    public mutating func heard(_ error: (any Error)?, hasPath: Bool, at: Date) -> Change? {
        guard !(at < lastHeard) else { return nil }
        lastHeard = at
        switch Self.evidence(error, hasPath: hasPath) {
        case .unknown: return nil
        case .phoneOffline:
            silentSince = nil
            return nil
        case .answered:
            silentSince = nil
            return isToldDown ? .back : nil
        case .silent:
            guard let since = silentSince else {
                silentSince = at
                return nil
            }
            return !isToldDown && !(at.timeIntervalSince(since) < Self.downAfter) ? .down : nil
        }
    }

    /// His notification of `change` was posted.
    public mutating func told(_ change: Change) { isToldDown = change == .down }

    static func evidence(_ error: (any Error)?, hasPath: Bool) -> Evidence {
        guard let error else { return .answered }
        if case ServerClient.ClientError.server(let status, let code, _) = error {
            // The Mac's own replies carry its error code; a tunnel's page in front of a gone Mac does not.
            if code != nil { return .answered }
            return [502, 503, 504, 530].contains(status) ? .silent : .unknown
        }
        guard let code = (error as? URLError)?.code else { return .unknown }
        if !hasPath
            || [.notConnectedToInternet, .dataNotAllowed, .internationalRoamingOff, .callIsActive].contains(code)
        {
            return .phoneOffline
        }
        let silence: [URLError.Code] = [
            .timedOut, .cannotConnectToHost, .cannotFindHost, .networkConnectionLost, .dnsLookupFailed,
        ]
        return silence.contains(code) ? .silent : .unknown
    }
}
