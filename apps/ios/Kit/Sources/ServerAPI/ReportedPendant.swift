import Foundation
import Incidents
import LifeWire
import Observation

/// knownAt dates the heartbeat. recordingKnownAt dates the observation, never a recording start.
public struct ReportedPendant: Decodable, Equatable, Sendable {
    public enum Platform: String, Decodable, Equatable, Sendable {
        case ios
        case android
        case unknown

        public init(from decoder: any Decoder) throws {
            let raw = try decoder.singleValueContainer().decode(String.self)
            self = Self(rawValue: raw) ?? .unknown
        }
    }

    public enum Viewer: Equatable, Sendable {
        case iphone
        case android
        case mac
    }

    public enum Place: Equatable, Sendable {
        case here
        case elsewhere(ReportedPendant)
        case none

        public var reported: ReportedPendant? {
            if case .elsewhere(let report) = self { report } else { nil }
        }

        public var isElsewhere: Bool { reported != nil }
    }

    public let batteryPercent: Int?
    public let charging: String?
    public let connection: String
    public let isAskingPhone: Bool?
    public let knownAt: Date
    public let linkedPlatform: Platform
    public let recording: String
    public let recordingKnownAt: Date

    private enum CodingKeys: String, CodingKey {
        case batteryPercent, charging, connection, isAskingPhone, knownAt, linkedPlatform, recording, recordingKnownAt
    }

    public init(
        batteryPercent: Int? = nil,
        charging: String? = nil,
        connection: String,
        isAskingPhone: Bool? = nil,
        knownAt: Date,
        linkedPlatform: Platform = .unknown,
        recording: String,
        recordingKnownAt: Date
    ) {
        self.batteryPercent = batteryPercent
        self.charging = charging
        self.connection = connection
        self.isAskingPhone = isAskingPhone
        self.knownAt = knownAt
        self.linkedPlatform = linkedPlatform
        self.recording = recording
        self.recordingKnownAt = recordingKnownAt
    }

    public init(from decoder: any Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        batteryPercent = try container.decodeIfPresent(Int.self, forKey: .batteryPercent)
        charging = try container.decodeIfPresent(String.self, forKey: .charging)
        connection = try container.decode(String.self, forKey: .connection)
        isAskingPhone = try container.decodeIfPresent(Bool.self, forKey: .isAskingPhone)
        knownAt = try container.decode(Date.self, forKey: .knownAt)
        linkedPlatform = try container.decodeIfPresent(Platform.self, forKey: .linkedPlatform) ?? .unknown
        recording = try container.decode(String.self, forKey: .recording)
        recordingKnownAt = try container.decode(Date.self, forKey: .recordingKnownAt)
    }

    /// One pure choice for every surface (button, page, Settings tile, setup, local alerts):
    /// 1. Connected here (including an Omi resting between syncs): `.here`.
    /// 2. Otherwise, another paired phone holds it (`isAskingPhone == false`, or Mac viewer with any report)
    ///    and its sighting is strictly newer than the last time the pendant was connected here: `.elsewhere`.
    ///    An unknown asking phone (`isAskingPhone == nil`) on a phone never gives `.elsewhere`.
    /// 3. Otherwise, today's behaviour: `.here` if this phone knows a pendant, else `.none`.
    public static func place(
        viewer: Viewer,
        isConnectedHere: Bool,
        hasKnownPendant: Bool,
        reported: ReportedPendant?,
        lastConnectedHereAt: Date? = nil
    ) -> Place {
        if isConnectedHere { return .here }
        if let reported, isNewerThanLocalConnection(reported.recordingKnownAt, lastConnectedHereAt: lastConnectedHereAt)
        {
            switch viewer {
            case .mac:
                return .elsewhere(reported)
            case .iphone, .android:
                if reported.isAskingPhone == false { return .elsewhere(reported) }
            }
        }
        return hasKnownPendant ? .here : .none
    }

    /// Strict `>`: prefers alerting over silence when clocks tie.
    public static func isNewerThanLocalConnection(_ sightingAt: Date, lastConnectedHereAt: Date?) -> Bool {
        guard let lastConnectedHereAt else { return true }
        return sightingAt > lastConnectedHereAt
    }

    /// How the phone holding the pendant is named for `viewer`.
    public static func holderName(for viewer: Viewer, platform: Platform) -> String {
        switch (viewer, platform) {
        case (.iphone, .ios): "your other iPhone"
        case (.iphone, .android): "your Android phone"
        case (.iphone, .unknown): "your other phone"
        case (.android, .ios): "your iPhone"
        case (.android, .android), (.android, .unknown): "your other phone"
        case (.mac, .ios): "your iPhone"
        case (.mac, .android): "your Android phone"
        case (.mac, .unknown): "your phone"
        }
    }

