import Foundation
import Incidents

/// knownAt dates the heartbeat. recordingKnownAt dates the observation, never a recording start.
public struct ReportedPendant: Decodable, Equatable, Sendable {
    let batteryPercent: Int?
    let charging: String?
    let connection: String
    let knownAt: Date
    let recording: String
    let recordingKnownAt: Date

    public struct Facts: Equatable, Sendable {
        public let isRecording: Bool?
        public let lastRecording: Bool?
        public let at: Date
        public let battery: Int?
        public let batteryAt: Date
        public let isBatteryCurrent: Bool
        public let charge: ChargeReading
        public var since: Date? { nil }
        public var isLow: Bool { charge.isLow(percent: battery, isCurrent: isBatteryCurrent) }
    }

    /// Allow five minutes for a scheduled heartbeat to reach the host.
    public static let overdueAfter = EvidenceFreshness.heartbeatPeriod + 5 * 60

    public func facts(at now: Date, isHostAway: Bool = false) -> Facts {
        let connected = connection == "ready"
        let current = EvidenceFreshness.isCurrent(knownAt, connected: connected, now: now)
        let last: Bool? =
            switch recording {
            case "recording": true
            case "not_recording", "paused": false
            default: nil
            }
        let live = connected && !isHostAway && now.timeIntervalSince(knownAt) <= Self.overdueAfter
        return Facts(
            isRecording: live ? last : nil, lastRecording: last, at: recordingKnownAt,
            battery: connected ? batteryPercent : nil, batteryAt: knownAt, isBatteryCurrent: current,
            charge: current && charging == "charging" ? .charging : .unknown)
    }
}

/// A successful null clears the observation. Failed reads keep it, but stop claiming live status after a retry.
public struct PendantReports: Sendable {
    private var report: ReportedPendant?
    private var health = PullHealth()
    public var isHostAway: Bool { health.isEstablished }

    public init() {}

    public func facts(at now: Date) -> ReportedPendant.Facts? {
        report?.facts(at: now, isHostAway: isHostAway)
    }

    public func refreshed(from client: ServerClient) async -> Self {
        var next = self
        do {
            next.report = try await client.reportedPendant()
            next.health.succeeded()
        } catch {
            next.health.failed(error)
        }
        return next
    }
}

extension ServerClient {
    public func reportedPendant() async throws -> ReportedPendant? {
        struct Live: Decodable {
            enum Key: CodingKey { case pendant }
            let pendant: ReportedPendant?

            init(from decoder: any Decoder) throws {
                pendant = try decoder.container(keyedBy: Key.self).decode(ReportedPendant?.self, forKey: .pendant)
            }
        }
        var request = try request("status/live")
        request.timeoutInterval = 8
        return try decode(Live.self, try await send(request)).pendant
    }
}

extension LatestTurns {
    /// Completed words remain useful offline. Pending work may already have finished.
    public var withoutProgress: Self? {
        guard passages.contains(where: { !$0.lines.isEmpty }) else { return nil }
        var copy = self
        copy.wordless = .init()
        for index in copy.passages.indices where [.waiting, .identifying].contains(copy.passages[index].voices) {
            copy.passages[index].voices = .unknown
        }
        return copy
    }
}
