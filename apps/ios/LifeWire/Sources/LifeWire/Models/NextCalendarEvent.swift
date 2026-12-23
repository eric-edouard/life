import Foundation

/// The next event of the calendar Life is given (`read_next_calendar_event`): the first to start in the next 24 hours,
/// never one under way, all-day or declined.
public struct NextCalendarEvent: Decodable, Sendable, Equatable, ParsedRead {
    public struct Event: Decodable, Sendable, Equatable {
        public let title: String
        public let startsAt: Date
        public let endsAt: Date
        /// What the event says: a place, or a link.
        public let location: String?
    }

    /// Nil when none is coming, or no calendar is connected.
    public let event: Event?

    public init(event: Event?) { self.event = event }
}
