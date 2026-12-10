import Foundation

extension Calendar {
    public func atZone(_ identifier: String?) -> Calendar {
        guard let identifier, let zone = TimeZone(identifier: identifier) else { return self }
        var calendar = self
        calendar.timeZone = zone
        return calendar
    }

    public func dayOf(_ date: Date, zone: String? = nil) -> DateComponents {
        atZone(zone).dateComponents([.era, .year, .month, .day], from: date)
    }
}
