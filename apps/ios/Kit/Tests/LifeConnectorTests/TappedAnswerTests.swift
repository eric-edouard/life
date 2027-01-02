@testable import LifeCache
@testable import LifeNotifications
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import UserNotifications
import Wire

// A question's answer tapped on its notification: queued with no read, marked, and the notification says what is true.
// Made-up words.

private func asking(_ answers: [String], several: Bool = false) -> String {
    let rows = answers.map { #"{"answer":"\#($0)"}"# }.joined(separator: ",")
    let item = #"{"name":"Day","question":"Which day?","several":\#(several),"answers":[\#(rows)]}"#
    return "Both slots are free.\n\n```life:question\n{\"questions\":[\(item)]}\n```"
}

/// Entry 4's answer as the service extension keeps it on its notification.
private func request(_ answer: String) throws -> UNNotificationRequest {
    let entry: [String: Any] = [
        "kind": "entry", "id": 4, "at": "2026-12-16T10:00:00Z", "words": "Book the bike shop", "answer": answer,
        "answeredAt": "2026-12-16T10:00:05Z", "error": NSNull(), "follows": NSNull(), "handed": [Any](),
        "reactions": [Any](), "refs": [Any](),
    ]
    let page = try JSONSerialization.data(withJSONObject: ["matchedEntryId": 4, "items": [entry]])
    let read = try ThreadRead.parsed(try #require(String(bytes: page, encoding: .utf8)))
    let shown = try #require(ThreadNotification.of(kind: "thread.answered", read: read))
    let content = UNMutableNotificationContent()
    (content.title, content.body) = (shown.title, shown.body)
    content.userInfo = [
        "kind": "thread.answered", "pushId": "0123456789abcdef", ThreadNotification.entryIdKey: shown.entryId,
        OwnerRequestNotification.lifeKey: lifeA.absoluteString, OwnerRequestNotification.pairingKey: "one",
    ]
    content.userInfo[ThreadNotification.answerKey] = shown.answer
    content.userInfo[ThreadNotification.askTitleKey] = shown.askTitle
    return UNNotificationRequest(identifier: "note-1", content: content, trigger: nil)
}

private let both = asking(["Friday", "Saturday"])
private let route = NotificationRoute.thread(
    pushId: "0123456789abcdef", entryId: 4, life: lifeA.absoluteString, client: "one")
private let paired = PairedLife(origin: lifeA, clientID: "one", generation: 1)
private let key = "00000000-0000-4000-8000-000000000004"
private let received = #"{"kind":"status","state":"received"}"#
private let booked = #"{"kind":"reply","entry":6,"text":"Booked.","refs":[],"acts":[]}"#
private let closed = #"{"kind":"error","what":"That question is closed.","code":"question_closed"}"#

/// What the notification was told, in order.
@MainActor private final class Said {
    var standings: [ThreadNotification.Standing] = []
    var isDone = false
}

@MainActor private func listening(_ thread: LifeThread) -> Said {
    let said = Said()
    thread.sayOfTappedAnswer = { _, standing in said.standings.append(standing) }
    return said
}

@MainActor private func tap(_ words: String, on thread: LifeThread, as life: PairedLife = paired) async throws -> Bool {
    let tapped = try #require(
        ThreadNotification.TappedAnswer(ThreadNotification.answerPrefix + words, on: try request(both)))
    return await thread.actOnNotification(.answer(tapped), route: route, paired: life)
}

private func cache() -> (ReadCache, URL) {
    let directory = FileManager.default.temporaryDirectory.appending(path: "tapped-\(UUID())")
    return (ReadCache(directory: directory), directory)
}

@Test func aQuestionsAnswersAreItsButtonsAndTheBannerAsksIt() throws {
    for answers in [["Friday", "Saturday"], ["Friday", "Saturday", "Sunday"], ["Mon", "Tue", "Wed", "Thu"]] {
        let note = try request(asking(answers))
        #expect(note.content.body == "Which day?")
        let buttons = try #require(ThreadNotification.expandedActions(userInfo: note.content.userInfo))
        let reply = answers.count < 4 ? [ThreadNotification.reply] : []
        #expect(buttons.map(\.identifier) == answers.map { ThreadNotification.answerPrefix + $0 } + reply)
    }
    // Several picks are answered in Life: the category's Reply stays, and no tap asks anything.
    let several = try request(asking(["Tape", "Boxes"], several: true))
    #expect(ThreadNotification.expandedActions(userInfo: several.content.userInfo) == nil)
    #expect(ThreadNotification.TappedAnswer(ThreadNotification.answerPrefix + "Tape", on: several) == nil)
    // Words that are none of its answers ask nothing.
    #expect(ThreadNotification.TappedAnswer(ThreadNotification.answerPrefix + "Monday", on: try request(both)) == nil)
}

@Test func aLongAnswerKeepsItsButtons() throws {
    let long = Array(repeating: "A word or two. ", count: 900).joined() + "\n\n" + both
    let note = try request(long)
    #expect(ThreadNotification.expandedActions(userInfo: note.content.userInfo)?.count == 3)
}

/// Two taps make one ask, with no read before it, under the chat's title and key, marked.
@MainActor @Test func aTappedAnswerIsQueuedWithNoReadAsTheChatWouldAskIt() async throws {
    let life = FakeLife()
    life.asked = { _ in booked }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(try await tap("Friday", on: thread))
    #expect(life.conversationCalls.withLock { $0.isEmpty })
    #expect(life.askedKeys.withLock { $0 } == [key])
    let sent = try #require(life.askedRequests.withLock { $0.first })
    #expect(sent.words == "Friday" && sent.fromNotification == true && sent.tap == nil)
    #expect(
        sent.screen?.title == "Reply to #4 · Ask: Book the bike shop · Life: Both slots are free.")
    // A stored answer with no `received` line counts, and the second tap finds it there.
    #expect(said.standings == [.received, .received])
}

