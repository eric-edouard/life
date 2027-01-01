import Foundation
import LifeWire
import Synchronization
import Testing
import Wire

import LifeTransport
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
    // Skipped as already done: why, not when.
    let skipped = stamp("answeredAt", monday) + #","skipped":"Paid at 8:12, so I didn’t ring""#
    #expect(try line("done", skipped) == "Paid at 8:12, so I didn’t ring")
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

// This phone rings by itself (`ReminderRinger`). Made-up reminders.

private actor MadeUpCenter: RingCenter {
    private(set) var set: [String: LocalRing] = [:]
    var allowed = true
    func isAllowed() -> Bool { allowed }
    func waiting() -> [String] { Array(set.keys) }
    private(set) var added: [String] = []
    func add(_ ring: LocalRing) {
        added.append(ring.identifier)
        set[ring.identifier] = ring
    }
    /// It sounded: iOS holds it no longer.
    func sound(_ identifier: String) { set[identifier] = nil }
    private(set) var removed: [String] = []
    func remove(waiting identifiers: [String]) {
        removed += identifiers
        identifiers.forEach { set[$0] = nil }
    }
    private(set) var cleared: Set<String> = []
    func removeDelivered(reminders: Set<String>) { cleared.formUnion(reminders) }
    private(set) var clearedAll = false
    func removeDeliveredRings() { clearedAll = true }
}

private func plan() throws -> PhoneRings {
    try PhoneRings.parsed(
        """
        {"gone":[],"plan":[
          {"id":"rem_a","at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Call the bakery",
           "revision":1,"ring":0,"wall":"2026-11-19T09:00"},
          {"id":"rem_a","at":"2026-11-19T08:10:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Call the bakery",
           "revision":1,"ring":0},
          {"id":"rem_b","at":"2026-11-20T08:00:00Z","due":"2026-11-20T08:00:00Z","pushId":"p2","title":"Vitamins",
           "revision":1,"ring":0,"wall":"2026-11-20T09:00","repeat":"day"}]}
        """)
}

/// Before every time of `plan()`.
private let beforeThePlan = Date(timeIntervalSince1970: 1_795_071_600)  // 2026-11-19T07:00:00Z

private func ringer(
    _ api: FakeLife, _ center: MadeUpCenter, now: @escaping @Sendable () -> Date = { beforeThePlan }
) throws -> ReminderRinger {
    let defaults = try #require(UserDefaults(suiteName: "ringer-\(UUID().uuidString)"))
    return ReminderRinger(api: api, center: center, defaults: defaults, now: now)
}

@Test func thePhoneSetsThePlanAndSaysWhatItHolds() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    try await ringer(api, center).sync(paired: paired, pushToken: "made-up-token")
    #expect(await center.set.count == 3)
    #expect(await center.cleared.isEmpty)
    let daily = DateComponents(calendar: Calendar(identifier: .gregorian), hour: 9, minute: 0)
    #expect(await center.set["reminder.rem_b.repeat"]?.trigger == .daily(daily))
    let told = api.ringings.withLock { $0 }
    #expect(told.map(\.held?.count) == [nil, 3])
    #expect(told.last?.held?.last?.repeats == true)
    #expect(told.map(\.pushToken) == ["made-up-token", "made-up-token"])
}

/// Regression case `reminder-offline-done-was-lost`: it stands on the phone at once, and reaches Life once.
@Test func aDoneWithLifeOutOfReachStandsAndIsSentOnce() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    let ringer = try ringer(api, center)
    await ringer.sync(paired: paired)
    api.rings.withLock { $0 = nil }
    let row = try #require(
        ThreadNotification.reminder(in: await center.set["reminder.rem_a.2026-11-19T08:00:00Z"]?.userInfo ?? [:]))
    let done = ReminderAnswer(.done, to: row, due: Date(wire: "2026-11-19T08:00:00Z"))
    #expect(try await ringer.answer(done, paired: paired) == nil)
    // Its ring again in ten minutes goes too.
    #expect(await center.set.keys.sorted() == ["reminder.rem_b.repeat"])
    api.reminderReplies.withLock { $0 = [ReminderAnswered(done: true, reminder: nil)] }
    await ringer.sync(paired: paired)
    await ringer.sync(paired: paired)
    #expect(api.reminderAnswers.withLock { $0.count } == 2)
    #expect(api.reminderAnswers.withLock { $0.last } == done)
}

