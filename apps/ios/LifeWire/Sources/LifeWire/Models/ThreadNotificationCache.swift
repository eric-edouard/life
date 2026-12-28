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
    public static let exchangesKey = "cachedThreadExchanges"
    public static let pendingWakeKey = "pendingSpokenWake"
    public static let maxExchanges = 5
    public static let exchangeTTL: TimeInterval = 600
    /// As long as a wake waits for news before it ends (Life's join gap, then `SpokenAskState.noNewsAfter`): a cold tap
    /// restores its state.
    public static let pendingWakeTTL: TimeInterval = 200

    public static func keep(
        _ exchange: CachedThreadExchange, in defaults: UserDefaults, now: Date = .now
    ) {
        var existing = decodeExchanges(from: defaults).filter {
            $0.pushId != exchange.pushId && now.timeIntervalSince($0.savedAt) <= exchangeTTL
        }
        existing.append(exchange)
        let bounded = Array(existing.suffix(maxExchanges))
        if let data = try? JSONEncoder().encode(bounded) {
            defaults.set(data, forKey: exchangesKey)
        }
    }

    public static func read(
        pushId: String, origin: URL, clientID: String, from defaults: UserDefaults,
        now: Date = .now
    ) -> CachedThreadExchange? {
        let originKey = origin.absoluteString
        return decodeExchanges(from: defaults).last {
            $0.pushId == pushId && $0.origin == originKey && $0.clientID == clientID
                && now.timeIntervalSince($0.savedAt) <= exchangeTTL
        }
    }

    /// Every unexpired exchange kept for this pairing, oldest first: what the thread shows the moment a push lands or
    /// the app comes forward, before its own read.
    public static func recent(
        origin: URL, clientID: String, from defaults: UserDefaults, now: Date = .now
    ) -> [CachedThreadExchange] {
        let originKey = origin.absoluteString
        return decodeExchanges(from: defaults).filter {
            $0.origin == originKey && $0.clientID == clientID && now.timeIntervalSince($0.savedAt) <= exchangeTTL
        }
    }

    /// Drops the exchanges whose notification is `pushIds`' or that hold one of `entries`: what he deleted leaves the disk.
    public static func drop(pushIds: Set<String> = [], entries: Set<Int> = [], in defaults: UserDefaults) {
        let existing = decodeExchanges(from: defaults)
        let kept = existing.filter { exchange in
            !pushIds.contains(exchange.pushId) && !exchange.entries.contains { entries.contains($0.id) }
        }
        guard kept.count < existing.count, let data = try? JSONEncoder().encode(kept) else { return }
        defaults.set(data, forKey: exchangesKey)
    }

    public static func clearExchanges(in defaults: UserDefaults) {
        defaults.removeObject(forKey: exchangesKey)
    }

    public static func keepPendingWake(
        _ record: PendingSpokenWakeRecord, in defaults: UserDefaults
    ) {
        if let data = try? JSONEncoder().encode(record) {
            defaults.set(data, forKey: pendingWakeKey)
        }
    }

    public static func readPendingWake(
        origin: URL, clientID: String, from defaults: UserDefaults,
        now: Date = .now, ttl: TimeInterval = pendingWakeTTL
    ) -> PendingSpokenWakeRecord? {
        guard let data = defaults.data(forKey: pendingWakeKey),
            let record = try? JSONDecoder.json().decode(PendingSpokenWakeRecord.self, from: data),
            record.origin == origin.absoluteString,
            record.clientID == clientID,
            now.timeIntervalSince(record.at) <= ttl
        else {
            return nil
        }
        return record
    }

    public static func clearPendingWake(in defaults: UserDefaults) {
        defaults.removeObject(forKey: pendingWakeKey)
    }

    private static func decodeExchanges(from defaults: UserDefaults) -> [CachedThreadExchange] {
        guard let data = defaults.data(forKey: exchangesKey) else { return [] }
        return (try? JSONDecoder.json().decode([CachedThreadExchange].self, from: data)) ?? []
    }
}
