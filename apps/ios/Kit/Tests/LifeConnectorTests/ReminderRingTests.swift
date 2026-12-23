import Foundation
import LifeWire
import Synchronization
import Testing
import Wire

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
    let page = try ring(50, 3, revision: 2)
    thread.adopt(page)
    let shown = try #require(thread.entries.first?.reminder)
    func route(_ client: String) -> NotificationRoute {
        .thread(pushId: "0123456789abcdef", entryId: 50, life: lifeA.absoluteString, client: client)
    }
    let done = ReminderAnswer(.done, to: shown)
    let doneAt = stamp("answeredAt", start)
    let answered = try kept("done", 3, revision: 2, more: doneAt)
    api.reminderReplies.withLock { $0 = [ReminderAnswered(done: true, reminder: answered)] }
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
    #expect(thread.nextRedraw(calendar: gmt()) == end)
    clock.set(end)
    thread.drawAgain()
    #expect(thread.entries.isEmpty)
}

/// Regression case `reminder-row-said-yesterdays-tomorrow`: nothing drew the thread again at midnight.
@MainActor @Test internal func aNewDayDrawsTheRowsAgain() throws {
    let clock = TestClock(start)
    let thread = LifeThread(api: FakeLife()) { clock.now }
    thread.adopt(try ring(50, 1, state: "done", more: stamp("answeredAt", start)))
    let midnight = try #require(thread.nextRedraw(calendar: gmt()))
    #expect(gmt().startOfDay(for: midnight) == midnight)
    #expect(midnight > start && midnight.timeIntervalSince(start) <= 86_400)
    clock.set(midnight)
    #expect(thread.nextRedraw(calendar: gmt()) == midnight + 86_400)
}

/// Regression case `reminder-over-row-stayed-in-its-answer`: only a ring's own entry left at its end.
@MainActor @Test internal func aWaitingRowLeavesItsAnswerAtItsEnd() throws {
    let clock = TestClock(start)
    let end = start + 600
    let thread = LifeThread(api: FakeLife()) { clock.now }
    let until = stamp("until", end)
    let repeats = until + stamp("next", start + 86_400) + #","when":"Every day at {09:00}""#
    thread.adopt(
        try answer(
            50, [("rem_a1", "waiting", 1), ("rem_b2", "waiting", 1)], more: ["rem_a1": until, "rem_b2": repeats]))
    #expect(thread.entries.first?.reminders?.map(\.state) == [.waiting, .waiting])
    #expect(thread.nextRedraw(calendar: gmt()) == end)
    clock.set(end)
    thread.drawAgain()
    // One that repeats waits for its next time.
    #expect(thread.entries.first?.reminders?.map(\.id) == ["rem_b2"])
    #expect(thread.entries.first?.reminders?.map(\.state) == [.set])
}

// MARK: - What a row says

