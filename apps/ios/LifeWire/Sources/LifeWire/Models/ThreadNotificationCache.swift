import Foundation
import Wire

/// Minimal pairing-scoped snapshot of a thread exchange fetched by `NotificationService` so tapping
/// the notification renders the answer on frame 0 instead of flashing a stale thread while refetching.
public struct CachedThreadExchange: Codable, Sendable, Equatable {
    public let pushId: String
    public let origin: String
    public let clientID: String
    public let savedAt: Date
    public let matchedEntryId: Int?
    public let entries: [ThreadWireEntry]

    public init(
        pushId: String, origin: String, clientID: String, savedAt: Date,
        matchedEntryId: Int?, entries: [ThreadWireEntry]
    ) {
        self.pushId = pushId
        self.origin = origin
        self.clientID = clientID
        self.savedAt = savedAt
        self.matchedEntryId = matchedEntryId
        self.entries = entries
    }
}

/// Pairing-scoped record of a recent on-device "Hey Life" wake so even a cold launch from tapping
/// the local "On it." notification immediately shows the pending spoken bubble.
public struct PendingSpokenWakeRecord: Codable, Sendable, Equatable {
    public let at: Date
    public let origin: String
    public let clientID: String

    public init(at: Date, origin: String, clientID: String) {
        self.at = at
        self.origin = origin
        self.clientID = clientID
    }
}

/// Bounded, expiring, pairing-scoped UserDefaults cache shared between `NotificationService` and the main app.
public enum ThreadNotificationCache {
    public static let maxExchanges = 5
    public static let exchangeTTL: TimeInterval = 600
    public static let pendingWakeTTL: TimeInterval = 30

    public static func keep(
        _ exchange: CachedThreadExchange, in defaults: UserDefaults, key: String, now: Date = .now
    ) {
        var existing = decodeExchanges(from: defaults, key: key).filter {
            $0.pushId != exchange.pushId && now.timeIntervalSince($0.savedAt) <= exchangeTTL
        }
        existing.append(exchange)
        let bounded = Array(existing.suffix(maxExchanges))
        if let data = try? JSONEncoder().encode(bounded) {
            defaults.set(data, forKey: key)
        }
    }

    public static func read(
        pushId: String, origin: URL, clientID: String, from defaults: UserDefaults, key: String,
        now: Date = .now
    ) -> CachedThreadExchange? {
        let originKey = origin.absoluteString
        return decodeExchanges(from: defaults, key: key).last {
            $0.pushId == pushId && $0.origin == originKey && $0.clientID == clientID
                && now.timeIntervalSince($0.savedAt) <= exchangeTTL
        }
    }

    public static func clearExchanges(in defaults: UserDefaults, key: String) {
        defaults.removeObject(forKey: key)
    }

    public static func keepPendingWake(
        _ record: PendingSpokenWakeRecord, in defaults: UserDefaults, key: String
    ) {
        if let data = try? JSONEncoder().encode(record) {
            defaults.set(data, forKey: key)
        }
    }

    public static func readPendingWake(
        origin: URL, clientID: String, from defaults: UserDefaults, key: String,
        now: Date = .now, ttl: TimeInterval = pendingWakeTTL
    ) -> PendingSpokenWakeRecord? {
        guard let data = defaults.data(forKey: key),
            let record = try? JSONDecoder.json().decode(PendingSpokenWakeRecord.self, from: data),
            record.origin == origin.absoluteString,
            record.clientID == clientID,
            now.timeIntervalSince(record.at) <= ttl
        else {
            return nil
        }
        return record
    }

    public static func clearPendingWake(in defaults: UserDefaults, key: String) {
        defaults.removeObject(forKey: key)
    }

    private static func decodeExchanges(from defaults: UserDefaults, key: String) -> [CachedThreadExchange] {
        guard let data = defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder.json().decode([CachedThreadExchange].self, from: data)) ?? []
    }
}
