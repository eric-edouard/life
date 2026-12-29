@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import LifeCache
import Synchronization
import Testing
import Wire

private func spokenWireEntry(
    _ id: Int,
    askKey: String,
    words: String = "Hey Life, check my flight",
    answer: String? = nil,
    error: String? = nil,
    answeredAt: String? = nil
) throws -> ThreadWireEntry {
    var payload: [String: Any] = [
        "id": id,
        "at": "2026-12-24T10:00:00Z",
        "askKey": askKey,
        "words": words,
        "spoken": [
            "at": "10:00",
            "conversation": "conv-1",
            "trigger": "wake",
            "turn": ["jobId": "job-1", "turnIndex": 1],
        ],
        "refs": [],
        "handed": [],
        "reactions": [],
    ]
    if let answer { payload["answer"] = answer }
    if let error { payload["error"] = error }
    if let answeredAt { payload["answeredAt"] = answeredAt }
    let data = try JSONSerialization.data(withJSONObject: payload)
    return try JSONDecoder.wire.decode(ThreadWireEntry.self, from: data)
}

/// H1: Accepted server-originated Hey Life bubble enters `.stopping` without false confirmation, polls faster,
/// and settles to `.stopped` only when the server returns the authoritative stopped outcome.
@MainActor @Test func acceptedWireHeyLifeBubbleStopsOnlyOnAuthoritativeOutcome() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    var running = try spokenWireEntry(11, askKey: "entry_aabbccddeeff")
    running.wakeStart = running.at.addingTimeInterval(-5)
    thread.adopt([running])

    let row = try #require(thread.entries.first)
    #expect(row.phase == .sending)
    #expect(thread.canStop(entryID: row.id))
    #expect(thread.canStop)

    life.asked = { _ in #"{"done":true}"# }
    // Refresh returns the still-winding-down entry first: must stay `.stopping`, never falsely confirmed.
    thread.refreshConversation = { [weak thread, running] in thread?.adopt([running]) }
    await thread.stop(row.id)

    #expect(life.askedKeys.withLock { $0 } == ["entry_aabbccddeeff"])
    #expect(life.askedRequests.withLock { $0 } == [.stop])
    #expect(thread.isStopping(row.id))
    #expect(!thread.canStop(entryID: row.id))
    #expect(thread.entries.first?.phase == .sending)
    #expect(thread.rereadsEvery == 2)

    // Authoritative server settlement arrives with server's STOPPED message.
    let stopped = try spokenWireEntry(
        11, askKey: "entry_aabbccddeeff", error: "You stopped this.", answeredAt: "2026-12-24T10:00:05Z"
    )
    thread.adopt([stopped])
    #expect(thread.entries.first?.phase == .stopped)
    #expect(!thread.isStopping(row.id))
    #expect(!thread.canStop(entryID: row.id))
    #expect(!thread.canStop)
}