/// Regression case `reminder-offline-app-done-was-refused`: a tap in the app keeps the same way as a notification's.
@MainActor @Test func aDoneInTheAppWithLifeOutOfReachStandsOnItsRow() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    let thread = LifeThread(api: api) { Date() }
    let ringer = try ringer(api, center)
    thread.reminderRinger = ringer
    await ringer.sync(paired: paired)
    api.rings.withLock { $0 = nil }
    let row = try #require(
        ThreadNotification.reminder(in: await center.set["reminder.rem_a.2026-11-19T08:00:00Z"]?.userInfo ?? [:]))
    #expect(await thread.answerReminder(ReminderAnswer(.done, to: row), paired: paired))
    #expect(await center.set.keys.sorted() == ["reminder.rem_b.repeat"])
    api.reminderReplies.withLock { $0 = [ReminderAnswered(done: true, reminder: nil)] }
    await ringer.sync(paired: paired)
    #expect(api.reminderAnswers.withLock { $0.map(\.answer) } == [.done, .done])
}

/// Regression case `reminder-buddhist-phone-never-rang`: Life's year read in the phone's own calendar.
@Test func aWallTimeIsSetInTheGregorianCalendar() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    try await ringer(api, center).sync(paired: paired)
    guard case .wall(let time) = await center.set["reminder.rem_a.2026-11-19T08:00:00Z"]?.trigger else {
        Issue.record("not set by the wall")
        return
    }
    #expect(time.calendar?.identifier == .gregorian)
    #expect(time.timeZone == nil)
}

/// Regression case `reminder-resync-emptied-the-phone`: every ring was removed before the new ones were added.
@Test func aNewPlanRemovesOnlyWhatItNoLongerHolds() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    let ringer = try ringer(api, center)
    await ringer.sync(paired: paired)
    await ringer.sync(paired: paired)
    #expect(await center.removed.isEmpty)
}

/// Regression case `reminder-refused-answer-blocked-the-queue`: a refusal was kept and sent again for ever.
@Test func anAnswerLifeRefusesLeavesTheQueue() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    api.reminderRefusal.withLock { $0 = .refused("made up") }
    let ringer = try ringer(api, center)
    await ringer.sync(paired: paired)
    let row = try #require(
        ThreadNotification.reminder(in: await center.set["reminder.rem_a.2026-11-19T08:00:00Z"]?.userInfo ?? [:]))
    await #expect(throws: MCPError.self) {
        _ = try await ringer.answer(ReminderAnswer(.done, to: row), paired: paired)
    }
    await ringer.sync(paired: paired)
    #expect(api.reminderAnswers.withLock { $0.count } == 1)
}

/// Regression case `reminder-offline-later-set-nothing`: once rung, its reminder had left the plan.
@Test func aLaterOfflineForARingThatLeftThePlanIsStillSet() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    let ringer = try ringer(api, center)
    await ringer.sync(paired: paired)
    let row = try #require(
        ThreadNotification.reminder(in: await center.set["reminder.rem_a.2026-11-19T08:00:00Z"]?.userInfo ?? [:]))
    api.rings.withLock { $0 = PhoneRings(plan: []) }
    await ringer.sync(paired: paired)
    api.rings.withLock { $0 = nil }
    let at = Date.now.addingTimeInterval(3600)
    let later = ReminderAnswer(.later, to: row, at: at)
    #expect(later.answeredAt != nil)
    #expect(try await ringer.answer(later, paired: paired) == nil)
    #expect(await center.set["reminder.rem_a.\(at.ISO8601Format())"] != nil)
}

