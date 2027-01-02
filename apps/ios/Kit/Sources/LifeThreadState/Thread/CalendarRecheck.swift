import LifeWire

/// When a card missing its calendar is read again: back in front, and once more if his pick is saved only after that.
public struct CalendarRecheck: Equatable, Sendable {
    private let isInFront: Bool
    /// The saved `appointmentsCalendar`.
    private let calendar: SettingValue?

    public init(isInFront: Bool, calendar: SettingValue?) { (self.isInFront, self.calendar) = (isInFront, calendar) }

    public func isDue(after last: CalendarRecheck) -> Bool { isInFront && self != last }
}
