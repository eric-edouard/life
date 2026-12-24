import Foundation

/// A range of the past in the setup's own words and dots.
public enum PastRange {
    /// Whole weeks from a "YYYY-MM-DD" day to now, one at least; none when it isn't a day.
    public static func weeks(since day: String, now: Date) -> Int {
        do {
            let from = try Date(day, strategy: .iso8601.year().month().day())
            return max(1, Int((now.timeIntervalSince(from) / (7 * 86_400)).rounded(.up)))
        } catch { return 0 }
    }

    /// The computer's label at the width of one of three choices.
    public static func short(_ label: String) -> String {
        label == "The last year" ? "1 year" : label.replacing("The last ", with: "")
    }

    /// What reading it takes: its time, and its price where the reading is billed.
    public static func words(hours: Double, usd: Double?) -> String {
        let time =
            hours < 1
            ? "Less than an hour of reading"
            : hours < 48
                ? "About \(Int(hours.rounded())) \(Int(hours.rounded()) == 1 ? "hour" : "hours") of reading"
                : "About \(Int((hours / 24).rounded())) days of reading"
        guard let usd, usd > 0 else { return time + "." }
        return time + (usd < 1 ? ", less than $1." : ", about $\(Int(usd.rounded(.up))).")
    }
}
