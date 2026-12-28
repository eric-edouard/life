import Foundation
import Incidents

/// The two observations can age independently. Neither timestamp is a recording start.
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

    public func facts(at now: Date) -> Facts {
        let connected = connection == "ready"
        let current = EvidenceFreshness.isCurrent(knownAt, connected: connected, now: now)
        let last: Bool? =
            switch recording {
            case "recording": true
            case "not_recording", "paused": false
            default: nil
            }
        let live = EvidenceFreshness.isCurrent(recordingKnownAt, connected: connected, now: now)
        return Facts(
            isRecording: live ? last : nil, lastRecording: last, at: recordingKnownAt,
            battery: batteryPercent, batteryAt: knownAt, isBatteryCurrent: current,
            charge: current && charging == "charging" ? .charging : .unknown)
    }
}

extension ServerClient {
    /// A successful null clears the observation. A failed read cannot supersede it.
    public func reportedPendant(keeping previous: ReportedPendant?) async -> ReportedPendant? {
        do { return try await reportedPendant() } catch { return previous }
    }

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