/// Regression case `reminder-revoked-phone-kept-ringing` (D1): a refusal or unreadable pairing keeps rings set;
/// only Forget clears them.
@Test func aRefusalKeepsRingsAndForgetClearsThem() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    let ringer = try ringer(api, center)
    await ringer.sync(paired: paired)
    await ringer.sync(paired: nil)
    #expect(await center.set.count == 3)
    api.ringingRefusal.withLock { $0 = .unknownPhone }
    await ringer.sync(paired: paired)
    #expect(await center.set.count == 3)
    api.ringingRefusal.withLock { $0 = .notPaired }
    await ringer.sync(paired: paired)
    #expect(await center.set.count == 3)
    await ringer.forget()
    #expect(await center.set.isEmpty)
    #expect(await center.clearedAll)
}

/// Regression case `reminder-unsent-done-lost-at-pairing-again`: it goes to the computer paired next.
@Test func anUnsentDoneOutlivesThePairing() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    let ringer = try ringer(api, center)
    await ringer.sync(paired: paired)
    let row = try #require(
        ThreadNotification.reminder(in: await center.set["reminder.rem_a.2026-11-19T08:00:00Z"]?.userInfo ?? [:]))
    api.rings.withLock { $0 = nil }
    #expect(try await ringer.answer(ReminderAnswer(.done, to: row), paired: paired) == nil)
    await ringer.forget()
    #expect(await center.set.isEmpty)
    let tried = api.reminderAnswers.withLock { $0.count }
    api.reminderReplies.withLock { $0 = [ReminderAnswered(done: true, reminder: nil)] }
    await ringer.sync(paired: paired)
    #expect(api.reminderAnswers.withLock { $0.count } == tried + 1)
}

/// Regression case `reminder-sync-removed-the-ring-due-now`: a new plan took it away a moment before it sounded.
@Test func aSyncLeavesTheRingDueNow() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    let now = Date.now.addingTimeInterval(20).ISO8601Format()
    api.rings.withLock {
        $0 = try? PhoneRings.parsed(
            """
            {"gone":[],"plan":[{"id":"rem_a","at":"\(now)","due":"\(now)","pushId":"p1","title":"Call the bakery",\
            "revision":1,"ring":0}]}
            """)
    }
    let ringer = try ringer(api, center) { Date() }
    await ringer.sync(paired: paired)
    api.rings.withLock { $0 = PhoneRings(plan: []) }
    await ringer.sync(paired: paired)
    #expect(await center.set.count == 1)
}

/// Regression case `reminder-ring-unseen-with-thread-open`: only a ring whose row is on the thread stays silent there.
@MainActor @Test internal func theThreadSaysWhetherItShowsARing() throws {
    let thread = LifeThread(api: FakeLife()) { start }
    #expect(!thread.showsRing(of: "rem_a1", since: start))
    thread.adopt(try ring(50, 1))
    #expect(thread.showsRing(of: "rem_a1", since: start))
    #expect(!thread.showsRing(of: "rem_a1", since: start + 60))
}

private func one(_ ring: String, count: Int = 0) throws -> PhoneRings {
    try PhoneRings.parsed(
        """
        {"gone":[],"plan":[{"id":"rem_a","pushId":"p1","title":"Call the bakery","revision":1,"ring":\(count),\(ring)}]}
        """)
}

/// Regression case `reminder-passed-ring-sounded-twice`: a sync landing on it set it again a second later.
@Test func aRingThatJustSoundedIsNotSetAgainAndStaysHeld() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? one(#""at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z""#) }
    let time = TestClock(beforeThePlan)
    let ringer = try ringer(api, center) { time.now }
    await ringer.sync(paired: paired)
    await center.sound("reminder.rem_a.2026-11-19T08:00:00Z")
    time.set(beforeThePlan.addingTimeInterval(3605))
    await ringer.sync(paired: paired)
    #expect(await center.added.count == 1)
    #expect(api.ringings.withLock { $0.last?.held?.count } == 1)
}

