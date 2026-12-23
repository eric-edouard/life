import Foundation
import LifeWire
import Synchronization
import Testing

@testable import LifeThreadState

private final class TestClock: Sendable {
    private let time: Mutex<Date>
    init(_ now: Date) { time = Mutex(now) }
    var now: Date { time.withLock { $0 } }
    func set(_ now: Date) { time.withLock { $0 = now } }
}

private let start = Date(timeIntervalSince1970: 1_790_000_000)

private func read(
    _ entry: Int, _ ring: Int, id: String = "rem_a1", state: String = "waiting", revision: Int = 1, more: String = ""
) throws -> ThreadRead {
    try ThreadRead.parsed(
        """
        {"matchedEntryId":\(entry),"items":[{"kind":"entry","id":\(entry),"at":"\(start.ISO8601Format())","words":null,\
        "answer":"Take your vitamins\\n\\nThey’re by the coffee machine.\\n\\nLate: this was for 09:00.",\
        "answeredAt":"\(start.ISO8601Format())","error":null,"follows":null,"handed":[],"reactions":[],"refs":[],\
        "reminder":{"id":"\(id)","revision":\(revision),"ring":\(ring),"state":"\(state)",\
        "title":"Take your vitamins","line":"They’re by the coffee machine."\(more)}}]}
        """)
}

private func ring(
    _ entry: Int, _ ring: Int, id: String = "rem_a1", state: String = "waiting", revision: Int = 1, more: String = ""
) throws -> [ThreadWireEntry] {
    try read(entry, ring, id: id, state: state, revision: revision, more: more).entries
}

/// Regression case `reminder-one-ring-on-the-thread`: Life deletes the ring a new one replaces, and no page says so.
@MainActor @Test internal func theNewestRingOfAReminderTakesTheLastOnesPlace() throws {
    let thread = LifeThread(api: FakeLife()) { start }
    thread.adopt(try ring(50, 1))
    thread.adopt(try ring(52, 1, id: "rem_b2"))
    thread.adopt(try ring(53, 2))
    #expect(thread.entries.compactMap(\.entry).sorted() == [52, 53])
    // A kept notification of the older ring, adopted late, brings nothing back.
    thread.adopt(try ring(50, 1))
    #expect(thread.entries.compactMap(\.entry).sorted() == [52, 53])
}

@MainActor @Test internal func aRingThatStoppedMatteringLeavesTheThread() throws {
    let past = #","until":"\#((start - 1).ISO8601Format())""#
    let thread = LifeThread(api: FakeLife()) { start }
    thread.adopt(try ring(50, 1, more: past))
    #expect(thread.entries.isEmpty)
    // Answered in time, it stays.
    thread.adopt(try ring(50, 1, state: "done", more: past))
    #expect(thread.entries.first?.reminder?.state == .done)
}

@MainActor @Test internal func doneAnswersTheRingShownAndStandsUntilTheReminderChanges() async throws {
    let api = FakeLife()
    let thread = LifeThread(api: api) { start }
    let paired = PairedLife(origin: lifeA, clientID: "one", generation: 1)
    let page = try ring(50, 3, revision: 2)
    thread.adopt(page)
    let shown = try #require(thread.entries.first?.reminder)
    func route(_ client: String) -> NotificationRoute {
        .thread(pushId: "0123456789abcdef", entryId: 50, life: lifeA.absoluteString, client: client)
    }
    let done = ReminderAnswer(.done, to: shown)
    #expect(await thread.actOnNotification(.reminder(done), route: route("other"), paired: paired) == false)
    #expect(api.reminderAnswers.withLock { $0 }.isEmpty)
    #expect(await thread.actOnNotification(.reminder(done), route: route("one"), paired: paired))
    #expect(api.reminderAnswers.withLock { $0 } == [done])
    #expect((done.id, done.revision, done.ring) == ("rem_a1", 2, 3))
    #expect(thread.entries.first?.reminder?.state == .done)
    // A read begun before his Done lands after it.
    thread.adopt(page)
    #expect(thread.entries.first?.reminder?.state == .done)
    // “Put it back”, in words.
    thread.adopt(try ring(50, 3, revision: 3))
    #expect(thread.entries.first?.reminder?.state == .waiting)
}

@Test internal func aRingsNotificationSaysItsTitleAndKeepsTheRingItShows() throws {
    let page = try read(50, 3, revision: 2)
    let shown = try #require(ThreadNotification.of(kind: "thread.answered", read: page))
    #expect(shown.title == "Take your vitamins")
    #expect(shown.body == "They’re by the coffee machine. Late: this was for 09:00.")
    let kept = ThreadNotification.reminder(in: [ThreadNotification.reminderKey: try #require(shown.reminder)])
    #expect(kept == page.entries.first?.reminder)
    #expect(ThreadNotification.reminder(in: [:]) == nil)
}

/// Regression case `reminder-over-ring-stayed-drawn`: with no read, a ring stayed until something refreshed.
@MainActor @Test internal func aRingLeavesAtItsEndWithNoRead() throws {
    let clock = TestClock(start)
    let end = start + 600
    let thread = LifeThread(api: FakeLife()) { clock.now }
    thread.adopt(try ring(50, 1, more: #","until":"\#(end.ISO8601Format())""#))
    #expect(thread.entries.count == 1)
    #expect(thread.nextRingEnd == end)
    clock.set(end)
    thread.leaveOverRings()
    #expect(thread.entries.isEmpty)
    #expect(thread.nextRingEnd == nil)
}

@Test internal func aLaterForTomorrowSaysItsDay() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    let again = start + 86_400
    let shown = try #require(
        try ring(50, 1, state: "later", more: #","again":"\#(again.ISO8601Format())""#).first?.reminder)
    #expect(shown.laterLine(now: start, calendar: calendar).hasPrefix("Later, tomorrow "))
    #expect(shown.laterLine(now: again, calendar: calendar).hasPrefix("Later, today "))
}
