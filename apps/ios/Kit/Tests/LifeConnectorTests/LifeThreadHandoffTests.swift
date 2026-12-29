import Foundation
import Glance
import LifeCache
import Synchronization
import Testing
import Wire
@testable import LifeThreadState
@testable import LifeWire

private func decodeWireEntry(_ json: String) throws -> ThreadWireEntry {
    try JSONDecoder.json().decode(ThreadWireEntry.self, from: Data(json.utf8))
}

@MainActor @Test func adoptCachedExchangePreservesRicherStateAndKeepsExchangeRevealThroughActivation() throws {
    let clock = Mutex(Date(timeIntervalSinceReferenceDate: 787_924_820))
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { clock.withLock { $0 } })
    var answered = try decodeWireEntry(
        #"{"id":10,"at":787924800,"words":"Weather?","answer":"Sunny","answeredAt":787924805,"handed":[],"reactions":[],"refs":[]}"#
    )
    answered.memoryReceipt = MemoryReceipt(rows: [.init(what: "Saved to memory", savedWords: "Sunny")])
    var inFlight = try decodeWireEntry(
        #"{"id":11,"at":787924810,"words":"Check flights","handed":[],"reactions":[],"refs":[],"progress":{"verb":"Checking","what":"calendar","at":787924815}}"#
    )
    inFlight.memoryReceipt = MemoryReceipt(rows: [.init(what: "Saved to memory", savedWords: "Toulouse")])
    thread.adopt([answered, inFlight])

    // Stale unsettled snapshot for entry 10 + older-progress snapshot for entry 11.
    let staleHeard10 = try decodeWireEntry(
        #"{"id":10,"at":787924800,"words":"Weather?","handed":[],"reactions":[],"refs":[]}"#
    )
    let olderProgress11 = try decodeWireEntry(
        #"{"id":11,"at":787924810,"words":"Check flights","handed":[],"reactions":[],"refs":[],"progress":{"verb":"Reading","what":"mail","at":787924812}}"#
    )
    thread.adoptCachedExchange(entries: [staleHeard10, olderProgress11], matchedEntryId: 10)

    let entry10 = try #require(thread.entries.first { $0.entry == 10 })
    #expect(entry10.answer == "Sunny")
    #expect(entry10.memoryReceipt?.rows.map(\.title) == ["Sunny"])

    let entry11 = try #require(thread.entries.first { $0.entry == 11 })
    #expect(entry11.progress?.verb == "Checking")
    #expect(entry11.memoryReceipt?.rows.map(\.title) == ["Toulouse"])

    // Focus stays protected until resolvePendingExchangeReveal runs, and the cached entry stays directly in the timeline.
    #expect(thread.hasPendingExchangeReveal)
    clock.withLock { $0 = $0.addingTimeInterval(600) }
    #expect(
        thread.timeline(calendar: .current).lines.contains {
            if case .turn(let turn, _, _, _) = $0 { return turn.entry.entry == 10 }
            return false
        })
    thread.resolvePendingExchangeReveal()
    #expect(!thread.hasPendingExchangeReveal)
}

@MainActor @Test func spokenWakeSettlesOnItsOwnEntryAndInvokesTheSettledCallback() throws {
    let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { t0 })
    var clearedCount = 0
    thread.onSpokenWakeSettled = { clearedCount += 1 }

    let oldEntry = try decodeWireEntry(
        #"{"id":1,"at":787924800,"words":"Old ask","answer":"Old","answeredAt":787924805,"handed":[],"reactions":[],"refs":[]}"#
    )
    thread.adopt([oldEntry])

    thread.noteSpokenWake(start: t0, end: t0)
    #expect(thread.heyLifeBeforeEntry != nil)

    // Re-adopting an already-known entry does NOT clear the wake bubble.
    thread.adopt([oldEntry])
    #expect(thread.heyLifeBeforeEntry != nil)
    #expect(clearedCount == 0)

    // Its own spoken ask (carrying this wake's start) settles the wake and triggers persistence cleanup,
    // and exposes `activityID` immediately so the normal thinking indicator renders while in-flight.
    let newSpoken = try decodeWireEntry(
        #"{"id":2,"at":787924902,"askKey":"entry_abc","words":"Hey Life, weather?","handed":[],"reactions":[],"refs":[],"wakeStart":787924900}"#
    )
    thread.adopt([oldEntry, newSpoken])
    #expect(thread.heyLifeBeforeEntry == nil)
    #expect(clearedCount == 1)
    let spokenRow = try #require(thread.entries.first { $0.entry == 2 })
    #expect(thread.activityID == spokenRow.id)

    let answeredSpoken = try decodeWireEntry(
        #"{"id":2,"at":787924902,"askKey":"entry_abc","words":"Hey Life, weather?","answer":"Sunny.","answeredAt":787924908,"handed":[],"reactions":[],"refs":[]}"#
    )
    thread.adopt([oldEntry, answeredSpoken])
    #expect(thread.activityID == nil)

    // An old omitted unanswered entry (> 3 days old) never shows stuck thinking or steals activityID from a fresh ask.
    let staleOmitted = try decodeWireEntry(
        #"{"id":90,"at":787500000,"askKey":"entry_old","words":"Stale ask","handed":[],"reactions":[],"refs":[]}"#
    )
    thread.adopt([staleOmitted])
    #expect(thread.activityID == nil)
    let freshSpoken = try decodeWireEntry(
        #"{"id":91,"at":787924905,"askKey":"entry_fresh","words":"Fresh ask","handed":[],"reactions":[],"refs":[]}"#
    )
    thread.adopt([freshSpoken])
    let freshRow = try #require(thread.entries.first { $0.entry == 91 })
    #expect(thread.activityID == freshRow.id)

    // Of two recent spoken asks the newest has the line, before and after the first settles.
    let secondSpoken = try decodeWireEntry(
        #"{"id":92,"at":787924906,"askKey":"entry_second","words":"Second ask","handed":[],"reactions":[],"refs":[]}"#
    )
    thread.adopt([secondSpoken])
    let secondRow = try #require(thread.entries.first { $0.entry == 92 })
    #expect(thread.activityID == secondRow.id && secondRow.id != freshRow.id)

    let answeredFresh = try decodeWireEntry(
        #"{"id":91,"at":787924905,"askKey":"entry_fresh","words":"Fresh ask","answer":"Done.","answeredAt":787924910,"handed":[],"reactions":[],"refs":[]}"#
    )
    thread.adopt([answeredFresh])
    #expect(thread.activityID == secondRow.id)
}