/// H1: Stopping one exact accepted Hey Life ask targets only its own key and leaves a concurrent turn untouched;
/// stopping an already-settled ask never falls through to another running turn.
@MainActor @Test func exactAskStopGuardsConcurrentTurns() async throws {
    let life = FakeLife()
    let (typedStream, typedHold) = AsyncStream<Void>.makeStream()
    defer { typedHold.finish() }
    let callCount = Mutex(0)
    life.asked = { progress in
        let n = callCount.withLock { v in
            v += 1
            return v
        }
        if n == 1 {
            progress(Data(#"{"kind":"status","state":"received"}"#.utf8))
            for await _ in typedStream { break }
            return #"{"kind":"reply","entry":20,"text":"Typed reply.","refs":[],"acts":[]}"#
        }
        return #"{"done":true}"#
    }

    let thread = LifeThread(api: life)
    let typedID = try #require(thread.ask("Typed ask", screen: MainSessionScreen()))
    try await until { thread.live[typedID]?.stage == .received }

    let voiceWire = try spokenWireEntry(19, askKey: "entry_112233445566", words: "Hey Life, dim the hall")
    thread.adopt([voiceWire])
    let voiceRow = try #require(thread.entries.first(where: { $0.entry == 19 }))

    #expect(thread.canStop(entryID: voiceRow.id))
    #expect(thread.canStop(entryID: typedID))

    await thread.stop(voiceRow.id)
    // Only the voice ask's key was sent to `.stop`; the concurrent typed turn is untouched.
    let stopCalls = zip(life.askedRequests.withLock { $0 }, life.askedKeys.withLock { $0 })
        .filter { $0.0 == .stop }
        .map(\.1)
    #expect(stopCalls == ["entry_112233445566"])
    #expect(thread.isStopping(voiceRow.id))
    #expect(!thread.isStopping(typedID))
    #expect(thread.canStop(entryID: typedID))

    // Settle the voice ask, then call stop(voiceRow.id) again: must NOT stop the still-running typed turn.
    thread.adopt([
        try spokenWireEntry(
            19, askKey: "entry_112233445566", words: "Hey Life, dim the hall",
            error: "You stopped this.", answeredAt: "2026-12-24T10:00:05Z"
        )
    ])
    await thread.stop(voiceRow.id)
    let stopCallsAfter = zip(life.askedRequests.withLock { $0 }, life.askedKeys.withLock { $0 })
        .filter { $0.0 == .stop }
        .map(\.1)
    #expect(stopCallsAfter == ["entry_112233445566"])
    #expect(thread.canStop(entryID: typedID))
}

/// H1: Duplicate taps while a stop request is in flight send only one `.stop` call.
@MainActor @Test func duplicateStopTapsAreCoalesced() async throws {
    let life = FakeLife()
    let (stopStream, stopHold) = AsyncStream<Void>.makeStream()
    let stopStarted = Mutex(false)
    life.asked = { _ in
        stopStarted.withLock { $0 = true }
        for await _ in stopStream { break }
        return #"{"done":true}"#
    }

    let thread = LifeThread(api: life)
    thread.adopt([try spokenWireEntry(31, askKey: "entry_abcdef123456")])
    let row = try #require(thread.entries.first)

    let first = Task { await thread.stop(row.id) }
    try await until { stopStarted.withLock { $0 } }
    await thread.stop(row.id)
    stopHold.finish()
    await first.value

    #expect(life.askedRequests.withLock { $0 } == [.stop])
    #expect(life.askedKeys.withLock { $0 } == ["entry_abcdef123456"])
}

/// Life's agent service is down, the phone is offline or Life answers nonsense: the Stop stays owed, the row never says
/// it stopped, and Life hears it once it is back.
@MainActor
@Test(arguments: [
    #"{"kind":"error","code":"agent_service_unreachable","what":"Life’s agent service is unreachable"}"#, "nonsense",
    nil,
])
func aStopIsOwedUntilLifeConfirmsIt(_ answer: String?) async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    let running = try spokenWireEntry(41, askKey: "entry_998877665544")
    thread.adopt([running])
    let row = try #require(thread.entries.first)
    life.asked = { _ in
        guard let answer else { throw MCPError.unreachable }
        return answer
    }
    await thread.stop(row.id)
    #expect(thread.entries.first?.phase == .sending)
    #expect(thread.isStopping(row.id) && !thread.canStop(entryID: row.id))

    // Life is back: the same Stop goes again, with no tap.
    life.asked = { _ in #"{"done":true}"# }
    let stopped = try spokenWireEntry(
        41, askKey: "entry_998877665544", error: "You stopped this.", answeredAt: "2026-12-24T10:00:08Z")
    thread.refreshConversation = { [weak thread] in thread?.adopt([stopped]) }
    try await until { thread.entries.first?.phase == .stopped }
    #expect(!thread.isStopping(row.id))
    #expect(life.askedRequests.withLock { $0 } == [.stop, .stop])
    #expect(Set(life.askedKeys.withLock { $0 }) == ["entry_998877665544"])
}

private func owedStopCache() -> ReadCache {
    ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "owed-stop-\(UUID())"))
}