/// Regression case `reminder-minute-repeat-restarted`: each sync began its minute again.
@Test func aWaitingMinuteRepeatIsLeftAlone() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    let ringer = try ringer(api, center)
    // The computer counts a ring each minute, and moves the time with it.
    for count in 0..<3 {
        api.rings.withLock {
            $0 = try? one(
                #""at":"2026-11-19T08:0\#(count):00Z","due":"2026-11-19T08:0\#(count):00Z","repeat":"minute""#,
                count: count)
        }
        await ringer.sync(paired: paired)
    }
    #expect(await center.added == ["reminder.rem_a.repeat"])
}

/// Regression case `reminder-forgotten-computer-kept-ringing`: Forget, or a read that found the revocation first.
@MainActor @Test internal func forgettingTheComputerClearsItsRings() async throws {
    let (api, center) = (FakeLife(), MadeUpCenter())
    api.rings.withLock { $0 = try? plan() }
    let thread = LifeThread(api: api) { start }
    let ringer = try ringer(api, center)
    thread.reminderRinger = ringer
    await ringer.sync(paired: paired)
    thread.startOver()
    for _ in 0..<200 where !(await center.set.isEmpty) { try await Task.sleep(for: .milliseconds(10)) }
    #expect(await center.set.isEmpty)
    #expect(await center.clearedAll)
}

/// What the phone encodes, as the server's test parses it (`reminders.test.ts`): each had gone around the schema.
@Test func thePhoneEncodesTheSharedAsks() throws {
    let file = URL(filePath: #filePath).deletingLastPathComponent()
        .appending(path: "../../../../../apps/server/src/test-data/phone-reminder-asks.json")
    let shared = try #require(
        try JSONSerialization.jsonObject(with: Data(contentsOf: file.standardized)) as? [String: NSDictionary])
    let said = Date(timeIntervalSince1970: 1_795_075_500)  // 2026-11-19T08:05:00Z
    let due = said.addingTimeInterval(-300)
    let row = try #require(
        try ring(
            50, 1, state: "done", more: #","answeredAt":"2026-11-19T08:05:00.000Z""#
        ).first?.reminder)
    let asks: [String: MainSessionRequest] = [
        "done": .reminder(ReminderAnswer(.done, to: row, due: due)),
        "later": .reminder(
            ReminderAnswer(.later, to: row, at: said.addingTimeInterval(3600), due: due, saidAt: said)),
        "reply": .ask(
            "Make it 11", screen: MainSessionScreen(tab: "thread", title: "Reply to the reminder: Call the bakery"),
            wroteAt: said),
        "undo": .reminder(ReminderAnswer(.undo, to: row)),
    ]
    for (name, ask) in asks {
        let sent = try JSONSerialization.jsonObject(with: JSONEncoder().encode(ask)) as? NSDictionary
        #expect(sent == shared[name], "\(name)")
    }
}

private actor MadeUpAlarms: AlarmCenter {
    var allowed: Bool?
    var isUnreadable = false
    private(set) var set: [UUID: LocalRing] = [:]
    private(set) var added = 0
    private(set) var log: [String] = []
    init(allowed: Bool? = true) { self.allowed = allowed }
    func allow(_ value: Bool?) { allowed = value }
    func breakReading() { isUnreadable = true }
    func isAllowed(asking _: Bool) -> Bool? { allowed }
    private(set) var sounding: Set<UUID> = []
    func sound() { sounding = Set(set.keys) }
    func held() -> [UUID: Bool]? {
        isUnreadable ? nil : Dictionary(uniqueKeysWithValues: set.keys.map { ($0, sounding.contains($0)) })
    }
    func silence(_ ids: Set<UUID>) { sounding.subtract(ids) }
    func add(_ ring: LocalRing) -> Bool {
        added += 1
        log.append("add \(ring.identifier)")
        set[ring.alarmID] = ring
        return true
    }
    func remove(_ ids: Set<UUID>) {
        sounding.subtract(ids)
        ids.forEach { id in
            if let gone = set.removeValue(forKey: id) { log.append("remove \(gone.identifier)") }
        }
    }
}