/// Life's answer reached the phone as a notification while the open thread still showed the spoken ask working: the
/// thread takes the answer the notification extension kept the moment the push lands (or the app comes forward), with
/// no read, and never moves the reader's scroll or regresses an entry a read already settled.
@MainActor @Test func notifiedAnswerShowsInTheOpenThreadBeforeAnyRead() throws {
    let t0 = Date(timeIntervalSinceReferenceDate: 787_924_900)
    let thread = LifeThread(api: FakeLife(), cache: nil, now: { t0 })
    let settled = try decodeWireEntry(
        #"{"id":1,"at":787924800,"words":"Old ask","answer":"Read answer","answeredAt":787924805,"handed":[],"reactions":[{"by":"owner","with":"👍"}],"refs":[]}"#
    )
    let working = try decodeWireEntry(
        #"{"id":2,"at":787924902,"askKey":"entry_abc","words":"Hey Life, weather?","handed":[],"reactions":[],"refs":[]}"#
    )
    thread.adopt([settled, working])
    thread.isAtBottom = false
    #expect(thread.entries.first { $0.entry == 2 }?.phase == .sending)

    let staleSettled = try decodeWireEntry(
        #"{"id":1,"at":787924800,"words":"Old ask","answer":"Kept answer","answeredAt":787924805,"handed":[],"reactions":[],"refs":[]}"#
    )
    let answered = try decodeWireEntry(
        #"{"id":2,"at":787924902,"askKey":"entry_abc","words":"Hey Life, weather?","answer":"Sunny.","answeredAt":787924908,"handed":[],"reactions":[],"refs":[]}"#
    )
    let followUp = try decodeWireEntry(
        #"{"id":3,"at":787924909,"words":"And tomorrow?","answer":"Rain.","answeredAt":787924911,"handed":[],"reactions":[],"refs":[]}"#
    )
    thread.mergeNotifiedEntries([staleSettled, answered, followUp])

    let row = try #require(thread.entries.first { $0.entry == 2 })
    #expect(row.phase == .answered)
    #expect(row.answer == "Sunny.")
    #expect(thread.entries.contains { $0.entry == 3 && $0.answer == "Rain." })
    // What a read settled stays as it read it.
    let old = try #require(thread.entries.first { $0.entry == 1 })
    #expect(old.answer == "Read answer")
    #expect(old.ownerReaction == "👍")
    // Scrolled up: new rows never pull the reader down, and nothing is revealed.
    #expect(!thread.keepsBottomOnGrowth)
    #expect(!thread.hasPendingExchangeReveal)
}

