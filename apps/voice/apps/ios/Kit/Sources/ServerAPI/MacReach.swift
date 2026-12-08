import Foundation

/// Whether the owner's Mac answers the phone's syncs, told to him once each way: down when it stayed silent for
/// `downAfter` (a failure, then another at least that long after, with no answer between), back at its next answer.
/// The phone is the watcher because a Mac that is down can't say so; it judges only when it runs (in front, or woken
/// by the Pendant's Bluetooth or a background task).
public struct MacReach: Codable, Equatable, Sendable {
    public static let downAfter: TimeInterval = 120

    public enum Change: Equatable, Sendable { case down, back }

    private var silentSince: Date?
    private var isToldDown = false

    public init() {}

    /// A sync ended in `error` at `now`; `hasPath`: the phone had a network. Only the Mac's silence counts: no
    /// network on the phone, a refusal or a server error say nothing about whether it is up.
    public mutating func failed(_ error: any Error, hasPath: Bool, at now: Date) -> Change? {
        guard hasPath, Self.isSilence(error) else { return nil }
        guard let since = silentSince else {
            silentSince = now
            return nil
        }
        guard !isToldDown, !(now.timeIntervalSince(since) < Self.downAfter) else { return nil }
        isToldDown = true
        return .down
    }

    /// A sync reached the Mac.
    public mutating func answered() -> Change? {
        defer { self = MacReach() }
        return isToldDown ? .back : nil
    }

    /// No answer from the Mac: nothing came back, or the tunnel in front of it said it is gone.
    static func isSilence(_ error: any Error) -> Bool {
        if case ServerClient.ClientError.server(let status, _, _) = error { return [502, 503, 504].contains(status) }
        guard let code = (error as? URLError)?.code else { return false }
        return [.timedOut, .cannotConnectToHost, .cannotFindHost, .networkConnectionLost, .dnsLookupFailed].contains(
            code)
    }
}
