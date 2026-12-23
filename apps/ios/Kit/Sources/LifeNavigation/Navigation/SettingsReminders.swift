import Foundation

/// What he put away from Settings' first screen, and until when. Kept on this phone. It changes no setting, and each
/// thing's own page still shows it.
public struct SettingsReminders: Hashable, Sendable {
    public enum Choice: CaseIterable, Sendable {
        case tomorrow, inAWeek, never

        public var words: String {
            switch self {
            case .tomorrow: "Remind me tomorrow"
            case .inAWeek: "Remind me in a week"
            case .never: "Never remind me"
            }
        }
    }

    private struct Rest: Hashable, Codable {
        let from: Date
        /// Nil: for good.
        let until: Date?
    }

    /// Where the phone keeps it.
    public static let key = "settings.reminders"
    /// The setup card's own, beside each `SettingsAlert.id`.
    public static let setup = "setup"
    /// When a morning starts; before it, "tomorrow" is the morning about to come.
    private static let morning = 8
    private static let nightEnds = 4

    private var rests: [String: Rest] = [:]

    public init() { /* nothing put away */  }

    public mutating func putAway(_ id: String, _ choice: Choice, now: Date, calendar: Calendar = .current) {
        let until: Date? =
            switch choice {
            case .tomorrow: Self.nextMorning(after: now, calendar)
            case .inAWeek: now.addingTimeInterval(7 * 24 * 60 * 60)
            case .never: nil
            }
        rests[id] = Rest(from: now, until: until)
    }

    /// When it is asked again; nil when it isn't put away, `.distantFuture` for never.
    public func back(_ id: String, now: Date) -> Date? {
        isAway(id, now: now) ? rests[id]?.until ?? .distantFuture : nil
    }

    /// "You’ll be reminded tomorrow", "on Wednesday", or the date from a week on, when a weekday would read as today.
    public static func words(until back: Date, now: Date, calendar: Calendar = .current) -> String {
        guard back != .distantFuture else { return "You won’t be reminded" }
        let days =
            calendar.dateComponents([.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: back)).day
            ?? 0
        var style = Date.FormatStyle(
            locale: Locale(identifier: "en_GB"), calendar: calendar, timeZone: calendar.timeZone)
        style = days < 7 ? style.weekday(.wide) : style.day().month(.wide)
        return switch days {
        case ...0: "You’ll be reminded today"
        case 1: "You’ll be reminded tomorrow"
        default: "You’ll be reminded on \(back.formatted(style))"
        }
    }

    /// Tomorrow and a week end once it is solved, so the next time says so at once. Never holds.
    /// - Parameter isKnown: whether what Life read now can tell of it.
    public mutating func forgetSolved(still: Set<String>, isKnown: (String) -> Bool) {
        rests = rests.filter { $0.value.until == nil || still.contains($0.key) || !isKnown($0.key) }
    }

    public mutating func remindAgain(_ id: String) { rests[id] = nil }

    /// A clock set back before his tap shows it again, so no change of clock hides it for ever.
    public func isAway(_ id: String, now: Date) -> Bool {
        guard let rest = rests[id] else { return false }
        guard let until = rest.until else { return true }
        return rest.from <= now && now < until
    }

    private static func nextMorning(after now: Date, _ calendar: Calendar) -> Date {
        let isNight = calendar.component(.hour, from: now) < nightEnds
        let day = calendar.startOfDay(for: now)
        let next = isNight ? day : calendar.date(byAdding: .day, value: 1, to: day) ?? now
        return calendar.date(bySettingHour: morning, minute: 0, second: 0, of: next) ?? next
    }
}

extension SettingsReminders: RawRepresentable {
    private struct Stored: Codable { let rests: [String: Rest] }

    /// As the phone's own store keeps it; what can't be read puts nothing away.
    public init?(rawValue: String) {
        guard let stored = try? JSONDecoder().decode(Stored.self, from: Data(rawValue.utf8)) else { return nil }
        rests = stored.rests
    }

    public var rawValue: String {
        guard let data = try? JSONEncoder().encode(Stored(rests: rests)) else { return "" }
        return String(bytes: data, encoding: .utf8) ?? ""
    }
}

/// Everything Settings' first screen says needs him.
public struct SettingsNeeds: Hashable, Sendable {
    /// Most serious first, without what he put away.
    public let alerts: [SettingsAlert]
    /// Nil: nothing left, not read yet, or put away.
    public let setup: SetupProgress?
    /// Nothing is still so, put away or not: only then "All good".
    public let isSettled: Bool

    public init(all: [SettingsAlert], setup: SetupProgress?, reminders: SettingsReminders, now: Date) {
        let left = setup.flatMap { $0.left.isEmpty ? nil : $0 }
        let isSetupAway = reminders.isAway(SettingsReminders.setup, now: now)
        alerts = all.filter { !reminders.isAway($0.id, now: now) }
        self.setup = isSetupAway ? nil : left
        isSettled = all.isEmpty && left == nil
    }

    public var isEmpty: Bool { alerts.isEmpty && setup == nil }
    /// The one thing with a red mark: what the card is about.
    public var marked: SettingsArea? { alerts.first?.thing }
}
