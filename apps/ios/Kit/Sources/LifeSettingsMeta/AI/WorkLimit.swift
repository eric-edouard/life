import Foundation
import LifeWire
import LifeNavigation

/// How one of `SettingsMap.limits` is drawn: a bar he drags, what its two ends mean, and what its number means in money.
public struct WorkLimit: Sendable, Equatable {
    /// What the least and the most of it do.
    public let low: String
    public let high: String
    /// A number small enough to draw one block for each: attempts and steps.
    public let isCounted: Bool

    private static let stopPercent = "preferences.workSpendingStopPercent"
    private static let importantTimes = "preferences.importantWorkStopTimes"

    /// Nil for a limit this app doesn't know: its bar has no words under it.
    public init?(_ key: String) {
        switch key {
        case "subscriptionReservePercent":
            (low, high, isCounted) = ("Background work too", "Your questions first", false)
        case Self.stopPercent: (low, high, isCounted) = ("One task", "The rest of your month", false)
        case Self.importantTimes: (low, high, isCounted) = ("A usual task", "An important one", true)
        case "preferences.pastMonthWakeDelayMinutes": (low, high, isCounted) = ("Limit reached", "A day later", false)
        case "preferences.callsPastSpendingStop": (low, high, isCounted) = ("Asked to wrap up", "Stopped", true)
        default: return nil
        }
    }

    /// "75%", "3 times", "1 minute", "5 steps".
    public static func words(_ value: Double, of setting: Setting) -> String {
        guard let unit = setting.unit, !unit.isBefore, unit.word != "%" else {
            return setting.words(.number(value)) ?? ""
        }
        let word = unit.word == "calls" ? "steps" : unit.word
        return "\(value.formatted()) \(value == 1 && word.hasSuffix("s") ? String(word.dropLast()) : word)"
    }

    /// How much of the bar is full, from 0 to 1.
    public static func fraction(_ value: Double, in range: ClosedRange<Double>) -> Double {
        let length = range.upperBound - range.lowerBound
        guard length > 0 else { return 0 }
        return min(1, max(0, (value - range.lowerBound) / length))
    }

    /// The number under his finger, `moved` of the bar from where he took hold of it, on the same steps as its keys.
    public static func dragged(from value: Double, by moved: Double, in range: ClosedRange<Double>) -> Double {
        let raw = value + moved * (range.upperBound - range.lowerBound)
        let isFine = range.lowerBound > 0 && range.lowerBound < 1 && raw < 1
        let size = isFine ? 0.1 : range.upperBound >= 1000 ? 15 : 1
        let steps = (raw / size).rounded()
        // Tenths as he reads them, never 0.30000000000000004.
        let next = isFine ? steps / 10 : steps * size
        return min(range.upperBound, max(range.lowerBound, next))
    }

    /// The blocks of a counted limit, and how many are full: one for each number after 0, or from its least.
    public static func blocks(_ value: Double, in range: ClosedRange<Double>) -> (full: Int, all: Int) {
        let first = max(1, Int(range.lowerBound.rounded()))
        let all = max(0, Int(range.upperBound.rounded()) - first + 1)
        return (min(all, max(0, Int(value.rounded()) - first + 1)), all)
    }

    /// What one task may cost at `value`: "$0.40 of your $20". Nil without a spending limit to take it from.
    public static func money(_ value: Double, of key: String, in view: SettingsView) -> String? {
        func amount(_ key: String) -> Double? {
            guard let setting = view.setting(key), !setting.isUnavailable else { return nil }
            return setting.value.amount ?? setting.default.amount
        }
        guard let month = amount(SettingsMap.spendingLimit), month > 0 else { return nil }
        switch key {
        case stopPercent:
            return
                "\(ModelSpending.Amount.dollars(month * value / 100).words) of your \(ModelSpending.Amount.dollars(month).short)"
        case importantTimes:
            return amount(stopPercent).map {
                "Up to \(ModelSpending.Amount.dollars(month * $0 / 100 * value).words)"
            }
        default: return nil
        }
    }
}