private func alarmPlan(at: String = "2026-11-19T08:00:00Z", revision: Int = 1) throws -> PhoneRings {
    try PhoneRings.parsed(
        """
        {"gone":[],"plan":[{"id":"rem_a","at":"\(at)","due":"\(at)","pushId":"p1",\
        "title":"Catch the flight","revision":\(revision),"ring":0,"alarm":true}]}
        """)
}

private func ringer(
    _ api: FakeLife, _ center: MadeUpCenter, _ alarms: MadeUpAlarms,
    now: @escaping @Sendable () -> Date = { beforeThePlan }
) throws -> ReminderRinger {
    let defaults = try #require(UserDefaults(suiteName: "ringer-\(UUID().uuidString)"))
    return ReminderRinger(api: api, center: center, alarms: alarms, defaults: defaults, now: now)
}

/// Regression case `reminder-alarm-rang-twice`: an alarm and a notification for one ring.
@Test func anAlarmRingIsAnAlarmAndNoNotification() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    await ringer.sync(paired: paired)
    #expect(await alarms.added == 1)
    #expect(await center.set.isEmpty)
    #expect(api.ringings.withLock { $0.last?.held?.map(\.alarm) } == [true])
}

/// Regression case `reminder-alarm-refused-was-silent`: refused, it rang nowhere on the phone.
@Test func aRefusedAlarmRingsAsANotificationAndLifeIsTold() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms(allowed: false))
    api.rings.withLock { $0 = try? alarmPlan() }
    try await ringer(api, center, alarms).sync(paired: paired)
    #expect(await center.set.count == 1)
    #expect(await alarms.set.isEmpty)
    let told = api.ringings.withLock { $0.last }
    #expect(told?.isAlarmRefused == true)
    #expect(told?.held?.map(\.alarm) == [nil])
}

/// Regression case `reminder-alarm-kept-after-the-change`: moved or stopped elsewhere, the old one still woke him.
@Test func aChangedOrStoppedReminderMovesItsAlarm() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    let first = Set(await alarms.set.keys)
    api.rings.withLock { $0 = try? alarmPlan(revision: 2) }
    await ringer.sync(paired: paired)
    #expect(await alarms.set.count == 1)
    #expect(Set(await alarms.set.keys) != first)
    api.rings.withLock { $0 = PhoneRings(plan: []) }
    await ringer.sync(paired: paired)
    #expect(await alarms.set.isEmpty)
}

/// Regression case `reminder-alarm-outlived-the-pairing` (D1): a refusal keeps alarms set; only Forget cancels them.
@Test func aRefusalKeepsAlarmsAndForgetCancelsThem() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    api.ringingRefusal.withLock { $0 = .unknownPhone }
    await ringer.sync(paired: paired)
    #expect(await alarms.set.count == 1)
    api.ringingRefusal.withLock { $0 = .notPaired }
    await ringer.sync(paired: paired)
    #expect(await alarms.set.count == 1)
    await ringer.forget()
    #expect(await alarms.set.isEmpty)
}

/// Regression case `reminder-alarm-later-was-a-notification`: put off with no network, it lost its alarm.
@Test func anAlarmPutOffOfflineStaysAnAlarm() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    let row = try #require(ThreadNotification.reminder(in: await alarms.set.values.first?.userInfo ?? [:]))
    api.rings.withLock { $0 = nil }
    let at = beforeThePlan.addingTimeInterval(4200)
    let later = ReminderAnswer(.later, to: row, at: at, due: Date(wire: "2026-11-19T08:00:00Z"))
    #expect(try await ringer.answer(later, paired: paired) == nil)
    #expect(await alarms.set.values.map(\.identifier) == ["reminder.rem_a.\(at.ISO8601Format())"])
    #expect(await center.set.isEmpty)
}