@MainActor @Test func aTapFromAnotherPairingAsksNothing() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    let other = PairedLife(origin: lifeA, clientID: "two", generation: 1)
    #expect(try await !tap("Friday", on: thread, as: other))
    #expect(thread.entries.isEmpty && life.askedRequests.withLock { $0.isEmpty })
}

/// The background time lasts until Life has the words, not until they are queued.
@MainActor @Test func aTapReturnsOnlyAfterLifeHasTheWords() async throws {
    let life = FakeLife()
    let (hears, hear) = AsyncStream.makeStream(of: Void.self)
    let (ends, end) = AsyncStream.makeStream(of: Void.self)
    life.asked = { progress in
        for await _ in hears { break }
        progress(Data(received.utf8))
        for await _ in ends { break }
        return booked
    }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    let tapping = Task {
        _ = try await tap("Friday", on: thread)
        said.isDone = true
    }
    try await until { life.askedRequests.withLock { $0.count } == 1 }
    #expect(!said.isDone && said.standings.isEmpty)
    hear.yield()
    try await until { said.isDone }
    // The answer itself is still on its way.
    #expect(said.standings == [.received])
    end.yield()
    try await tapping.value
    try await until { thread.entries.last?.phase == .answered }
    #expect(said.standings == [.received])
}

@MainActor @Test func aLifeTooSlowSaysNotSentYet() async throws {
    let life = FakeLife()
    let (ends, end) = AsyncStream.makeStream(of: Void.self)
    life.asked = { _ in
        for await _ in ends { break }
        return booked
    }
    let thread = LifeThread(api: life)
    thread.tappedLimit = .milliseconds(20)
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(said.standings == [.notSent])
    end.yield()
    try await until { said.standings == [.notSent, .received] }
}

