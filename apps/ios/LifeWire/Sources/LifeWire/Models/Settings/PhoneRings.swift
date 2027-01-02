import CryptoKit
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
    /// Rung as an alarm, through silent mode and Focus.
    public let alarm: Bool?
    /// What it plays; nil: his choice for reminders.
    public let sound: String?

    enum CodingKeys: String, CodingKey {
        case at, due, id, pushId, title, line, repeats = "repeat", revision, ring, wall, alarm, sound
    }
}

extension PhoneRing {
    /// The same reminder once more, at `at`: what this phone sets for his Later before Life has heard it.
    public func later(at: String) -> Self {
        Self(
            at: at, due: at, id: id, pushId: pushId, title: title, line: line, repeats: nil, revision: revision,
            ring: ring, wall: nil, alarm: alarm, sound: sound)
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
    /// Set as an alarm, not a notification.
    public let alarm: Bool?

    enum CodingKeys: String, CodingKey { case at, id, revision, repeats = "repeat", wall, alarm }

    public init(_ ring: PhoneRing, asAlarm: Bool = false) {
        alarm = asAlarm ? true : nil
        (at, id, revision, wall) = (ring.at, ring.id, ring.revision, ring.wall)
        repeats = ring.repeats == nil ? nil : true
    }
}

public struct PhoneRinging: Encodable, Sendable, Equatable {
    public let isAllowed: Bool
    public let held: [HeldRing]?
    /// This phone's push token, so Life leaves it out of the push for a ring it holds.
    public let pushToken: String?
    /// Whether he refused Life's alarms; left out: iOS hasn't asked him.
    public let isAlarmRefused: Bool?
    public init(isAllowed: Bool, held: [HeldRing]? = nil, pushToken: String? = nil, isAlarmRefused: Bool? = nil) {
        (self.isAllowed, self.held, self.pushToken) = (isAllowed, held, pushToken)
        self.isAlarmRefused = isAlarmRefused
    }
}

/// The local notification or alarm one ring becomes.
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
    public let isAlarm: Bool
    /// The file it plays from; nil: the default sound. An alarm keeps its own.
    public var soundFile: String?
    /// The reminder it is a ring of.
    public let reminder: String
    /// The hour and minute an alarm is set at by his clock, which follows him to a new zone with the app never run:
    /// a daily one's, or a wall time's when his clock reads it next then. Nil: it is set at its instant.
    public let clockTime: DateComponents?
    private let zone: TimeZone
    /// The alarm's name in iOS, which tells nothing else of an alarm it holds: it changes with what the alarm says or when.
    public let alarmID: UUID

    /// Nil when Life's times can't be read. `life` and `client` name the pairing, as on a push.
    public init?(_ ring: PhoneRing, life: String, client: String?, now: Date = Date(), zone: TimeZone = .current) {
        (reminder, self.zone) = (ring.id, zone)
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
        isAlarm = ring.alarm == true
        let instant: Date?
        switch trigger {
        case .everyMinute: (instant, clockTime) = (nil, nil)
        case .daily(let time): (instant, clockTime) = (nil, DateComponents(hour: time.hour, minute: time.minute))
        case .wall(let time):
            instant = Self.instant(of: time, in: zone)
            let clock = DateComponents(hour: time.hour, minute: time.minute)
            // "The next time it is 7:00" must be this ring: a day of 23 hours, or a time it skips, makes it another.
            // Once passed, it keeps the name it was set by.
            let isNext = instant.map { $0 <= now || Self.next(clock, after: now, in: zone) == $0 } == true
            clockTime = isNext ? clock : nil
        case .at(let date): (instant, clockTime) = (date, nil)
        }
        // Not the ring number: it goes up each time the computer rings the same reminder. The instant and the way it is
        // set are in it, so a new zone, or becoming his clock's next, sets it again.
        let when =
            ring.repeats == nil
            ? "\(ring.wall ?? ring.at) \(instant?.timeIntervalSince1970 ?? 0) \(clockTime == nil)"
            : String(ring.wall?.suffix(5) ?? "")
        let name = [life, client ?? "", identifier, title, String(ring.revision), when]
        let digest = Array(SHA256.hash(data: Data(name.joined(separator: "\n").utf8)))
        alarmID = digest.withUnsafeBytes { UUID(uuid: $0.loadUnaligned(as: uuid_t.self)) }
    }

    /// The instant a one-time ring sounds, read in the phone's zone as it is now; nil for one that repeats.
    public var date: Date? {
        switch trigger {
        case .everyMinute, .daily: nil
        case .wall(let time): Self.instant(of: time, in: zone)
        case .at(let date): date
        }
    }

    /// The time a notification of this phone's own was for, from when it sounded; nil for a push.
    public static func due(in userInfo: [AnyHashable: Any], delivered: Date) -> Date? {
        guard let after = (userInfo[afterKey] as? String).flatMap(Double.init) else { return nil }
        return delivered.addingTimeInterval(-after)
    }

    private static func instant(of wall: DateComponents, in zone: TimeZone) -> Date? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: wall)
    }

    private static func next(_ clock: DateComponents, after now: Date, in zone: TimeZone) -> Date? {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.nextDate(after: now, matching: clock, matchingPolicy: .nextTime)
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
