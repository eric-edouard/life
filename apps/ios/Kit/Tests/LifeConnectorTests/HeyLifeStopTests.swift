@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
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
    let running = try spokenWireEntry(11, askKey: "entry_aabbccddeeff")
    thread.adopt([running])

    let row = try #require(thread.entries.first)
    #expect(row.phase == .sending)
    #expect(thread.canStop(entryID: row.id))
    #expect(thread.canStop)

    life.asked = { _ in #"{"done":true}"# }
    // Refresh returns the still-winding-down entry first: must stay `.stopping`, never falsely confirmed.
    thread.refreshConversation = { [weak thread] in thread?.adopt([running]) }
    await thread.stop(row.id)

    #expect(life.askedKeys.withLock { $0 } == ["entry_aabbccddeeff"])
    #expect(life.askedRequests.withLock { $0 } == [.stop])
    #expect(thread.stopState(for: row.id) == .stopping)
    #expect(!thread.canStop(entryID: row.id))
    #expect(thread.entries.first?.phase == .sending)
    #expect(thread.rereadsEvery == 2)

    // Authoritative server settlement arrives with server's STOPPED message.
    let stopped = try spokenWireEntry(
        11, askKey: "entry_aabbccddeeff", error: "You stopped this.", answeredAt: "2026-12-24T10:00:05Z"
    )
    thread.adopt([stopped])
    #expect(thread.entries.first?.phase == .stopped)
    #expect(thread.stopState(for: row.id) == nil)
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
    #expect(thread.stopState(for: voiceRow.id) == .stopping)
    #expect(thread.stopState(for: typedID) == nil)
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

/// H1: Unreachable/offline stop failure never falsely confirms `.stopped`, surfaces a failure message,
/// allows retry, and clears on reconnect once settled.
@MainActor @Test func failedStopShowsFailureAllowsRetryAndClearsOnReconnect() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    let running = try spokenWireEntry(41, askKey: "entry_998877665544")
    thread.adopt([running])
    let row = try #require(thread.entries.first)

    life.asked = { _ in throw MCPError.unreachable }
    await thread.stop(row.id)

    #expect(thread.entries.first?.phase == .sending)
    #expect(thread.canStop(entryID: row.id))
    guard case .failed(let message) = thread.stopState(for: row.id) else {
        Issue.record("Expected failed stop state")
        return
    }
    #expect(message.contains("Couldn’t reach"))

    // Reconnect: sendWaiting refreshes and clears failure once server reports settled.
    let settled = try spokenWireEntry(
        41, askKey: "entry_998877665544", answer: "Flight is on time.", answeredAt: "2026-12-24T10:00:08Z"
    )
    thread.refreshConversation = { [weak thread] in thread?.adopt([settled]) }
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(thread.entries.first?.phase == .answered)
    #expect(thread.entries.first?.answer == "Flight is on time.")
    #expect(thread.stopState(for: row.id) == nil)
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
    #expect(threadA.stopState(for: rowA.id) == nil)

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
    #expect(threadB.stopState(for: idB) == .stopping)
    #expect(threadB.entries.first?.phase == .sending)

    hold.finish()
    try await until { threadB.entries.first?.phase == .answered }
    #expect(threadB.entries.first?.answer == "Already booked.")
    #expect(threadB.stopState(for: idB) == nil)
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
    #expect(thread.stopState(for: id) == nil)
}

@MainActor @Test func spokenStopAcknowledgementAndStreamLossStillAllowStoredAnswer() async throws {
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
    hold.finish()
    try await until { thread.live[id]?.stage == .reconnecting || thread.entries.first?.phase == .stopped }
    #expect(thread.stopState(for: id) == .stopping)
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(calls.withLock { $0 } == 2)
    thread.adopt([try spokenWireEntry(72, askKey: key, answer: "On time.")])
    #expect(thread.entries.first?.answer == "On time.")
    #expect(thread.stopState(for: id) == nil)
}

@MainActor @Test func stopConnectorErrorLeavesSpokenAskRetryable() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"error","code":"agent_service_unreachable","what":"Unavailable"}"# }
    let thread = LifeThread(api: life)
    thread.adopt([try spokenWireEntry(73, askKey: "flight")])
    let row = try #require(thread.entries.first)
    await thread.stop(row.id)
    #expect(thread.canStop(entryID: row.id))
    guard case .failed = thread.stopState(for: row.id) else {
        Issue.record("A connector error must not acknowledge a stop")
        return
    }
}