/// A read asked before Life answered can land after the notification's kept exchange showed the answer: the answer
/// stays, and a later read that has it updates the entry as usual.
@MainActor @Test func aStaleReadNeverTurnsAShownAnswerBackToWorking() throws {
    let thread = LifeThread(api: FakeLife(), cache: nil)
    let working = try decodeWireEntry(
        #"{"id":2,"at":787924902,"askKey":"entry_abc","words":"Hey Life, weather?","handed":[],"reactions":[],"refs":[]}"#
    )
    let answered = try decodeWireEntry(
        #"{"id":2,"at":787924902,"askKey":"entry_abc","words":"Hey Life, weather?","answer":"Sunny.","answeredAt":787924908,"handed":[],"reactions":[],"refs":[]}"#
    )
    thread.adopt([working])
    thread.mergeNotifiedEntries([answered])
    thread.adopt([working])  // the read asked before the answer, landing last
    #expect(thread.entries.first { $0.entry == 2 }?.answer == "Sunny.")

    let reacted = try decodeWireEntry(
        #"{"id":2,"at":787924902,"askKey":"entry_abc","words":"Hey Life, weather?","answer":"Sunny.","answeredAt":787924908,"handed":[],"reactions":[{"by":"owner","with":"👍"}],"refs":[]}"#
    )
    thread.adopt([reacted])
    #expect(thread.entries.first { $0.entry == 2 }?.ownerReaction == "👍")
}

/// What he deleted stays gone after a relaunch, even when a notification's kept exchange still holds it.
@MainActor @Test func aDeletedEntryNeverComesBackFromAKeptExchangeAfterRelaunch() async throws {
    let dir = URL.temporaryDirectory.appending(path: "life-thread-deleted-\(UUID().uuidString)")
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = ReadCache(directory: dir)
    let kept = try decodeWireEntry(
        #"{"id":7,"at":787924902,"askKey":"entry_gone","words":"Hey Life, weather?","answer":"Sunny.","answeredAt":787924908,"handed":[],"reactions":[],"refs":[]}"#
    )
    let other = try decodeWireEntry(
        #"{"id":8,"at":787924910,"askKey":"entry_key_gone","words":"And tomorrow?","answer":"Rain.","answeredAt":787924912,"handed":[],"reactions":[],"refs":[]}"#
    )
    let first = LifeThread(api: FakeLife(), cache: cache)
    first.adopt([kept, other])
    let raw = #"{"items":[],"deleted":[{"id":7},{"id":8,"askKey":"entry_key_gone"}]}"#
    first.keep(read: raw, at: Date(), deleted: try ThreadRead.parsed(raw).deleted)
    await first.savesWritten()

    let relaunched = LifeThread(api: FakeLife(), cache: cache)
    relaunched.mergeNotifiedEntries([kept, other])
    #expect(!relaunched.entries.contains { $0.entry == 7 || $0.entry == 8 })
}

/// A push the extension kept shows at once; the read still runs beside it.
@MainActor @Test func aKeptPushShowsWithoutWaitingForTheRead() async {
    let read: Held<Void> = Held()
    let clock: FakeClock = FakeClock()
    var didRead: Bool = false
    var finishedRead: Bool = false
    await PushedExchange.show(pushId: "p1", wait: .seconds(30), sleep: clock.sleep, adoptKept: { ["p1"] }) {
        didRead = true
        do { try await read.wait(); finishedRead = true } catch { Issue.record("unexpected error: \(error)") }
    }
    await settle()
    #expect(didRead && !finishedRead)
    #expect(clock.slept.withLock { $0 }.isEmpty, "a kept push starts no cap wait")
    read.give(.success(()))
    await settle()
    #expect(finishedRead)
}

/// Without a kept exchange the banner waits for the read, but never past the cap, and the cap never cancels the read.
@MainActor @Test func anUnkeptPushWaitsForTheReadUpToTheCap() async {
    let quickRead: Held<Void> = Held()
    let quickClock: FakeClock = FakeClock()
    var quickFinished: Bool = false
    let quick: Task<Void, Never> = Task { @MainActor in
        await PushedExchange.show(
            pushId: "p1", wait: .seconds(30), sleep: quickClock.sleep, adoptKept: { ["other"] }
        ) {
            do { try await quickRead.wait(); quickFinished = true } catch { Issue.record("unexpected error: \(error)") }
        }
    }
    await settle()
    #expect(!quickFinished && quickRead.waiting == 1 && quickClock.held.waiting == 1)
    quickRead.give(.success(()))
    await quick.value
    #expect(quickFinished, "a quick read lands before the banner")

    let slowRead: Held<Void> = Held()
    let slowClock: FakeClock = FakeClock()
    var slowFinished: Bool = false
    var slowCancelled: Bool = false
    let slow: Task<Void, Never> = Task { @MainActor in
        await PushedExchange.show(pushId: nil, wait: .seconds(3), sleep: slowClock.sleep, adoptKept: { [] }) {
            do {
                try await slowRead.wait()
                slowFinished = true
            } catch is CancellationError {
                slowCancelled = true
            } catch {
                Issue.record("unexpected error: \(error)")
            }
        }
    }
    await settle()
    #expect(!slowFinished && slowRead.waiting == 1 && slowClock.slept.withLock { $0 } == [.seconds(3)])
    slowClock.advance()
    await slow.value
    #expect(!slowFinished && !slowCancelled, "the banner shows at the cap")
    slowRead.give(.success(()))
    await settle()
    #expect(slowFinished && !slowCancelled, "the read is never cancelled by the cap")
    #expect(PushedExchange.wait == .seconds(3))
}
