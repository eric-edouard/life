import Foundation
import LifeNavigation
import LifeWire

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

    /// Another computer, or none: what he put away there says nothing of the next.
    public static func startOver(in defaults: UserDefaults) { defaults.removeObject(forKey: key) }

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

    /// Tomorrow and a week end once a read says it is solved, so the next time says so at once. Never holds.
    public mutating func forgetSolved(_ isSolved: (String) -> Bool) {
        rests = rests.filter { $0.value.until == nil || !isSolved($0.key) }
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
        do { rests = try JSONDecoder().decode(Stored.self, from: Data(rawValue.utf8)).rests } catch { return nil }
    }

    public var rawValue: String {
        do {
            return String(bytes: try JSONEncoder().encode(Stored(rests: rests)), encoding: .utf8) ?? ""
        } catch {
            return ""
        }
    }
}

/// What the phone holds now, to tell a thing solved from one it only stopped hearing of.
public struct SolvedNow {
    let isOffline, isOutOfReach, isUnknownPhone: Bool
    let view: SettingsView?
    let integrations: IntegrationList?
    /// Setup's steps left; nil when they can't be known.
    let setup: SetupProgress?
    /// A pendant connected now said it has room.
    let hasPendantRoom: Bool

    public init(
        isOffline: Bool, isOutOfReach: Bool, isUnknownPhone: Bool = false, view: SettingsView?,
        integrations: IntegrationList?,
        setup: SetupProgress?, hasPendantRoom: Bool
    ) {
        (self.isOffline, self.isOutOfReach, self.isUnknownPhone, self.view) = (
            isOffline, isOutOfReach, isUnknownPhone, view
        )
        (self.integrations, self.setup, self.hasPendantRoom) = (integrations, setup, hasPendantRoom)
    }

    /// Why a thing asks nothing of him now.
    public enum Standing: Sendable { case working, off }

    /// Only what was read to work, or to be off by his choice: a check that failed solves nothing.
    /// - Parameter id: `SettingsAlert.id`, or setup's.
    public func isSolved(_ id: String) -> Bool { standing(id) != nil }

    /// Nil: still wrong, or not known.
    public func standing(_ id: String) -> Standing? {
        switch id {
        case SettingsAlert.offline.id: return isOffline ? nil : .working
        case SettingsAlert.pendantFull.id: return hasPendantRoom ? .working : nil
        case SettingsAlert.outOfReach.id: return isOutOfReach ? nil : .working
        case SettingsAlert.unknownPhone.id: return isUnknownPhone ? nil : .working
        default: break
        }
        // What the computer said before it went away may no longer be so.
        guard !isOutOfReach else { return nil }
        if id == SettingsAlert.memoryAIStopped(.other(why: nil)).id {
            let hasRoom = (view?.aiOverview?.memory.usage?.usedPercent).map { $0 < 100 } == true
            return hasRoom ? step("ai") : nil
        }
        if id == SettingsAlert.accessGone.id { return step("full_disk_access") }
        if id == SettingsAlert.backupStopped.id { return step("backup") }
        if id == SettingsReminders.setup {
            return setup?.left.isEmpty == true && view?.unreadSteps?.isEmpty == true ? .working : nil
        }
        if id.hasPrefix("network:") {
            return switch integrations?.all.first(where: { $0.id == id })?.state {
            case .working: .working
            case .off: .off
            default: nil
            }
        }
        return id.hasPrefix("step:") ? step(String(id.dropFirst("step:".count))) : nil
    }

    private func step(_ id: String) -> Standing? {
        switch view?.setupSteps?.first(where: { $0.id == id })?.state {
        case .done: .working
        case .skipped: .off
        default: nil
        }
    }
}

/// Everything Settings' first screen says needs him.
public struct SettingsNeeds: Hashable, Sendable {
    /// Most serious first, without what he put away.
    public let alerts: [SettingsAlert]
    /// The same with what he put away.
    public let all: [SettingsAlert]
    /// Nil: nothing left, not read yet, or put away.
    public let setup: SetupProgress?
    /// Nothing is still so, put away or not: only then "All good".
    public let isSettled: Bool

    public init(all: [SettingsAlert], setup: SetupProgress?, reminders: SettingsReminders, now: Date) {
        let left = setup.flatMap { $0.left.isEmpty ? nil : $0 }
        let isSetupAway = reminders.isAway(SettingsReminders.setup, now: now)
        self.all = all
        alerts = all.filter { !reminders.isAway($0.id, now: now) }
        self.setup = isSetupAway ? nil : left
        isSettled = all.isEmpty && left == nil
    }

    public var isEmpty: Bool { alerts.isEmpty && setup == nil }

    /// The first screen's title when it has no card, and what it is unsure of. "All good" only when everything was read
    /// and nothing is unknown.
    /// - Parameters:
    ///   - unknowns: `SettingsView.unknowns`; nil: not read.
    ///   - isReading: the first read is still on its way.
    public func calm(unknowns: [String]?, isReading: Bool) -> (title: String, line: String?) {
        if !isSettled { return ("Nothing to do now", nil) }
        guard let unknowns else { return (isReading ? "One moment" : "Unknown right now", nil) }
        guard !unknowns.isEmpty else { return ("All good", nil) }
        let named = unknowns.count > 3 ? unknowns.prefix(2) + ["\(unknowns.count - 2) more"] : unknowns[...]
        return (
            "Unknown right now",
            "Life can’t check \(named.formatted(.list(type: .and).locale(Locale(identifier: "en_GB"))))."
        )
    }
    /// The one thing with a red mark: what the card is about.
    public var marked: SettingsArea? { alerts.first?.thing }
    /// Every area with an active alert (for the Mac Settings column's dots).
    public var markedAreas: Set<SettingsArea> { Set(alerts.compactMap(\.thing)) }
}