/// "Not sent yet" stays on his screen until a later attempt, after a relaunch too, says otherwise.
@MainActor @Test(arguments: [(booked, ThreadNotification.Standing.received), (closed, .closed)])
func aLaterAttemptReplacesNotSentYet(answer: String, standing: ThreadNotification.Standing) async throws {
    let (kept, directory) = cache()
    defer { try? FileManager.default.removeItem(at: directory) }
    let down = FakeLife()
    down.asked = { _ in throw MCPError.offline }
    let first = LifeThread(api: down, cache: kept)
    let saidFirst = listening(first)
    #expect(try await tap("Friday", on: first))
    #expect(saidFirst.standings == [.notSent])

    // On disk before the tap returned: no `savesWritten` here.
    let up = FakeLife()
    up.asked = { _ in answer }
    let relaunched = LifeThread(api: up, cache: kept)
    let said = listening(relaunched)
    await relaunched.sendWaiting(screen: MainSessionScreen())
    #expect(up.askedKeys.withLock { $0 } == [key])
    #expect(up.askedRequests.withLock { $0.first?.fromNotification } == true)
    #expect(said.standings == [standing])
    // A refusal leaves nothing queued, or the chat would show the question answered by words Life never took.
    #expect(relaunched.entries.map(\.words) == (standing == .closed ? [] : ["Friday"]))
}

/// Only `question_closed` drops the ask. Asked again in the chat it is a later reply, never marked.
@MainActor @Test func anotherErrorNeverDropsTheAsk() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"error","what":"No AI account."}"# }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(said.standings == [.failed])
    let row = try #require(thread.entries.last)
    #expect(row.phase == .failed && row.words == "Friday")
    life.asked = { _ in booked }
    thread.askAgain(row.id, screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .answered }
    let again = try #require(life.askedRequests.withLock { $0.last })
    #expect(life.askedKeys.withLock { $0.last } == "00000000-0001-4000-8000-000000000004")
    #expect(again.fromNotification == nil)
}

/// Asked again while its failed notification is still being replaced, it goes at once, and once (review of #6098).
@MainActor @Test func askedAgainWhileItsNotificationIsReplacedItGoesOnce() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"error","what":"No AI account."}"# }
    let thread = LifeThread(api: life)
    let (replaced, finish) = AsyncStream.makeStream(of: Void.self)
    thread.sayOfTappedAnswer = { _, _ in for await _ in replaced {} }
    let tapped = Task { try await tap("Friday", on: thread) }
    try await until { thread.entries.last?.phase == .failed }
    life.asked = { _ in booked }
    thread.askAgain(try #require(thread.entries.last).id, screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .answered }
    finish.finish()
    _ = try await tapped.value
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(life.askedKeys.withLock { $0.count } == 2)
}

@MainActor @Test func aTapJoinsTheSameAnswerWaitingAndNeverReplacesAnother() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    thread.ask("Friday", screen: MainSessionScreen(), key: key)
    try await until { thread.entries.last?.phase == .waiting }

    #expect(try await tap("Saturday", on: thread))
    #expect(said.standings == [.alreadyAnswered])
    #expect(thread.entries.map(\.words) == ["Friday"])

    life.asked = { _ in booked }
    #expect(try await tap("Friday", on: thread))
    #expect(said.standings == [.alreadyAnswered, .received])
    #expect(thread.entries.map(\.words) == ["Friday"])
    #expect(life.askedRequests.withLock { $0.last?.fromNotification } == true)
}

/// A read can show the ask before any retry: Life has it.
@MainActor @Test func aReadThatHoldsATappedAnswerSaysLifeHasIt() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    var record = try wireEntry(6, words: "Friday", answer: "Booked.")
    record.askKey = key
    thread.adopt([record])
    try await until { said.standings == [.notSent, .received] }
}

/// A failed ask has an entry too: it is sent again, and a replayed failure never reads as had.
@MainActor @Test(arguments: [false, true])
func aTapOnAFailedAnswerSendsItAgain(replaysTheFailure: Bool) async throws {
    let failed = #"{"kind":"error","entry":6,"what":"No AI account."}"#
    let life = FakeLife()
    life.asked = { _ in failed }
    let thread = LifeThread(api: life)
    thread.ask("Friday", screen: MainSessionScreen(), key: key)
    try await until { thread.entries.last?.phase == .failed }
    let said = listening(thread)
    life.asked = { progress in
        progress(Data(received.utf8))
        return replaysTheFailure ? failed : booked
    }
    #expect(try await tap("Friday", on: thread))
    try await until { said.standings == (replaysTheFailure ? [.received, .failed] : [.received]) }
    #expect(life.askedKeys.withLock { $0 } == [key, key])
}

