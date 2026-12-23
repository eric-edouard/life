import Foundation
import Wire

// This phone rings his reminders by itself (docs/glossary.md, "ringing phone"). Life works out every ring; this is
// what it sends (`reminder-ringing.ts`) and the notification each one becomes. No schedule logic here.

/// One ring to set.
public struct PhoneRing: Codable, Sendable, Equatable {
    public enum Repeat: String, Codable, Sendable { case day, minute }
    /// When it rings, and the time it is for (earlier when it rings again because nobody answered). Wire instants.
    public let at, due: String
    public let id, pushId, title: String
    public let line: String?
    public let repeats: Repeat?
    public let revision, ring: Int
    /// Set as his wall clock reads it (`2026-11-19T09:00`), so it follows him to a new zone.
    public let wall: String?

    enum CodingKeys: String, CodingKey {
        case at, due, id, pushId, title, line, repeats = "repeat", revision, ring, wall
    }
}

extension PhoneRing {
    /// The same reminder once more, at `at`: what this phone sets for his Later before Life has heard it.
    public func later(at: String) -> Self {
        Self(
            at: at, due: at, id: id, pushId: pushId, title: title, line: line, repeats: nil, revision: revision,
            ring: ring, wall: nil)
    }
}

/// Life's answer to `ringing`: what this phone then sets, and what he deleted.
public struct PhoneRings: Decodable, Sendable, Equatable {
    public let plan: [PhoneRing]
    public let gone: [String]
    public init(plan: [PhoneRing], gone: [String] = []) { (self.plan, self.gone) = (plan, gone) }
    public static func parsed(_ text: String) throws -> Self {
        try JSONDecoder().decode(Self.self, from: Data(text.utf8))
    }
}

/// A ring this phone says it holds, so Life sends it no push for it.
public struct HeldRing: Encodable, Sendable, Equatable {
    public let at, id: String
    public let revision: Int
    public let repeats: Bool?
    public let wall: String?

    enum CodingKeys: String, CodingKey { case at, id, revision, repeats = "repeat", wall }

    public init(_ ring: PhoneRing) {
        (at, id, revision, wall) = (ring.at, ring.id, ring.revision, ring.wall)
        repeats = ring.repeats == nil ? nil : true
    }
}

public struct PhoneRinging: Encodable, Sendable, Equatable {
    public let isAllowed: Bool
    public let held: [HeldRing]?
    /// This phone's push token, so Life leaves it out of the push for a ring it holds.
    public let pushToken: String?
    public init(isAllowed: Bool, held: [HeldRing]? = nil, pushToken: String? = nil) {
        (self.isAllowed, self.held, self.pushToken) = (isAllowed, held, pushToken)
    }
}

/// The local notification one ring becomes.
public struct LocalRing: Sendable, Equatable {
    public enum Trigger: Sendable, Equatable {
        case everyMinute
        /// Each day at this hour and minute, wherever he is.
        case daily(DateComponents)
        /// Once, when his clock reads this, wherever he is then.
        case wall(DateComponents)
        /// Once, at this instant.
        case at(Date)
    }
    public static let prefix = "reminder."
    public static let idKey = "reminderID"
    static let afterKey = "after"

    public let identifier, title, body: String
    public let trigger: Trigger
    public let userInfo: [String: String]

    /// Nil when Life's times can't be read. `life` and `client` name the pairing, as on a push.
    public init?(_ ring: PhoneRing, life: String, client: String?) {
        guard let at = Date(wire: ring.at), let due = Date(wire: ring.due) else { return nil }
        let wall = ring.wall.flatMap(Self.components(wall:))
        switch ring.repeats {
        case .minute: trigger = .everyMinute
        case .day:
            guard let wall else { return nil }
            trigger = .daily(DateComponents(calendar: wall.calendar, hour: wall.hour, minute: wall.minute))
        case nil: trigger = wall.map(Trigger.wall) ?? .at(at)
        }
        identifier = Self.prefix + ring.id + "." + (ring.repeats == nil ? ring.at : "repeat")
        (title, body) = (ring.title, ring.line ?? "")
        // The ring as a push keeps it (`ThreadNotification.reminder(in:)`), so its Done answers this one.
        let kept: [String: Any] = [
            "id": ring.id, "revision": ring.revision, "ring": ring.ring, "state": "waiting", "title": ring.title,
        ]
        let data: Data
        do {
            data = try JSONSerialization.data(withJSONObject: kept)
        } catch {
            return nil
        }
        guard let ringText = String(bytes: data, encoding: .utf8) else { return nil }
        var info = [
            "kind": "thread.answered", "pushId": ring.pushId, Self.idKey: ring.id,
            ThreadNotification.reminderKey: ringText,
            Self.afterKey: String(at.timeIntervalSince(due)),
            OwnerRequestNotification.lifeKey: life,
        ]
        info[OwnerRequestNotification.pairingKey] = client
        userInfo = info
    }

    /// The time a notification of this phone's own was for, from when it sounded; nil for a push.
    public static func due(in userInfo: [AnyHashable: Any], delivered: Date) -> Date? {
        guard let after = (userInfo[afterKey] as? String).flatMap(Double.init) else { return nil }
        return delivered.addingTimeInterval(-after)
    }

    private static func components(wall: String) -> DateComponents? {
        let parts = wall.split(whereSeparator: { "-T:".contains($0) }).compactMap { Int($0) }
        guard parts.count == 5 else { return nil }
        // Life's numbers are Gregorian: read by a Buddhist-calendar phone they are centuries ago. No time zone: his.
        return DateComponents(
            calendar: Calendar(identifier: .gregorian), year: parts[0], month: parts[1], day: parts[2], hour: parts[3],
            minute: parts[4])
    }
}