    public func linkedLine(for viewer: Viewer) -> String {
        "Linked to \(Self.holderName(for: viewer, platform: linkedPlatform))"
    }

    public func stillLinkedLine(for viewer: Viewer) -> String {
        "Still linked to \(Self.holderName(for: viewer, platform: linkedPlatform)). If you no longer have that phone, remove it in Connected apps."
    }

    public static func pairHereTitle(for viewer: Viewer) -> String? {
        switch viewer {
        case .iphone, .android: "Pair a pendant here"
        case .mac: nil
        }
    }

    /// One rule for visibility of pendant controls and Bluetooth:
    /// "I don't use one" only hides them when no pendant is held here or elsewhere.
    public static func isEffectiveNoPendant(hasNoPendant: Bool, place: Place) -> Bool {
        hasNoPendant && place == .none
    }

    /// "at 19:10" / "at 7:10 PM" for today; "on 28 Dec at 19:10" / "on Dec 28 at 7:10 PM" for another day.
    public static func whenPhrase(
        _ date: Date,
        now: Date = .now,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        let time = date.formatted(
            Date.FormatStyle(
                date: .omitted, time: .shortened, locale: locale, calendar: calendar, timeZone: calendar.timeZone))
        if calendar.isDate(date, inSameDayAs: now) {
            return "at \(time)"
        }
        let day = date.formatted(
            Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone).day().month(.abbreviated))
        return "on \(day) at \(time)"
    }

    /// State line for a reported pendant. Never shows a start time.
    public static func stateLine(
        facts: Facts?,
        now: Date = .now,
        calendar: Calendar = .current,
        locale: Locale = .current
    ) -> String {
        guard let facts, let recorded = facts.lastRecording else { return "Recording status unknown" }
        if facts.isRecording != nil { return recorded ? "Recording" : "Paused" }
        let when = whenPhrase(facts.at, now: now, calendar: calendar, locale: locale)
        return recorded ? "Was recording \(when)" : "Wasn’t recording \(when)"
    }

    public struct Facts: Equatable, Sendable {
        public let isRecording: Bool?
        public let lastRecording: Bool?
        public let at: Date
        public let battery: Int?
        public let batteryAt: Date
        public let isBatteryCurrent: Bool
        public let charge: ChargeReading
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
    public private(set) var report: ReportedPendant?
    private var health = PullHealth()
    private var lastError: MCPError?
    public var isHostAway: Bool { isPreviewAway || health.isEstablished }
    public var outOfReachReason: String? { isHostAway ? (lastError ?? .unreachable).reason : nil }
    /// Whether the last read got an answer: a failed one says nothing about who holds the pendant.
    var isAnswered: Bool { lastError == nil }
    private var isPreviewAway = false

    public init() {}

    public init(report: ReportedPendant?, isHostAway: Bool = false, error: MCPError? = nil) {
        self.report = report
        self.isPreviewAway = isHostAway
        self.lastError = error
    }

    public func facts(at now: Date, isHostAway extraAway: Bool = false) -> ReportedPendant.Facts? {
        report?.facts(at: now, isHostAway: isHostAway || extraAway)
    }

    public func refreshed(from client: ServerClient, isConnectedHere: Bool = false) async -> Self {
        guard !isConnectedHere else { return self }
        var next = self
        do {
            next.report = try await client.reportedPendant()
            next.health.succeeded()
            next.lastError = nil
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled { return self }
            next.health.failed(error)
            next.lastError = Self.classify(error)
        }
        return next
    }

    private static func classify(_ error: any Error) -> MCPError {
        if case ServerClient.ClientError.server(status: 401, _, _) = error { return .unknownPhone }
        switch MCPError.of(error) {
        case .offline: return .offline
        case .unknownPhone: return .unknownPhone
        default: return .unreachable
        }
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

/// Core state for `ReportedPendantStore`, kept in Kit so every read-time comparison
/// (`sightingAt > lastConnectedHereAt`) and background relaunch path is unit-tested directly.
@preconcurrency @MainActor @Observable public final class ReportedPendantTracker {
    private struct Persisted {
        var pairingKey: String
        var lastConnectedHereAt: Date?
        var elsewhereSightingAt: Date?
    }

    private static let storageKey = "life.reportedPendant.state"

    public let viewer: ReportedPendant.Viewer
    public private(set) var reports: PendantReports
    public private(set) var pairingKey: String?
    public private(set) var lastConnectedHereAt: Date?
    @ObservationIgnored private let defaults: UserDefaults

    public init(
        viewer: ReportedPendant.Viewer,
        reports: PendantReports = PendantReports(),
        defaults: UserDefaults = .standard
    ) {
        self.viewer = viewer
        self.reports = reports
        self.defaults = defaults
    }

    public var reported: ReportedPendant? { reports.report }
    public var isHostAway: Bool { reports.isHostAway }
    public var outOfReachReason: String? { reports.outOfReachReason }

    private func persisted(for key: String?) -> Persisted? {
        guard let key, let saved = defaults.dictionary(forKey: Self.storageKey),
            saved["pairingKey"] as? String == key
        else { return nil }
        return Persisted(
            pairingKey: key, lastConnectedHereAt: saved["lastConnectedHereAt"] as? Date,
            elsewhereSightingAt: saved["elsewhereSightingAt"] as? Date)
    }

    private func save(_ state: Persisted?) {
        guard let state else {
            defaults.removeObject(forKey: Self.storageKey)
            return
        }
        var saved: [String: Any] = ["pairingKey": state.pairingKey]
        saved["lastConnectedHereAt"] = state.lastConnectedHereAt
        saved["elsewhereSightingAt"] = state.elsewhereSightingAt
        defaults.set(saved, forKey: Self.storageKey)
    }

    /// Pure read — never writes to disk. Reads `@Observable` `reports` and `lastConnectedHereAt`
    /// so SwiftUI views redraw automatically when a refresh or local connection changes them.
    public func place(
        pairingKey activeKey: String? = nil,
        isConnectedHere: Bool,
        hasKnownPendant: Bool
    ) -> ReportedPendant.Place {
        let key = activeKey ?? pairingKey
        let lastHere =
            key == pairingKey
            ? (lastConnectedHereAt ?? persisted(for: key)?.lastConnectedHereAt)
            : persisted(for: key)?.lastConnectedHereAt
        return ReportedPendant.place(
            viewer: viewer, isConnectedHere: isConnectedHere,
            hasKnownPendant: hasKnownPendant, reported: key == pairingKey ? reports.report : nil,
            lastConnectedHereAt: lastHere)
    }

    /// Pure read — never writes to disk. Uses the same `sightingAt > lastConnectedHereAt` rule.
    public func isHeldElsewhere(
        pairingKey activeKey: String?,
        isConnectedHere: Bool,
        hasKnownPendant: Bool
    ) -> Bool {
        if isConnectedHere { return false }
        guard let activeKey else { return false }
        if activeKey == pairingKey, reported != nil {
            return place(pairingKey: activeKey, isConnectedHere: false, hasKnownPendant: hasKnownPendant).isElsewhere
        }
        guard let saved = persisted(for: activeKey), let sightingAt = saved.elsewhereSightingAt else { return false }
        return ReportedPendant.isNewerThanLocalConnection(sightingAt, lastConnectedHereAt: saved.lastConnectedHereAt)
    }

    public func facts(at now: Date, isHostAway extraAway: Bool = false) -> ReportedPendant.Facts? {
        reports.facts(at: now, isHostAway: extraAway)
    }

    /// Records the latest moment the pendant was connected here (called on connect, disconnect while known, and launch if connected).
    public func noteLocalConnection(for key: String?, at now: Date = .now) {
        guard let key else { return }
        var state = persisted(for: key) ?? Persisted(pairingKey: key)
        if let existing = state.lastConnectedHereAt, existing > now { return }
        state.lastConnectedHereAt = now
        save(state)
        if key == pairingKey { lastConnectedHereAt = now }
    }

    /// Clears the local connection timestamp when the owner forgets the pendant on this phone.
    public func forgetLocalConnection(for key: String?) {
        if key == pairingKey { lastConnectedHereAt = nil }
        guard let key, var state = persisted(for: key) else { return }
        state.lastConnectedHereAt = nil
        save(state)
    }

    public func syncPairing(_ nextKey: String?) {
        guard nextKey != pairingKey else { return }
        if pairingKey != nil || nextKey == nil { save(nil) }
        reports = PendantReports()
        pairingKey = nextKey
        lastConnectedHereAt = persisted(for: nextKey)?.lastConnectedHereAt
    }

    /// Reads once from `fetch` when not connected here. Order against local connection does not matter:
    /// read-time `sightingAt > lastConnectedHereAt` rejects any older sighting automatically.
    @discardableResult
    public func refreshOnce(
        pairingKey nextKey: String?,
        isConnectedHere: Bool,
        fetch: () async -> PendantReports
    ) async -> Bool {
        syncPairing(nextKey)
        guard !isConnectedHere, let nextKey else { return false }
        let nextReports = await fetch()
        guard !Task.isCancelled, pairingKey == nextKey else { return false }
        reports = nextReports
        lastConnectedHereAt = persisted(for: nextKey)?.lastConnectedHereAt
        if reports.isAnswered {
            let elsewhere = ReportedPendant.place(
                viewer: viewer, isConnectedHere: false, hasKnownPendant: false, reported: reports.report
            ).reported
            var state = persisted(for: nextKey) ?? Persisted(pairingKey: nextKey)
            state.elsewhereSightingAt = elsewhere?.recordingKnownAt
            save(state)
        }
        return true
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