/// A record that only failed, with no row of this phone's, goes again too.
@MainActor @Test func aTapOverAFailedRecordSendsItAgain() async throws {
    let life = FakeLife()
    life.asked = { _ in booked }
    let thread = LifeThread(api: life)
    var record = try wireEntry(6, words: "Friday", error: "No AI account.")
    record.askKey = key
    thread.adopt([record])
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(life.askedKeys.withLock { $0 } == [key])
    #expect(said.standings == [.received])
}

private let failed = #"{"kind":"error","entry":6,"what":"No AI account."}"#

/// Tapped on another phone after the turn failed, with nothing read here: Life replays the failure.
@MainActor @Test func aTapOnAnAnswerThatFailedElsewhereSaysSo() async throws {
    let life = FakeLife()
    life.asked = { _ in failed }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(said.standings == [.failed])
    let tapped = try #require(
        ThreadNotification.TappedAnswer(ThreadNotification.answerPrefix + "Friday", on: try request(both)))
    #expect(tapped.said(.failed)?.title == "Life couldn’t finish this")
}

/// Asked in the chat, then out of reach with an entry already, while the turn failed on the computer: the old row proves
/// nothing, so the tap asks.
@MainActor @Test func aTapOverARowLeftSendingAsksAndSaysItFailed() async throws {
    let life = FakeLife()
    life.asked = { progress in
        progress(Data(#"{"kind":"thinking","entry":6}"#.utf8))
        // Offline once Life has heard: the row waits for the network, with no retry timer to race the tap.
        throw MCPError.offline
    }
    let thread = LifeThread(api: life)
    thread.ask("Friday", screen: MainSessionScreen(), key: key)
    try await until { thread.live.values.first?.stage == .offline }
    #expect(thread.entries.last?.phase == .sending && thread.entries.last?.entry == 6)
    life.asked = { _ in failed }
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(said.standings == [.failed])
    #expect(life.askedKeys.withLock { $0.filter { $0 == key }.count } == 2)
}

/// The chat's own ask is on its way when he taps the same answer: the notification still hears how that call ends.
@MainActor
@Test(arguments: [
    (failed, [ThreadNotification.Standing.received, .failed]), (booked, [.received]),
])
func aTapOverTheChatsAskInFlightHearsHowItEnds(end: String, standings: [ThreadNotification.Standing]) async throws {
    let life = FakeLife()
    let (ends, finish) = AsyncStream.makeStream(of: String.self)
    life.asked = { progress in
        progress(Data(received.utf8))
        for await line in ends { return line }
        throw MCPError.cancelled
    }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    thread.ask("Friday", screen: MainSessionScreen(), key: key)
    try await until { thread.live.values.first?.stage == .received }
    #expect(try await tap("Friday", on: thread))
    finish.yield(end)
    try await until { thread.live.isEmpty && said.standings.count == standings.count }
    #expect(said.standings == standings)
    #expect(thread.entries.last?.phase == (end == booked ? .answered : .failed))
    #expect(thread.entries.last?.tapped == nil)
    #expect(life.askedRequests.withLock { $0.count } == 1)
}

/// The stream drops and a read is what tells it failed: the notification hears that too, whatever it last said.
@MainActor
@Test(arguments: [
    (false, [ThreadNotification.Standing.notSent, .failed]), (true, [.received, .failed]),
])
func aTappedAnswerAReadFindsFailedSaysSo(isHeard: Bool, standings: [ThreadNotification.Standing]) async throws {
    let life = FakeLife()
    life.asked = { progress in
        if isHeard { progress(Data(received.utf8)) }
        throw MCPError.streamDropped
    }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    let json =
        #"{"id":6,"at":"2026-12-16T10:01:00Z","words":"Friday","error":"No AI account.","handed":[],"refs":[],"reactions":[]}"#
    var ended = try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(json.utf8))
    ended.askKey = key
    thread.refreshConversation = { [weak thread] in thread?.adopt([ended]) }
    try await until { thread.live.isEmpty && said.standings.count == standings.count }
    thread.adopt([ended])
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(said.standings == standings)
    #expect(life.askedRequests.withLock { $0.count } == 1)
}

/// Stopped while its send is on the way: the notification goes, never "Open Life to send it".
@MainActor @Test func aTappedAnswerStoppedDuringItsSendIsRemoved() async throws {
    let life = FakeLife()
    let (ends, end) = AsyncStream.makeStream(of: Void.self)
    life.asked = { _ in
        for await _ in ends { break }
        throw MCPError.cancelled
    }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    let tapping = Task { _ = try await tap("Friday", on: thread) }
    try await until { life.askedRequests.withLock { $0.count } == 1 }
    life.asked = { _ in #"{"done":true}"# }
    await thread.stop()
    end.finish()
    try await tapping.value
    try await until { said.standings == [.stopped] }
}

private final class Shelf: DeliveredNotifications {
    var added: [UNNotificationRequest] = []
    var removed: [String] = []
    func add(_ request: UNNotificationRequest, withCompletionHandler done: (@Sendable ((any Error)?) -> Void)?) {
        added.append(request)
        done?(nil)
    }
    func removeDeliveredNotifications(withIdentifiers identifiers: [String]) { removed += identifiers }
}

@MainActor @Test func aStoppedTapsNotificationIsRemovedAndAnotherStandingReplacesIt() async throws {
    let tapped = try #require(
        ThreadNotification.TappedAnswer(ThreadNotification.answerPrefix + "Friday", on: try request(both)))
    let shelf = Shelf()
    await tapped.replace(on: shelf, as: .stopped, marking: [:])
    #expect(shelf.removed == ["note-1"] && shelf.added.isEmpty)
    await tapped.replace(on: shelf, as: .failed, marking: [:])
    #expect(shelf.added.map(\.identifier) == ["note-1"])
    #expect(shelf.added.first?.content.body == "Open Life to see it.")
}

@MainActor @Test func aTapAfterHeChangedHisAnswerSaysSo() async throws {
    let life = FakeLife()
    life.asked = { _ in booked }
    let thread = LifeThread(api: life)
    var first = try wireEntry(5, words: "Friday", answer: "Booked.")
    first.askKey = key
    var changed = try wireEntry(6, words: "Saturday", answer: "Moved.")
    changed.askKey = "00000000-0001-4000-8000-000000000004"
    thread.adopt([first, changed])
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(said.standings == [.alreadyAnswered])
    #expect(life.askedRequests.withLock { $0.isEmpty })
}

/// An answer that never reached Life, stopped or failed, doesn't block another.
@MainActor @Test(arguments: [false, true])
func anAnswerLifeNeverHadDoesNotBlockHisNewOne(isStopped: Bool) async throws {
    let life = FakeLife()
    life.asked = { _ in
        if isStopped { throw MCPError.offline }
        return #"{"kind":"error","what":"No AI account."}"#
    }
    let thread = LifeThread(api: life)
    thread.ask("Saturday", screen: MainSessionScreen(), key: key)
    try await until { thread.entries.last?.phase == (isStopped ? .waiting : .failed) }
    if isStopped { thread.drop(waiting: try #require(thread.entries.last).id) }
    life.asked = { _ in booked }
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(said.standings == [.received])
    #expect(thread.entries.map(\.words) == ["Friday"])
}

/// Queued behind a turn: Life has said `received`, with no entry yet.
@MainActor @Test func aTapOnAnAnswerLifeIsHoldingSaysItHasIt() async throws {
    let life = FakeLife()
    let (ends, end) = AsyncStream.makeStream(of: Void.self)
    life.asked = { progress in
        progress(Data(received.utf8))
        for await _ in ends { break }
        return booked
    }
    let thread = LifeThread(api: life)
    let asked = try #require(thread.ask("Friday", screen: MainSessionScreen(), key: key))
    try await until { (thread.live[asked]?.lineCount ?? 0) > 0 }
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    #expect(said.standings == [.received])
    end.yield()
}

/// He stops it before Life has it: the notification goes, never "Open Life to send it".
@MainActor @Test func aTappedAnswerHeStopsLeavesNoNotification() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life)
    let said = listening(thread)
    #expect(try await tap("Friday", on: thread))
    thread.drop(waiting: try #require(thread.entries.last).id)
    try await until { said.standings == [.notSent, .stopped] }
    let tapped = try #require(
        ThreadNotification.TappedAnswer(ThreadNotification.answerPrefix + "Friday", on: try request(both)))
    #expect(tapped.said(.stopped) == nil)
}

@Test func theReplacementOpensTheExchangeAndGoesWithIt() throws {
    let tapped = try #require(
        ThreadNotification.TappedAnswer(ThreadNotification.answerPrefix + "Friday", on: try request(both)))
    let said = [ThreadNotification.Standing.received, .notSent, .closed].compactMap(tapped.said)
    #expect(said.map(\.title) == ["Life has your answer", "Not sent yet", "That question is closed"])
    #expect(said.map(\.body) == ["Friday", "Open Life to send it.", "Open Life to see it."])
    #expect(ThreadNotification.shows(anyOf: [4], in: tapped.userInfo))
    #expect(NotificationRoute.isTaken(tapped.userInfo, by: ["0123456789abcdef"], isResult: true))
}

