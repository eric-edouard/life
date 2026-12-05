import Foundation
import Testing

@testable import LifeConnector

/// His Later asks when (4 Dec 2026): times from now where he is, and on a matter, when something changes.
@Test func laterOffersTimesFromNowAndWhenSomethingChangesOnAMatter() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "Europe/Paris"))
    let at = { (d: Int, h: Int) in
        calendar.date(from: DateComponents(year: 2026, month: 12, day: d, hour: h)) ?? .distantPast
    }
    // Friday 4 Dec, 14:00.
    let afternoon = LaterChoice.choices(now: at(4, 14), calendar: calendar, isOnMatter: true)
    #expect(
        afternoon.map(\.label) == [
            "In an hour", "This evening", "Tomorrow morning", "Next week", "When something changes",
        ])
    #expect(afternoon.map(\.until) == [at(4, 15), at(4, 18), at(5, 9), at(7, 9), nil])
    // Late, off a matter: no evening, no "when something changes".
    let late = LaterChoice.choices(now: at(4, 21), calendar: calendar, isOnMatter: false)
    #expect(late.map(\.label) == ["In an hour", "Tomorrow morning", "Next week"])
}