/// Regression case `reminder-daily-alarm-reset-every-ring`: the ring number renamed it each day.
@Test func aDailyAlarmKeepsItsNameAcrossDays() throws {
    let day = { (date: String, ring: Int) in
        try PhoneRings.parsed(
            """
            {"gone":[],"plan":[{"id":"rem_a","at":"\(date)T08:00:00Z","due":"\(date)T08:00:00Z","pushId":"p1",\
            "title":"Wake up","revision":1,"ring":\(ring),"alarm":true,"repeat":"day","wall":"\(date)T09:00"}]}
            """
        ).plan.first.flatMap { LocalRing($0, life: "https://made-up.example", client: nil) }?.alarmID
    }
    #expect(try day("2026-11-19", 0) == day("2026-11-20", 1))
}

/// Regression case `reminder-daily-alarm-set-while-it-sounds`: iOS holds a sounding alarm, so it is not set again.
@Test func anAlarmIOSStillHoldsIsNotSetAgain() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    await alarms.sound()
    await ringer.sync(paired: paired)
    #expect(await alarms.log == ["add reminder.rem_a.2026-11-19T08:00:00Z"])
}

private func wallRing(_ wall: String, at now: String, in zone: String = "Europe/Paris") throws -> LocalRing {
    let ring = try #require(
        PhoneRings.parsed(
            """
            {"gone":[],"plan":[{"id":"rem_a","at":"2027-01-01T06:00:00Z","due":"2027-01-01T06:00:00Z","pushId":"p1",\
            "title":"Wake up","revision":1,"ring":0,"alarm":true,"wall":"\(wall)"}]}
            """
        ).plan.first)
    let zone = try #require(TimeZone(identifier: zone))
    let now = try #require(Date(wire: now))
    return try #require(LocalRing(ring, life: "l", client: nil, now: now, zone: zone))
}

/// Regression case `reminder-alarm-kept-the-old-zone`: 7:00 set in Paris rang at 1:00 in New York.
@Test func aWallAlarmFollowsHimToANewZone() throws {
    let paris = try wallRing("2026-11-20T07:00", at: "2026-11-18T12:00:00Z")
    let newYork = try wallRing("2026-11-20T07:00", at: "2026-11-18T12:00:00Z", in: "America/New_York")
    #expect(newYork.alarmID != paris.alarmID)
    #expect(paris.clockTime == nil)
    let near = try wallRing("2026-11-20T07:00", at: "2026-11-19T12:00:00Z")
    #expect(near.clockTime == DateComponents(hour: 7, minute: 0))
    #expect(near.alarmID != paris.alarmID)
}

/// Regression case `reminder-alarm-a-day-early-at-the-spring-change`: 23 and a half hours ahead, yet not the next 6:00.
@Test func aWallAlarmIsSetByTheClockOnlyWhenThatIsItsNextTime() throws {
    // Paris skips 02:00 to 03:00 on 28 March 2027, and lives 02:00 to 03:00 twice on 31 October.
    #expect(try wallRing("2027-03-28T06:00", at: "2027-03-27T04:30:00Z").clockTime == nil)
    #expect(try wallRing("2027-03-28T02:30", at: "2027-03-27T19:00:00Z").clockTime == nil)
    #expect(try wallRing("2027-10-31T06:00", at: "2027-10-30T04:30:00Z").clockTime != nil)
    #expect(try wallRing("2027-10-31T06:00", at: "2027-10-30T03:30:00Z").clockTime == nil)
}

/// Regression case `reminder-alarm-refused-offline-rang-nowhere`: the kept plan is set again, unreported.
@Test func anAlarmRefusedWithLifeOutOfReachBecomesANotification() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    let reported = api.ringings.withLock { $0.count }
    api.rings.withLock { $0 = nil }
    await alarms.allow(false)
    await ringer.sync(paired: paired)
    #expect(await alarms.set.isEmpty)
    #expect(await center.set.count == 1)
    #expect(api.ringings.withLock { $0.dropFirst(reported).allSatisfy { $0.held == nil } })
}