private let cards: [(extra: String, options: String)] = [
    ("", #"{"id":"a","label":"Tuesday"},{"id":"b","label":"Thursday"}"#),
    ("", #"{"id":"a","label":"Tuesday"},{"id":"b","label":"Thursday"},{"id":"c","label":"Friday"}"#),
    (
        "",
        #"{"id":"a","label":"Lakeside"},{"id":"b","label":"Old town"},{"id":"c","label":"Station"},{"id":"d","label":"None"}"#
    ),
    (
        #","doneSeenBy":"payment""#,
        #"{"id":"a","label":"Pay by card"},{"id":"b","label":"I’ve paid","looks":true},{"id":"c","label":"Not yet","role":"later"}"#
    ),
    (#","multiSelect":true"#, #"{"id":"a","label":"Tape"},{"id":"b","label":"Boxes"}"#),
]

/// No choice is missing in silence: every option, his own words and Later is a button or named under the card.
@Test(arguments: cards.indices)
func everyChoiceIsAButtonOrNamed(at: Int) throws {
    let json = requestForOwnerJSON(pushId: "0123456789abcdef", extra: cards[at].extra)
        .replacingOccurrences(of: #""options":[]"#, with: #""options":[\#(cards[at].options)]"#)
    let card = try #require(OwnerRequestNotification.decodeRequestForOwner(json))
    let buttons = OwnerRequestNotification.actions(card).map(\.identifier)
    let line = OwnerRequestNotification.onlyInLife(card) ?? ""
    #expect(buttons.count <= 4)
    if card.isMultiSelect {
        #expect(line == "Pick several in Life")
        return
    }
    for option in card.options where !option.isPutOff {
        #expect(buttons.contains("option:\(option.id)") || line.contains(option.label))
    }
    #expect(buttons.contains(OwnerRequestNotification.reply) || line.contains("your own words"))
    #expect(buttons.contains(OwnerRequestNotification.later) || line.contains("later"))
}

@Test func fourOptionsAreFourButtonsAndTheLineNamesTheRest() throws {
    let json = requestForOwnerJSON(pushId: "0123456789abcdef")
        .replacingOccurrences(of: #""options":[]"#, with: #""options":[\#(cards[2].options)]"#)
    let card = try #require(OwnerRequestNotification.decodeRequestForOwner(json))
    #expect(OwnerRequestNotification.actions(card).map(\.title) == ["Lakeside", "Old town", "Station", "None"])
    #expect(OwnerRequestNotification.onlyInLife(card) == "In Life: your own words, or later")
}
