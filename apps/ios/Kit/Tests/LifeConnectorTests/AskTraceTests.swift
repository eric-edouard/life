@testable import LifeCache
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

// `life.ask`: one event for each ask's key, with what the phone saw of it and none of its words (2026-12-17).

private let reply = #"{"kind":"reply","entry":4,"text":"SECRET answer.","refs":[],"acts":[]}"#
private let received = #"{"kind":"status","state":"received"}"#
private let step = #"{"kind":"step","verb":"Reading","what":"SECRET card"}"#
private let words = #"{"kind":"words","text":"SECRET words"}"#

/// A clock a test moves by hand, and the events a thread told.
@MainActor
private final class Told {
    nonisolated let time = Mutex(Date(timeIntervalSince1970: 1_800_000_000))
    var events: [[String: String]] = []

    nonisolated func pass(_ seconds: TimeInterval) { time.withLock { $0 += seconds } }

    func thread(_ life: FakeLife, cache: ReadCache? = nil) -> LifeThread {
        let thread = LifeThread(api: life, cache: cache, now: { [self] in time.withLock { $0 } })
        thread.traceAsk = { [weak self] in self?.events.append($0) }
        return thread
    }
}

private func line(_ text: String) -> Data { Data(text.utf8) }

private func newCache() -> ReadCache {
    ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "trace-\(UUID())"))
}

@MainActor @Test func anAnsweredAskTellsItsTimesOnceAndNoneOfItsWords() async throws {
    let (life, told) = (FakeLife(), Told())
    let (lines, feed) = AsyncStream<String>.makeStream()
    life.asked = { progress in
        for await next in lines { progress(line(next)) }
        return reply
    }
    let thread = told.thread(life)
    thread.ask("SECRET question", screen: MainSessionScreen())
    let key = try #require(thread.entries.first?.key)
    // The clock moves again only once the thread drew the line before.
    told.pass(1)
    feed.yield(received)
    try await until { thread.live.values.first?.stage == .received }
    told.pass(1)
    feed.yield(step)
    try await until { thread.live.values.first?.step != nil }
    told.pass(1)
    feed.yield(words)
    try await until { thread.live.values.first?.words.isEmpty == false }
    told.pass(1)
    feed.finish()
    try await until { thread.entries.first?.phase == .answered }
    #expect(
        told.events == [
            [
                "key": String(key.prefix(8)), "outcome": "replied", "attempts": "1", "reconnects": "0",
                "restored": "no", "firstStatus": "1.0", "firstStep": "2.0", "firstWords": "3.0", "seconds": "4.0",
            ]
        ])
    // Life's record of the settled ask tells nothing more.
    thread.adopt([try wireEntry(4, words: "SECRET question", answer: "SECRET answer.")])
    #expect(told.events.count == 1)
}

@MainActor @Test func aReplayAfterADropKeepsTheFirstTimes() async throws {
    let (life, told) = (FakeLife(), Told())
    life.asked = { progress in
        told.pass(1)
        progress(line(received))
        progress(line(step))
        throw MCPError.streamDropped
    }
    let thread = told.thread(life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.live.values.first?.stage == .reconnecting }
    #expect(told.events.isEmpty)
    life.asked = { progress in
        told.pass(10)
        for next in [received, step, words] { progress(line(next)) }
        return reply
    }
    try await until { thread.entries.first?.phase == .answered }
    let event = try #require(told.events.first)
    #expect(told.events.count == 1)
    #expect(event["attempts"] == "2" && event["reconnects"] == "1")
    #expect(event["firstStatus"] == "1.0" && event["firstStep"] == "1.0" && event["firstWords"] == "11.0")
}

@MainActor
@Test(
    arguments: [
        (answer: "Done.", error: nil, replyEntry: nil, outcome: "replied", reason: nil),
        (answer: "Done.", error: nil, replyEntry: 3, outcome: "steered", reason: nil),
        (answer: nil, error: "SECRET reason", replyEntry: nil, outcome: "failed", reason: "adopted_error"),
    ] as [(answer: String?, error: String?, replyEntry: Int?, outcome: String, reason: String?)])
func anAskLifesRecordSettlesDuringABackoffIsToldOnce(
    _ record: (answer: String?, error: String?, replyEntry: Int?, outcome: String, reason: String?)
) async throws {
    let (life, told) = (FakeLife(), Told())
    life.asked = { _ in throw MCPError.timedOut }
    let thread = told.thread(life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.live.values.first?.stage == .reconnecting }
    let key = try #require(thread.entries.first?.key)
    var fields: [String: Any] = [
        "id": 4, "at": "2026-12-17T10:00:00Z", "askKey": key, "words": "Hello", "handed": [], "reactions": [],
        "refs": [],
    ]
    fields["answer"] = record.answer
    fields["error"] = record.error
    fields["replyEntry"] = record.replyEntry
    let entry = try JSONDecoder.wire.decode(
        ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: fields))
    thread.adopt([entry])
    thread.adopt([entry])
    #expect(told.events.map { $0["outcome"] } == [record.outcome])
    #expect(told.events.first?["reason"] == record.reason)
}