@MainActor @Test func aStopSavedBeforeTheUpdateNeverResendsItsAsk() async {
    let cache = owedStopCache()
    cache.store(
        """
        {"pending":[{"id":"00000000-0000-0000-0000-000000000001","at":0,"words":"Order the cake",
        "key":"old-ask","phase":"sending","refs":[],"mayHaveGone":true,"isStopping":true}],"wire":[]}
        """, key: "thread")
    let life = FakeLife()
    let thread = LifeThread(api: life, cache: cache)
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(thread.entries.first?.phase == .stopped)
    #expect(life.askedRequests.withLock { $0.isEmpty })
}

/// A stopped ask whose Stop did not get through, over a relaunch: the Stop goes first, and the ask never again.
@MainActor @Test func anOwedStopSurvivesARelaunchAndItsAskIsNeverSentAgain() async throws {
    let cache = owedStopCache()
    let life = FakeLife()
    life.asked = { _ in throw MCPError.streamDropped }
    let first = LifeThread(api: life, cache: cache)
    let id = try #require(first.ask("Order the cake", screen: MainSessionScreen()))
    try await until { first.live[id]?.stage == .reconnecting }
    await first.stop(id)
    #expect(first.entries.first?.phase == .sending && first.isStopping(id))
    await first.savesWritten()

    let back = FakeLife()
    back.asked = { _ in #"{"done":true}"# }
    let relaunched = LifeThread(api: back, cache: cache)
    #expect(relaunched.isStopping(id))
    relaunched.ask("And the candles", screen: MainSessionScreen())
    await relaunched.sendWaiting(screen: MainSessionScreen())
    #expect(relaunched.entries.first(where: { $0.id == id })?.phase == .stopped)
    #expect(!relaunched.isStopping(id))
    #expect(back.askedRequests.withLock { $0.filter { $0.words == "Order the cake" } }.isEmpty)
    #expect(back.askedRequests.withLock { $0.filter { $0.stop == true } } == [.stop])
}

/// The ask had already ended and its record is further back than the read: asked under its key, Life says how.
@MainActor @Test func aStopOfAnEndedAskShowsHowItEnded() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.streamDropped }
    let thread = LifeThread(api: life)
    let id = try #require(thread.ask("When is the train?", screen: MainSessionScreen()))
    try await until { thread.live[id]?.stage == .reconnecting }
    let asked = Mutex(0)
    life.asked = { _ in
        asked.withLock {
            $0 += 1
            return $0
        } == 1
            ? #"{"done":false,"ended":true,"why":"Life is not answering anything now."}"#
            : #"{"kind":"reply","entry":4,"text":"At 9.","refs":[]}"#
    }
    await thread.stop(id)
    try await until { thread.entries.first?.phase == .answered }
    #expect(!thread.isStopping(id))
}

/// An older computer says the same of an ask it never had, so the Stop stays owed until its record shows it ended.
@MainActor @Test func anOlderComputersNoIsNoEnd() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.streamDropped }
    let thread = LifeThread(api: life)
    let id = try #require(thread.ask("When is the train?", screen: MainSessionScreen()))
    try await until { thread.live[id]?.stage == .reconnecting }
    let key = try #require(thread.entries.first?.key)
    life.asked = { _ in #"{"done":false,"why":"Life is not answering anything now."}"# }
    await thread.stop(id)
    #expect(thread.isStopping(id) && thread.entries.first?.phase == .sending)
    #expect(life.askedRequests.withLock { $0.filter { $0.stop != true }.count } == 1)
    let ended = try spokenWireEntry(
        8, askKey: key, words: "When is the train?", answer: "At 9.", answeredAt: "2026-12-24T10:00:08Z")
    thread.adopt([ended])
    #expect(thread.entries.first?.answer == "At 9." && !thread.isStopping(id))
}

