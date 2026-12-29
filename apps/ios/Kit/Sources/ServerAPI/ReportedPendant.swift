import Foundation
import Incidents
import LifeWire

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
    /// 2. Otherwise, another paired phone holds it (`isAskingPhone == false`, or Mac viewer with any report):
    ///    `.elsewhere`. An unknown asking phone (`isAskingPhone == nil`) on a phone never gives `.elsewhere`.
    /// 3. Otherwise, today's behaviour: `.here` if this phone knows a pendant, else `.none`.
    public static func place(
        viewer: Viewer,
        isConnectedHere: Bool,
        hasKnownPendant: Bool,
        reported: ReportedPendant?
    ) -> Place {
        if isConnectedHere { return .here }
        if let reported {
            switch viewer {
            case .mac:
                return .elsewhere(reported)
            case .iphone, .android:
                if reported.isAskingPhone == false { return .elsewhere(reported) }
            }
        }
        return hasKnownPendant ? .here : .none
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

    /// Connected here: make no reads. Otherwise read on foreground and every 5 s while elsewhere and visible.
    public static func shouldRead(isConnectedHere: Bool) -> Bool { !isConnectedHere }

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

/// Persists whether the paired computer last reported a pendant held by another phone, keyed by pairing.
/// Pure reads (`isElsewhere`, `isPersistedElsewhere`) never touch disk; writes happen only after a
/// successful live read (`record`) or when the pendant connects locally / pairing changes (`clear`).
public enum ElsewhereMemory {
    public static let key = "life.reportedPendant.elsewherePairing"

    public static func isPersistedElsewhere(for pairingKey: String?, defaults: UserDefaults = .standard) -> Bool {
        guard let pairingKey else { return false }
        return defaults.string(forKey: key) == pairingKey
    }

    public static func isElsewhere(
        pairingKey: String?,
        isConnectedHere: Bool,
        hasKnownPendant: Bool,
        viewer: ReportedPendant.Viewer,
        reported: ReportedPendant?,
        defaults: UserDefaults = .standard
    ) -> Bool {
        if isConnectedHere { return false }
        guard let pairingKey else { return false }
        if let reported {
            return ReportedPendant.place(
                viewer: viewer, isConnectedHere: false, hasKnownPendant: hasKnownPendant, reported: reported
            ).isElsewhere
        }
        return isPersistedElsewhere(for: pairingKey, defaults: defaults)
    }

    public static func record(_ isElsewhere: Bool, for pairingKey: String?, defaults: UserDefaults = .standard) {
        if isElsewhere, let pairingKey {
            defaults.set(pairingKey, forKey: key)
        } else {
            defaults.removeObject(forKey: key)
        }
    }

    public static func clear(defaults: UserDefaults = .standard) {
        defaults.removeObject(forKey: key)
    }
}

/// Core state machine for `ReportedPendantStore`, kept in Kit so store-level races (local connect
/// forgetting in-memory + disk state, in-flight read discarded on local connect, background relaunch)
/// are directly unit-tested.
@preconcurrency @MainActor public final class ReportedPendantTracker {
    public let viewer: ReportedPendant.Viewer
    public private(set) var reports: PendantReports
    public private(set) var pairingKey: String?
    private let defaults: UserDefaults
    private var localConnectEpoch: UInt64 = 0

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

    /// Pure read — never writes to disk.
    public func place(isConnectedHere: Bool, hasKnownPendant: Bool) -> ReportedPendant.Place {
        ReportedPendant.place(
            viewer: viewer, isConnectedHere: isConnectedHere,
            hasKnownPendant: hasKnownPendant, reported: reported)
    }

    /// Pure read — never writes to disk.
    public func isHeldElsewhere(
        pairingKey activeKey: String?,
        isConnectedHere: Bool,
        hasKnownPendant: Bool
    ) -> Bool {
        ElsewhereMemory.isElsewhere(
            pairingKey: activeKey,
            isConnectedHere: isConnectedHere,
            hasKnownPendant: hasKnownPendant,
            viewer: viewer,
            reported: activeKey == pairingKey ? reported : nil,
            defaults: defaults)
    }

    public func facts(at now: Date, isHostAway extraAway: Bool = false) -> ReportedPendant.Facts? {
        reports.facts(at: now, isHostAway: extraAway)
    }

    /// Called once when the pendant transitions to connected here: forgets the in-memory report,
    /// invalidates any in-flight read, and clears the persisted disk note.
    public func noteConnectedHere() {
        localConnectEpoch &+= 1
        reports = PendantReports()
        ElsewhereMemory.clear(defaults: defaults)
    }

    public func syncPairing(_ nextKey: String?) {
        guard nextKey != pairingKey else { return }
        if pairingKey != nil { ElsewhereMemory.clear(defaults: defaults) }
        reports = PendantReports()
        pairingKey = nextKey
    }

    /// Reads once from `fetch` when not connected here. Discards the late answer if the pendant
    /// connected locally or pairing changed while the read was in flight.
    @discardableResult
    public func refreshOnce(
        pairingKey nextKey: String?,
        isConnectedHere: Bool,
        fetch: () async -> PendantReports
    ) async -> Bool {
        syncPairing(nextKey)
        guard !isConnectedHere, let nextKey else { return false }
        let startEpoch = localConnectEpoch
        let nextReports = await fetch()
        guard !Task.isCancelled, pairingKey == nextKey, localConnectEpoch == startEpoch else { return false }
        reports = nextReports
        if !reports.isHostAway {
            let elsewhere = ReportedPendant.place(
                viewer: viewer, isConnectedHere: false, hasKnownPendant: false, reported: reports.report
            ).isElsewhere
            ElsewhereMemory.record(elsewhere, for: nextKey, defaults: defaults)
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