/// Regression case `reminder-changed-in-the-last-minute-rang-twice`.
@Test func aChangeInTheLastMinuteRingsOnce() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let soon = try #require(Date(wire: "2026-11-19T07:59:30Z"))
    let ringer = try ringer(api, center, alarms, now: { soon })
    await ringer.sync(paired: paired)
    api.rings.withLock { $0 = try? alarmPlan(revision: 2) }
    await ringer.sync(paired: paired)
    #expect(await alarms.set.count == 1)
    let ring = "reminder.rem_a.2026-11-19T08:00:00Z"
    #expect(await alarms.log == ["add \(ring)", "remove \(ring)", "add \(ring)"])
}

/// Regression case `reminder-moved-alarm-was-cancelled-first`: a failed add then left him with neither.
@Test func aMovedAlarmIsSetBeforeTheOldOneGoes() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    api.rings.withLock { $0 = try? alarmPlan(at: "2026-11-19T08:30:00Z", revision: 2) }
    await ringer.sync(paired: paired)
    #expect(
        await alarms.log.suffix(2) == [
            "add reminder.rem_a.2026-11-19T08:30:00Z", "remove reminder.rem_a.2026-11-19T08:00:00Z",
        ])
}

/// Regression case `reminder-alarm-refusal-outlived-its-cause`: allowed again, Life still called it refused.
@Test func everyContactSaysWhetherAlarmsAreAllowed() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = PhoneRings(plan: []) }
    try await ringer(api, center, alarms).sync(paired: paired)
    #expect(api.ringings.withLock { $0.map(\.isAlarmRefused) } == [false, false])
}

/// Regression case `reminder-unread-alarms-counted-as-none`: set again, one could sound twice.
@Test func unreadableAlarmsChangeNothingAndStillGoWithThePairing() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    await alarms.breakReading()
    api.rings.withLock { $0 = try? alarmPlan(revision: 2) }
    await ringer.sync(paired: paired)
    #expect(await alarms.added == 1)
    #expect(await center.set.isEmpty)
    api.ringingRefusal.withLock { $0 = .notPaired }
    await ringer.sync(paired: paired)
    #expect(await alarms.set.count == 1)
    await ringer.forget()
    #expect(await alarms.set.isEmpty)
}

private func dailyPlan() throws -> PhoneRings {
    try PhoneRings.parsed(
        """
        {"gone":[],"plan":[{"id":"rem_a","at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1",\
        "title":"Wake up","revision":1,"ring":0,"alarm":true,"repeat":"day","wall":"2026-11-19T09:00"}]}
        """)
}

/// Regression case `reminder-sync-silenced-a-sounding-alarm`: he slept on, and a push a minute later cancelled it.
@Test func aSoundingAlarmOutlastsThePlanThatDroppedItsRing() async throws {
    let later = try #require(Date(wire: "2026-11-19T08:01:30Z"))
    for next in [PhoneRings(plan: []), try alarmPlan(at: "2026-11-20T08:00:00Z")] {
        let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
        let time = TestClock(beforeThePlan)
        api.rings.withLock { $0 = try? alarmPlan() }
        let ringer = try ringer(api, center, alarms, now: { time.now })
        await ringer.sync(paired: paired)
        await alarms.sound()
        time.set(later)
        api.rings.withLock { $0 = next }
        await ringer.sync(paired: paired)
        #expect(await alarms.sounding.count == 1)
    }
}

/// Regression case `reminder-deleted-alarm-kept-sounding`.
@Test func aSoundingAlarmOfADeletedReminderGoesQuiet() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    await alarms.sound()
    api.rings.withLock { $0 = PhoneRings(plan: [], gone: ["rem_a"]) }
    await ringer.sync(paired: paired)
    #expect(await alarms.set.isEmpty)
}