/// Only a question's key is used again, so only its Stop says when; an older computer refuses that field.
@MainActor @Test(arguments: [true, false])
func aQuestionsStopSaysWhenAndGoesWithoutItToAnOlderComputer(isOlder: Bool) async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.streamDropped }
    let now = Date(timeIntervalSince1970: 1_798_000_000)
    let thread = LifeThread(api: life, now: { now })
    let id = try #require(
        thread.ask("Friday", screen: MainSessionScreen(), key: QuestionReply.key(entry: 7, reply: 0)))
    try await until { thread.live[id]?.stage == .reconnecting }
    let answers = Mutex(isOlder ? 1 : 0)
    life.asked = { _ in
        let isRefused = answers.withLock { left in
            defer { left -= 1 }
            return left > 0
        }
        return isRefused
            ? #"{"kind":"error","code":"agent_service_unreachable","what":"Life’s agent service refused: 400"}"#
            : #"{"done":true}"#
    }
    await thread.stop(id)
    #expect(thread.entries.first?.phase == .stopped)
    #expect(
        life.askedRequests.withLock { $0.filter { $0.stop == true } }
            == (isOlder ? [.stop(at: now), .stop] : [.stop(at: now)]))
}

/// A "Hey Life" he stopped may still come from its recording, so its wake is cancelled too: from its start for a
/// follow-up. Life's agent service being down keeps both.
@MainActor @Test(arguments: [nil, 6.0]) func aStoppedHeyLifeCancelsItsWakeToo(followUpAt: Double?) async throws {
    let wake = Date(timeIntervalSince1970: 1_798_000_000)
    let sent = wake.addingTimeInterval(10)
    let tapped = wake.addingTimeInterval(300)
    let cache = owedStopCache()
    let life = FakeLife()
    life.asked = { _ in throw MCPError.streamDropped }
    let thread = LifeThread(api: life, cache: cache, now: { tapped })
    let start = wake.addingTimeInterval(followUpAt ?? -1)
    let id = try #require(
        thread.ask("Order the cake", screen: MainSessionScreen(), wakeStart: wake, speechStart: start, at: sent))
    try await until { thread.live[id]?.stage == .reconnecting }
    life.asked = { _ in #"{"kind":"error","code":"agent_service_unreachable","what":"Unavailable"}"# }
    await thread.stop(id)
    #expect(thread.isStopping(id))
    await thread.savesWritten()

    let back = FakeLife()
    back.asked = { _ in #"{"done":true}"# }
    let relaunched = LifeThread(api: back, cache: cache, now: { tapped.addingTimeInterval(3 * 3600) })
    await relaunched.sendWaiting(screen: MainSessionScreen())
    #expect(
        back.askedRequests.withLock { $0 } == [
            .cancelWake(wake, at: sent, speechStart: followUpAt == nil ? nil : start), .stop,
        ])
    #expect(relaunched.entries.first?.phase == .stopped)
}

/// "Don't send" on a "Hey Life" still waiting for a connection: it never goes, nor does its recording start it.
@MainActor @Test func anUnsentHeyLifeLetGoCancelsItsWake() async throws {
    let wake = Date(timeIntervalSince1970: 1_798_000_000)
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life, now: { wake.addingTimeInterval(30) })
    let id = try #require(thread.ask("Order the cake", screen: MainSessionScreen(), wakeStart: wake, speechStart: wake))
    try await until { thread.entries.first?.phase == .waiting }
    life.asked = { _ in #"{"done":true}"# }
    thread.drop(waiting: id)
    #expect(thread.entries.isEmpty && !thread.isStopping(id))
    await thread.sendWaiting(screen: MainSessionScreen())
    let sent = life.askedRequests.withLock { Array($0.dropFirst()) }
    #expect(!sent.isEmpty && sent.allSatisfy { $0 == .cancelWake(wake, at: wake.addingTimeInterval(30)) })
}

