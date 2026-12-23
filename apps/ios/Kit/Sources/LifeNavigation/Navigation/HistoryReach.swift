import Foundation

/// How far back Life reads, as History's bar draws it: today at its right end, ten years at its left, and the near
/// months given most of the room, where he is likely to choose.
public enum HistoryReach {
    public static let mostMonths = 120
    /// The days Life reads each night while he picked no start (`DAYS`, `memory/units/gather.ts`).
    public static let usualDays = 7
    public static let usual = "The last \(usualDays) days"
    /// The ranges one tap away.
    public static let choices: [(months: Int, title: String)] = [(3, "3 months"), (12, "1 year"), (60, "5 years")]

    /// The whole months a share of the bar stands for, one at least.
    public static func months(at share: Double) -> Int {
        let near = min(1, max(0, share))
        return max(1, Int((Double(mostMonths) * near * near).rounded()))
    }

    public static func share(of months: Int) -> Double {
        min(1, (Double(max(0, months)) / Double(mostMonths)).squareRoot())
    }

    public static func day(monthsBack months: Int, from now: Date, calendar: Calendar = .current) -> Date {
        calendar.date(byAdding: .month, value: -months, to: calendar.startOfDay(for: now)) ?? now
    }

    /// Whole months since `day`, never below none.
    public static func months(since day: Date, now: Date, calendar: Calendar = .current) -> Int {
        let months = calendar.dateComponents(
            [.month], from: calendar.startOfDay(for: day), to: calendar.startOfDay(for: now)
        ).month
        return max(0, months ?? 0)
    }

    /// A stored month ("2026-01") in words; nil for anything else.
    public static func words(month stored: String, calendar: Calendar = .current) -> String? {
        let parts = stored.split(separator: "-").compactMap { Int($0) }
        guard parts.count == 2, (1...12).contains(parts[1]) else { return nil }
        return "\(calendar.standaloneMonthSymbols[parts[1] - 1]) \(parts[0])"
    }

    /// A stored day ("2026-09-22") as its start here; nil for anything else.
    public static func day(stored: String?, calendar: Calendar = .current) -> Date? {
        let parts = (stored ?? "").split(separator: "-").compactMap { Int($0) }
        guard parts.count == 3 else { return nil }
        return calendar.date(from: DateComponents(year: parts[0], month: parts[1], day: parts[2]))
    }

    public static func words(months: Int) -> String {
        guard months > 0 else { return "Less than a month back" }
        let (years, rest) = (months / 12, months % 12)
        let inMonths = "\(rest) \(rest == 1 ? "month" : "months")"
        let inYears = "\(years) \(years == 1 ? "year" : "years")"
        return (years == 0 ? inMonths : rest == 0 ? inYears : "\(inYears), \(inMonths)") + " back"
    }
}