/// Regression case `reminder-done-left-the-daily-alarm-sounding`.
@Test func doneSilencesASoundingDailyAlarmAndKeepsItSet() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? dailyPlan() }
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    let row = try #require(ThreadNotification.reminder(in: await alarms.set.values.first?.userInfo ?? [:]))
    await alarms.sound()
    api.rings.withLock { $0 = nil }
    _ = try await ringer.answer(ReminderAnswer(.done, to: row, due: nil), paired: paired)
    #expect(await alarms.sounding.isEmpty)
    #expect(await alarms.set.count == 1)
}

/// Regression case `reminder-unrecorded-alarm-outlived-the-pairing`: killed between setting it and writing it down.
@Test func anAlarmSetButNeverWrittenDownIsWrittenAtTheNextContact() async throws {
    let (api, center, alarms) = (FakeLife(), MadeUpCenter(), MadeUpAlarms())
    api.rings.withLock { $0 = try? alarmPlan() }
    let ring = try #require(
        alarmPlan().plan.first.flatMap {
            LocalRing($0, life: paired.origin.absoluteString, client: paired.clientID, now: beforeThePlan)
        })
    _ = await alarms.add(ring)
    let ringer = try ringer(api, center, alarms)
    await ringer.sync(paired: paired)
    await alarms.breakReading()
    api.ringingRefusal.withLock { $0 = .notPaired }
    await ringer.sync(paired: paired)
    #expect(await alarms.set.count == 1)
    await ringer.forget()
    #expect(await alarms.set.isEmpty)
}

/// The rings are set at once with what the phone has; a sound it lacked sets them again when it arrives.
@Test func aReminderPlaysItsOwnSoundElseTheOneForReminders() async throws {
    let (own, kind) = ("snd_000000000000000a", "snd_000000000000000b")
    let (api, center) = (FakeLife(), MadeUpCenter())
    let suite = "ringer-\(UUID().uuidString)"
    let defaults = try #require(UserDefaults(suiteName: suite))
    let sounds = NotificationSounds(
        directory: FileManager.default.temporaryDirectory.appending(path: "sounds-\(UUID().uuidString)"),
        suiteName: suite)
    let ringer = ReminderRinger(api: api, center: center, sounds: sounds, defaults: defaults) { beforeThePlan }
    func plan(_ sound: String) throws -> PhoneRings {
        try PhoneRings.parsed(
            """
            {"gone":[],"plan":[
              {"id":"rem_a","at":"2026-11-19T08:00:00Z","due":"2026-11-19T08:00:00Z","pushId":"p1","title":"Bakery",
               "revision":1,"ring":0\(sound)},
              {"id":"rem_m","at":"2026-11-19T07:01:00Z","due":"2026-11-19T07:01:00Z","pushId":"p2","title":"Stretch",
               "revision":1,"ring":0,"repeat":"minute"}]}
            """)
    }
    func choose(_ sound: String) { sounds.save(.record(["reminder": .string(sound)]), for: paired.target) }
    api.rings.withLock { $0 = try? plan(#","sound":"\#(own)""#) }
    choose(kind)
    await ringer.sync(paired: paired)
    #expect(await center.set.values.allSatisfy { $0.soundFile == nil })

    api.sounds.withLock { $0 = [own: Data("a".utf8), kind: Data("b".utf8)] }
    await ringer.sync(paired: paired)
    #expect(await center.set.values.first { $0.reminder == "rem_a" }?.soundFile == own + ".wav")
    #expect(await center.set["reminder.rem_m.repeat"]?.soundFile == kind + ".wav")

    // Unchanged, a minute repeat keeps its countdown; another sound sets it again.
    let before = await center.added.count { $0 == "reminder.rem_m.repeat" }
    await ringer.sync(paired: paired)
    #expect(await center.added.count { $0 == "reminder.rem_m.repeat" } == before)
    choose("default")
    await ringer.sync(paired: paired)
    #expect(await center.set["reminder.rem_m.repeat"]?.soundFile == nil)
}