/// H1: Completion racing stop — both `{done: false}` and `{done: true}` racing a live reply preserve the
/// completed answer honestly without implying undo.
@MainActor @Test func completionRacingStopPreservesCompletedAnswer() async throws {
    // Variant A: wire-only spoken ask completes just before stop arrives -> server returns `{done: false}`.
    let lifeA = FakeLife()
    let threadA = LifeThread(api: lifeA)
    threadA.adopt([try spokenWireEntry(51, askKey: "entry_001122334455")])
    let rowA = try #require(threadA.entries.first)

    lifeA.asked = { _ in #"{"done":false,"why":"Life is not answering anything now."}"# }
    threadA.refreshConversation = { [weak threadA] in
        if let done = try? spokenWireEntry(
            51, askKey: "entry_001122334455", answer: "Booked your table.", answeredAt: "2026-12-24T10:00:04Z"
        ) {
            threadA?.adopt([done])
        }
    }
    await threadA.stop(rowA.id)
    #expect(threadA.entries.first?.phase == .answered)
    #expect(threadA.entries.first?.answer == "Booked your table.")
    #expect(!threadA.isStopping(rowA.id))

    // Variant B: pending verified Hey Life ask receives `{done: true}` on stop, then stream delivers `.reply`.
    let lifeB = FakeLife()
    let (stream, hold) = AsyncStream<Void>.makeStream()
    let calls = Mutex(0)
    lifeB.asked = { progress in
        let n = calls.withLock { v in
            v += 1
            return v
        }
        if n == 1 {
            progress(Data(#"{"kind":"thinking","entry":52}"#.utf8))
            for await _ in stream { break }
            return #"{"kind":"reply","entry":52,"text":"Already booked.","refs":[],"acts":[]}"#
        }
        return #"{"done":true}"#
    }
    let threadB = LifeThread(api: lifeB)
    let idB = try #require(
        threadB.ask("Hey Life, book dinner", screen: MainSessionScreen(), wakeStart: Date(timeIntervalSince1970: 1000))
    )
    try await until { threadB.entries.first?.entry == 52 }

    await threadB.stop(idB)
    #expect(threadB.isStopping(idB))
    #expect(threadB.entries.first?.phase == .sending)

    hold.finish()
    try await until { threadB.entries.first?.phase == .answered }
    #expect(threadB.entries.first?.answer == "Already booked.")
    #expect(!threadB.isStopping(idB))
}

@MainActor @Test func spokenStopStreamCanSettleBeforeStopAcknowledgement() async throws {
    let life = FakeLife()
    let (answer, finishAnswer) = AsyncStream<Void>.makeStream()
    let (ack, finishAck) = AsyncStream<Void>.makeStream()
    let calls = Mutex(0)
    life.asked = { progress in
        if calls.withLock({
            $0 += 1; return $0
        }) == 1 {
            progress(Data(#"{"kind":"thinking","entry":71}"#.utf8))
            for await _ in answer {}
            return #"{"kind":"error","entry":71,"what":"You stopped this."}"#
        }
        finishAnswer.finish()
        for await _ in ack {}
        return #"{"done":true}"#
    }
    let thread = LifeThread(api: life)
    let id = try #require(thread.ask("Check the weather", screen: MainSessionScreen(), wakeStart: Date()))
    try await until { thread.entries.first?.entry == 71 }
    let stop = Task { await thread.stop(id) }
    defer { finishAck.finish() }
    try await until { thread.entries.first?.phase != .sending }
    #expect(thread.entries.first?.phase == .stopped)
    #expect(thread.asksFailed == 0)
    finishAck.finish()
    await stop.value
    #expect(!thread.isStopping(id))
}

@MainActor @Test func aConfirmedStopWhoseStreamIsCutStillTakesAStoredAnswer() async throws {
    let life = FakeLife()
    let (stream, hold) = AsyncStream<Void>.makeStream()
    let calls = Mutex(0)
    life.asked = { progress in
        if calls.withLock({
            $0 += 1; return $0
        }) == 1 {
            progress(Data(#"{"kind":"thinking","entry":72}"#.utf8))
            for await _ in stream {}
            throw MCPError.streamDropped
        }
        return #"{"done":true}"#
    }
    let thread = LifeThread(api: life)
    let id = try #require(thread.ask("Check my flight", screen: MainSessionScreen(), wakeStart: Date()))
    try await until { thread.entries.first?.entry == 72 }
    let key = try #require(thread.entries.first?.key)
    await thread.stop(id)
    #expect(thread.isStopping(id))
    hold.finish()
    try await until { thread.entries.first?.phase == .stopped }
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(life.askedRequests.withLock { $0.filter { $0.stop != true }.count } == 1)
    thread.adopt([try spokenWireEntry(72, askKey: key, answer: "On time.")])
    #expect(thread.entries.first?.answer == "On time.")
    #expect(!thread.isStopping(id))
}
