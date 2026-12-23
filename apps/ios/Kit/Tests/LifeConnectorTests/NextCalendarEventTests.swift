import Foundation
import LifeWire
import Testing
import Wire

/// What the server's tests wrote (`fixtures/wire/life/`), read as the phone reads it.
@Test func theNextEventReadsAsLifeSendsIt() throws {
    let event = try #require(try NextCalendarEvent.parsed(wireText("life/read_next_calendar_event.json")).event)
    #expect(event.title == "Piano lesson")
    #expect(event.startsAt == Date(wire: "2031-03-10T14:20:00.000Z"))
    #expect(event.endsAt == Date(wire: "2031-03-10T16:00:00.000Z"))
    #expect(event.location == "12 Example Street")
    #expect(try NextCalendarEvent.parsed(wireText("life/read_next_calendar_event_none.json")).event == nil)
}