private func gmt() -> Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
}
private let british = Locale(identifier: "en_GB")
/// Monday 21 September 2026 at 08:15.
private let monday = Date(timeIntervalSince1970: 1_789_978_500)
private func stamp(_ key: String, _ date: Date) -> String { #","\#(key)":"\#(date.ISO8601Format())""# }

private func reminder(_ state: String, _ more: String) throws -> ThreadWireEntry.Reminder {
    try #require(try ring(50, 1, state: state, more: more).first?.reminder)
}

@Test internal func aRowSaysHowItStandsWithItsDay() throws {
    func line(_ state: String, _ more: String) throws -> String? {
        try reminder(state, more).rowLine(now: monday, calendar: gmt(), locale: british)
    }
    let tomorrow = monday + 86_400
    #expect(try line("waiting", "") == "They’re by the coffee machine.")
    // Regression case `reminder-late-hidden-by-its-fact`.
    let late = stamp("due", monday - 3600) + #","late":true"#
    #expect(try line("waiting", late) == "Late, was at 07:15 · They’re by the coffee machine.")
    #expect(try line("done", stamp("answeredAt", monday)) == "Done at 08:15")
    #expect(try line("done", stamp("answeredAt", monday - 86_400)) == "Done 20 Sep at 08:15")
    #expect(try line("later", stamp("again", monday + 3600)) == "Back at 09:15")
    #expect(try line("later", stamp("again", tomorrow)) == "Back tomorrow at 08:15")
    #expect(try line("set", stamp("next", tomorrow)) == "Tomorrow at 08:15")
    #expect(try line("set", stamp("next", monday + 3 * 86_400)) == "Thursday at 08:15")
    #expect(try line("set", stamp("next", monday + 30 * 86_400)) == "21 Oct at 08:15")
    #expect(try line("set", stamp("next", tomorrow) + #","when":"Weekdays at {10:00}""#) == "Weekdays at 10:00")
    #expect(try line("stopped", "") == "Stopped")
}

/// Regression case `reminder-rule-in-another-clock-style`: the rule said 09:00 beside "Back at 12:30 PM".
@Test internal func aRulesHoursFollowThePhonesClock() throws {
    let rule = #","when":"Every day at {09:00} and {21:00}, New York time""#
    func line(_ locale: String) throws -> String? {
        try reminder("set", rule).rowLine(now: monday, calendar: gmt(), locale: Locale(identifier: locale))?
            .replacing("\u{202F}", with: " ")
    }
    #expect(try line("en_GB") == "Every day at 09:00 and 21:00, New York time")
    #expect(try line("en_US") == "Every day at 9:00 AM and 9:00 PM, New York time")
}

@Test internal func laterOffersThreeMomentsStillFarEnough() {
    func titles(_ hours: Double) -> [String] {
        ReminderMoment.offered(now: monday + hours * 3600, calendar: gmt(), locale: british).map(\.title)
    }
    // 08:15: nine is too close, and an hour is offered already.
    #expect(titles(0) == ["In an hour", "At 12:30", "This evening"])
    #expect(titles(5) == ["In an hour", "This evening", "Tomorrow morning"])
    #expect(titles(12) == ["In an hour", "Tomorrow morning", "Tomorrow at 12:30"])
}

@Test internal func theQuickChangesFitWhatItDoes() throws {
    let next = stamp("next", monday + 86_400)
    func chips(_ more: String) throws -> [String] {
        try reminder("set", next + more).quickChanges(calendar: gmt(), locale: british)
    }
    #expect(try chips("") == ["At 07:15", "Tomorrow instead", "Every day"])
    #expect(try chips(#","when":"Every day at {08:15}""#) == ["At 07:15", "Not on weekends", "Every other day"])
    #expect(try chips(#","when":"Weekdays at {08:15}""#) == ["At 07:15"])
}

@Test internal func severalWaitingSayHowManyAreLeft() throws {
    func line(_ reminders: [ThreadWireEntry.Reminder]) -> String? {
        reminders.waitingLine(now: monday + 7200, calendar: gmt(), locale: british)
    }
    let waiting = try reminder("waiting", stamp("due", monday))
    let older = try reminder("waiting", stamp("due", monday - 86_400))
    let (done, later) = (try reminder("done", ""), try reminder("later", ""))
    #expect(line([waiting, waiting, done]) == "Two left from this morning.")
    #expect(line([waiting, older]) == "Two left from earlier.")
    #expect(line([done, done]) == "All done.")
    #expect(line([done, later]) == nil)
}

// MARK: - Where a reminder is drawn

/// An answer naming reminders, each `(id, state, revision)`, with `more` of each by id.
private func answer(
    _ entry: Int, _ reminders: [(id: String, state: String, revision: Int)], more: [String: String] = [:]
) throws -> [ThreadWireEntry] {
    let rows = reminders.map {
        #"{"id":"\#($0.id)","revision":\#($0.revision),"ring":1,"state":"\#($0.state)","title":"Call the bank"\#(more[$0.id] ?? "")}"#
    }
    return try ThreadRead.parsed(
        """
        {"matchedEntryId":\(entry),"items":[{"kind":"entry","id":\(entry),"at":"\(start.ISO8601Format())",\
        "words":"What are my reminders?","answer":"Here they are.","answeredAt":"\(start.ISO8601Format())","error":null,\
        "follows":null,"handed":[],"reactions":[],"refs":[],"reminders":[\(rows.joined(separator: ","))]}]}
        """
    ).entries
}

@MainActor @Test internal func aReminderHasOneRowOnTheNewestAnswerNamingIt() throws {
    let thread = LifeThread(api: FakeLife()) { start }
    thread.adopt(try answer(50, [("rem_a1", "set", 1), ("rem_b2", "set", 1)]))
    thread.adopt(try answer(52, [("rem_a1", "set", 2)]))
    let rows = Dictionary(uniqueKeysWithValues: thread.entries.map { ($0.entry, $0.reminders?.map(\.id)) })
    #expect(rows == [50: ["rem_b2"], 52: ["rem_a1"]])
}

/// Life's reminder in its reply to a tap.
private func kept(
    _ state: String, _ count: Int, id: String = "rem_a1", revision: Int = 1, more: String = ""
) throws -> ThreadWireEntry.Reminder {
    try #require(try ring(50, count, id: id, state: state, revision: revision, more: more).first?.reminder)
}

private let paired = PairedLife(origin: lifeA, clientID: "one", generation: 1)

/// Regression case `reminder-old-row-kept-its-stop`: past the page a read brings, a row only ever heard "done".
@MainActor @Test internal func aRowTakesWhatLifeSaysBackHoweverOldItsAnswer() async throws {
    let api = FakeLife()
    let thread = LifeThread(api: api) { start }
    let page = try answer(50, [("rem_a1", "set", 1)])
    thread.adopt(page)
    func row() throws -> ThreadWireEntry.Reminder { try #require(thread.entries.first?.reminders?.first) }
    let replies = [
        ReminderAnswered(done: true, reminder: try kept("stopped", 1, revision: 2, more: #","undo":true"#)),
        ReminderAnswered(done: true, reminder: try kept("set", 1, revision: 3)),
        ReminderAnswered(done: false, reminder: try kept("set", 1, revision: 4)),
        ReminderAnswered(done: false, reminder: nil),
    ]
    api.reminderReplies.withLock { $0 = replies }
    #expect(await thread.answerReminder(ReminderAnswer(.stop, to: try row()), paired: paired))
    #expect(try row().state == .stopped && row().undo == true)
    // A read begun before his Stop lands after it.
    thread.adopt(page)
    #expect(try row().state == .stopped)
    #expect(await thread.answerReminder(ReminderAnswer(.undo, to: try row()), paired: paired))
    #expect(try row().state == .set)
    // Refused: it learns the revision its next tap needs, so the refusal does not repeat for ever.
    #expect(await thread.answerReminder(ReminderAnswer(.stop, to: try row()), paired: paired) == false)
    #expect(try row().revision == 4)
    // Gone from Life, it leaves.
    #expect(await thread.answerReminder(ReminderAnswer(.stop, to: try row()), paired: paired) == false)
    #expect(thread.entries.first?.reminders?.isEmpty == true)
}

@MainActor @Test internal func aTapLifeNeverHeardChangesNothing() async throws {
    let thread = LifeThread(api: FakeLife()) { start }
    thread.adopt(try ring(50, 1))
    let shown = try #require(thread.entries.first?.reminder)
    #expect(await thread.answerReminder(ReminderAnswer(.done, to: shown), paired: paired) == false)
    #expect(thread.entries.first?.reminder == shown)
}

@MainActor @Test internal func laterSendsTheMomentHePicked() async throws {
    let api = FakeLife()
    let thread = LifeThread(api: api) { start }
    thread.adopt(try ring(50, 1))
    let shown = try #require(thread.entries.first?.reminder)
    let at = start + 7200
    let later = try kept("later", 1, more: stamp("again", at) + stamp("answeredAt", start))
    api.reminderReplies.withLock { $0 = [ReminderAnswered(done: true, reminder: later)] }
    #expect(await thread.answerReminder(ReminderAnswer(.later, to: shown, at: at), paired: paired))
    #expect(api.reminderAnswers.withLock { $0 }.first?.at == at.ISO8601Format())
    #expect(thread.entries.first?.reminder?.again == at)
}

/// Regression case `reminder-stale-undo-took-back-a-newer-answer`: an Undo said nothing of the answer it saw.
@Test internal func anUndoNamesTheAnswerItSaw() throws {
    let done = try kept("done", 1, more: #","answeredAt":"2026-09-21T08:15:30.123Z""#)
    let seen = try #require(ReminderAnswer(.undo, to: done).answeredAt)
    let at = try Date(seen, strategy: Date.ISO8601FormatStyle(includingFractionalSeconds: true))
    // Life allows a millisecond.
    #expect(abs(at.timeIntervalSince(try #require(done.answeredAt))) < 0.0015)
    #expect(ReminderAnswer(.stop, to: done).answeredAt == nil)
}

/// Regression case `reminder-notification-opened-nothing`: its row had moved to a newer answer, and the tap found no entry.
@MainActor @Test internal func aRingsNotificationOpensWhereItsRowIsNow() throws {
    let thread = LifeThread(api: FakeLife()) { start }
    thread.adopt(try answer(52, [("rem_a1", "waiting", 1)]))
    let row = try #require(thread.entries.first)
    thread.adoptCachedExchange(entries: try ring(50, 1), matchedEntryId: 50, calendar: gmt())
    #expect(thread.entries.compactMap(\.entry) == [52])
    #expect(thread.scroll.jump?.target == .entry(row.id))
}

@MainActor @Test internal func ringsWithNothingSaidBetweenAreOneMessage() throws {
    let thread = LifeThread(api: FakeLife()) { start }
    thread.adopt(try ring(50, 1, id: "rem_a1"))
    thread.adopt(try ring(51, 1, id: "rem_b2"))
    thread.adopt(try answer(52, []))
    thread.adopt(try ring(53, 1, id: "rem_c3"))
    let entries = thread.entries.sorted { ($0.entry ?? 0) < ($1.entry ?? 0) }
    let timeline = ThreadTimeline(entries: entries, lateReplies: { _ in [] }, calendar: gmt())
    let turns = timeline.lines.compactMap { line -> ThreadTimeline.Turn? in
        if case .turn(let turn, _, _, _) = line { turn } else { nil }
    }
    #expect(turns.map { $0.rings.compactMap(\.entry) } == [[50, 51], [], []])
    #expect(timeline.turnID(of: entries[0].id) == entries[1].id)
    #expect(timeline.turnID(of: entries[3].id) == entries[3].id)
}

@MainActor @Test internal func hisNextWordsNameTheReminderHeIsChanging() throws {
    let thread = LifeThread(api: FakeLife()) { start }
    let shown = try #require(try answer(50, [("rem_a1", "set", 1)]).first?.reminders?.first)
    thread.adopt(try ring(51, 1))
    let entry = try #require(thread.entries.first)
    thread.replyTarget = LifeThread.ReplyTarget(entry: entry, quote: "Take your vitamins")
    thread.changedReminder = LifeThread.ChangedReminder(shown, asks: .change)
    #expect(thread.replyTarget == nil)
    let screen = thread.replying(on: MainSessionScreen())
    #expect(screen.open == "rem_a1")
    #expect(screen.title == "Call the bank")
    // Another time for its Later.
    thread.changedReminder = LifeThread.ChangedReminder(shown, asks: .when)
    let later = thread.replying(on: MainSessionScreen())
    #expect(later.open == "rem_a1")
    #expect(later.title == "Later for “Call the bank”, until when")
}

@Test internal func aReminderRefIsNoCardRow() {
    #expect(CardRow.itemsRows(of: ["rem_a1"]) { _ in nil }.isEmpty)
}

/// Regression case `reminder-reply-unreadable`: its dates are text, so a saved tap said "Couldn't save it".
@Test func aTapsReplyFromLifeIsRead() throws {
    let reply = try ReminderAnswered.parsed(wireText("life/ask_life_reminder.json"))
    #expect(reply.done)
    #expect(reply.reminder?.state == .done)
    #expect(reply.reminder?.answeredAt == Date(wire: "2026-11-19T08:00:00.000Z"))
}