@MainActor @Test func anAskStoppedDuringABackoffIsToldOnce() async throws {
    let (life, told) = (FakeLife(), Told())
    life.asked = { _ in throw MCPError.streamDropped }
    let thread = told.thread(life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.live.values.first?.stage == .reconnecting }
    life.asked = { _ in #"{"done":true}"# }
    await thread.stop()
    #expect(thread.entries.first?.phase == .stopped)
    #expect(told.events.map { $0["outcome"] } == ["stopped"])
}

/// Ask again keeps the row and takes a new key: two asks, two events, and a failure tells its kind alone.
@MainActor @Test func askingAgainIsANewAskAndAFailureTellsItsKind() async throws {
    let (life, told) = (FakeLife(), Told())
    life.asked = { _ in #"{"kind":"error","what":"SECRET reason","code":"agent_service_off"}"# }
    let thread = told.thread(life)
    let id = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    try await until { thread.entries.first?.phase == .failed }
    life.asked = { _ in throw MCPError.refused("SECRET refusal") }
    thread.askAgain(id, screen: MainSessionScreen())
    try await until { told.events.count == 2 }
    life.asked = { _ in reply }
    thread.askAgain(id, screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    #expect(thread.entries.map(\.id) == [id])
    #expect(told.events.map { $0["outcome"] } == ["failed", "failed", "replied"])
    #expect(told.events.map { $0["reason"] } == ["agent_service_off", "refused", nil])
    #expect(Set(told.events.map { $0["key"] }).count == 3)
    #expect(!told.events.description.contains("SECRET"))
}

/// Arguments Life refused (its refusal's kind, never its words) fail in the phone's own words (ios-state audit #3).
@MainActor @Test func refusedArgumentsFailInThePhonesWords() async throws {
    let (life, told) = (FakeLife(), Told())
    life.asked = { _ in throw MCPError.invalidArguments("too small at words") }
    let thread = told.thread(life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .failed }
    #expect(thread.entries.first?.failure.contains("Check the text and attachments") == true)
}

/// Words that share the earlier ask's answer come back empty: steered. Answered on their own, they are a reply.
@MainActor
@Test(arguments: [
    (text: "", outcome: "steered", other: #","replyEntry":4"#), (text: "At 9:40.", outcome: "replied", other: ""),
])
func wordsThatSteerAnotherAskAreToldByTheAnswerTheyGet(_ ask: (text: String, outcome: String, other: String))
    async throws
{
    let (life, told) = (FakeLife(), Told())
    life.asked = { progress in
        progress(line(#"{"kind":"thinking","entry":5}"#))
        return #"{"kind":"reply","entry":5\#(ask.other),"text":"\#(ask.text)","refs":[],"acts":[]}"#
    }
    let thread = told.thread(life)
    thread.ask("And Friday", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    #expect(told.events.map { $0["outcome"] } == [ask.outcome])
}

/// An ask kept from an earlier launch is timed from this launch's try, never from his tap hours before.
@MainActor @Test func anAskRestoredFromAnEarlierLaunchIsTimedFromItsTry() async throws {
    let (life, told, cache) = (FakeLife(), Told(), newCache())
    life.asked = { _ in throw MCPError.offline }
    let first = told.thread(life, cache: cache)
    first.ask("Hello", screen: MainSessionScreen())
    try await until { first.entries.first?.phase == .waiting }
    #expect(told.events.isEmpty)
    await first.savesWritten()
    told.pass(8 * 3600)
    life.asked = { _ in
        told.pass(2)
        return reply
    }
    let resumed = told.thread(life, cache: cache)
    await resumed.sendWaiting(screen: MainSessionScreen())
    let event = try #require(told.events.first)
    #expect(told.events.count == 1 && event["restored"] == "yes" && event["outcome"] == "replied")
    #expect(event["seconds"] == "2.0" && event["attempts"] == "1")
}

/// Life answered it before this launch tried: told, with no time, since none was measured.
@MainActor @Test func aRestoredAskLifeAlreadyAnsweredTellsNoTime() async throws {
    let (life, told, cache) = (FakeLife(), Told(), newCache())
    life.asked = { _ in throw MCPError.offline }
    let first = told.thread(life, cache: cache)
    first.ask("Hello", screen: MainSessionScreen())
    try await until { first.entries.first?.phase == .waiting }
    let key = try #require(first.entries.first?.key)
    await first.savesWritten()
    let resumed = told.thread(life, cache: cache)
    var record = try wireEntry(4, words: "Hello", answer: "Done.")
    record.askKey = key
    resumed.adopt([record])
    let event = try #require(told.events.first)
    #expect(told.events.count == 1 && event["attempts"] == "0" && event["seconds"] == nil)
    #expect(event["restored"] == "yes" && event["outcome"] == "replied")
}

@MainActor @Test func aNewPairingEndsTheAsksUnderWayAndALateAnswerTellsNothing() async throws {
    let (life, told) = (FakeLife(), Told())
    let (gate, open) = AsyncStream<Void>.makeStream()
    let calls = Mutex(0)
    life.asked = { progress in
        progress(line(received))
        for await _ in gate {}
        progress(line(words))
        calls.withLock { $0 += 1 }
        return reply
    }
    let thread = told.thread(life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.live.values.first?.stage == .received }
    thread.startOver()
    #expect(told.events.map { $0["outcome"] } == ["reset"])
    open.finish()
    try await until { calls.withLock { $0 } == 1 }
    try await Task.sleep(for: .milliseconds(50))
    #expect(told.events.count == 1 && thread.entries.isEmpty)
}
