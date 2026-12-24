import Foundation

/// What the phone says of a reminder: its times in his clock, never the model's words.
extension LaterWords {
    /// "at 12:30", "tomorrow at 9:00", "Monday at 9:00", "5 Jan at 9:00".
    public static func moment(
        _ date: Date, now: Date, calendar: Calendar = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent
    ) -> String {
        let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
        let time = "at \(date.formatted(style.hour().minute()))"
        let days =
            calendar.dateComponents(
                [.day], from: calendar.startOfDay(for: now), to: calendar.startOfDay(for: date)
            ).day ?? 0
        switch days {
        case 0: return time
        case 1: return "tomorrow \(time)"
        case 2..<7: return "\(date.formatted(style.weekday(.wide))) \(time)"
        default: return "\(date.formatted(style.day().month(.abbreviated))) \(time)"
        }
    }
}

extension ThreadWireEntry.Reminder {
    /// The line under its title, for how it stands.
    public func rowLine(
        now: Date, calendar: Calendar = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent
    ) -> String? {
        func moment(_ date: Date) -> String {
            LaterWords.moment(date, now: now, calendar: calendar, locale: locale)
        }
        switch state {
        case .waiting:
            guard late == true, let due else { return line ?? self.due.map { Self.sentence(moment($0)) } }
            return ["Late, was \(moment(due))", line].compactMap(\.self).joined(separator: " · ")
        case .done: return skipped ?? answeredAt.map { "Done \(moment($0))" } ?? "Done"
        case .later: return again.map { "Back \(moment($0))" } ?? "Later"
        case .stopped: return "Stopped"
        case .set, .over, .unknown:
            return rule(calendar: calendar, locale: locale) ?? next.map { Self.sentence(moment($0)) }
        }
    }

    /// What a repeating one does, its hours ("{09:00}") written the way his phone writes them.
    private func rule(calendar: Calendar, locale: Locale) -> String? {
        guard let parts = when?.split(separator: "{", omittingEmptySubsequences: false) else { return nil }
        // Any day in GMT: his clock may skip that hour today.
        var clock = calendar
        clock.timeZone = .gmt
        let style = Date.FormatStyle(locale: locale, calendar: clock, timeZone: .gmt).hour().minute()
        return parts.dropFirst().reduce(into: String(parts[0])) { words, part in
            let halves = part.split(separator: "}", maxSplits: 1, omittingEmptySubsequences: false)
            let time = halves[0].split(separator: ":").compactMap { Int($0) }
            guard halves.count == 2, time.count == 2,
                let hour = clock.date(
                    from: DateComponents(year: 2001, month: 1, day: 1, hour: time[0], minute: time[1]))
            else { return words += String(part) }
            words += hour.formatted(style) + String(halves[1])
        }
    }

    /// Quick changes offered while he says what to change, each sent as his words.
    public func quickChanges(
        calendar: Calendar = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent
    ) -> [String] {
        let earlier = next.flatMap { calendar.date(byAdding: .hour, value: -1, to: $0) }.map {
            let style = Date.FormatStyle(locale: locale, calendar: calendar, timeZone: calendar.timeZone)
            return "At \($0.formatted(style.hour().minute()))"
        }
        guard let when else { return [earlier, "Tomorrow instead", "Every day"].compactMap(\.self) }
        return when.hasPrefix("Every day at ")
            ? [earlier, "Not on weekends", "Every other day"].compactMap(\.self) : [earlier].compactMap(\.self)
    }

    private static func sentence(_ words: String) -> String { words.prefix(1).uppercased() + words.dropFirst() }
}

/// A moment Later offers: three likely ones, then his own.
public struct ReminderMoment: Equatable, Identifiable, Sendable {
    public let title: String
    public let at: Date
    public var id: Date { at }

    private static let soonest: TimeInterval = 90 * 60
    private static let times: [(hour: Int, minute: Int, part: String?)] = [
        (9, 0, "morning"), (12, 30, nil), (19, 0, "evening"),
    ]

    /// In an hour, then the next two of morning, lunch and evening that are further away.
    public static func offered(
        now: Date, calendar: Calendar = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent
    ) -> [Self] {
        let ahead: [Self] = [0, 1].flatMap { days -> [Self] in
            guard let day = calendar.date(byAdding: .day, value: days, to: now) else { return [] }
            return times.compactMap { time -> Self? in
                guard let at = calendar.date(bySettingHour: time.hour, minute: time.minute, second: 0, of: day),
                    at.timeIntervalSince(now) > soonest
                else { return nil }
                let moment = LaterWords.moment(at, now: now, calendar: calendar, locale: locale)
                let title = time.part.map { "\(days == 0 ? "This" : "Tomorrow") \($0)" }
                return Self(title: title ?? moment.prefix(1).uppercased() + moment.dropFirst(), at: at)
            }
        }
        return [Self(title: "In an hour", at: now + 3600)] + ahead.prefix(2)
    }
}

extension [ThreadWireEntry.Reminder] {
    /// What stands over several rings drawn together: "Two left from this morning." None once some are only put off.
    public func waitingLine(
        now: Date, calendar: Calendar = .autoupdatingCurrent, locale: Locale = .autoupdatingCurrent
    ) -> String? {
        let waiting = filter { $0.state == .waiting }
        guard !waiting.isEmpty else { return allSatisfy { $0.state == .done } ? "All done." : nil }
        let spelled = NumberFormatter()
        spelled.numberStyle = .spellOut
        spelled.locale = Locale(identifier: "en")
        let count = spelled.string(from: NSNumber(value: waiting.count)) ?? "\(waiting.count)"
        let parts = Set(
            waiting.compactMap(\.due).map { due -> String in
                guard calendar.isDate(due, inSameDayAs: now) else { return "earlier" }
                switch calendar.component(.hour, from: due) {
                case ..<12: return "this morning"
                case ..<18: return "this afternoon"
                default: return "this evening"
                }
            })
        let from = parts.contains("earlier") ? "earlier" : parts.count == 1 ? parts.first ?? "today" : "today"
        return "\(count.prefix(1).uppercased() + count.dropFirst()) left from \(from)."
    }
}
