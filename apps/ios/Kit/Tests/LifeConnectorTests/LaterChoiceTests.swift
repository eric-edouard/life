@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing

/// His Later asks when (4 Dec 2026): times from now where he is, and on a matter, when something changes.
@Test func laterOffersTimesFromNowAndWhenSomethingChangesOnAMatter() throws {
    var calendar: Calendar = .init(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "Europe/Paris"))
    let at = { (d: Int, h: Int) in
        calendar.date(from: DateComponents(year: 2026, month: 12, day: d, hour: h)) ?? .distantPast
    }
    // Friday 4 Dec, 14:00.
    let afternoon = LaterChoice.choices(now: at(4, 14), calendar: calendar, canWaitForChange: true)
    #expect(
        afternoon.map(\.label) == [
            "In an hour", "This evening", "Tomorrow morning", "Next week", "When something changes",
        ])
    #expect(afternoon.map(\.until) == [at(4, 15), at(4, 18), at(5, 9), at(7, 9), nil])
    // Regression case: later-at-tap. The same menu stayed open across evening and midnight.
    #expect(afternoon[0].atTap(now: at(4, 21), calendar: calendar)?.until == at(4, 22))
    #expect(afternoon[1].atTap(now: at(4, 18), calendar: calendar) == nil)
    #expect(afternoon[2].atTap(now: at(5, 1), calendar: calendar)?.until == at(6, 9))
    #expect(afternoon[3].atTap(now: at(7, 10), calendar: calendar)?.until == at(14, 9))
    // Late, off a matter: no evening, no "when something changes".
    let late = LaterChoice.choices(now: at(4, 21), calendar: calendar, canWaitForChange: false)
    #expect(late.map(\.label) == ["In an hour", "Tomorrow morning", "Next week"])
}

/// Regression case: queued-later-expired. The second deadline passes while the first answer is in flight.
@MainActor @Test internal func queuedLaterExpired() async {
    let start: Date = .init(timeIntervalSince1970: 1_800_000_000)
    let cards: ThreadRequests = .init(cache: nil)
    let deadline = start.addingTimeInterval(60)
    for request in [AnswerRequest.later("first", until: deadline), .later("expired", until: deadline), .later("auto")] {
        cards.queue(request, origin: lifeA, clientID: "client-a", at: start)
    }
    var sent: [String] = []
    let clock: () -> Date = { sent.isEmpty ? start : deadline }
    await cards.flush(origin: lifeA, clientID: "client-a", now: clock) { entry in
        sent.append(entry.request.ref)
        return .succeeded(.recorded, steps: [])
    }
    #expect(sent == ["first", "auto"])
    #expect(cards.caughtUp == ThreadRequests.Catchup(sent: 2, dropped: 1))
    #expect(cards.queued.entries.isEmpty)
}
