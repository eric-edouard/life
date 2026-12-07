import Foundation
import Testing

@testable import LifeConnector

private let at = Date(timeIntervalSince1970: 1_800_000_000)
private let lifeB = testURL("https://life-b.example.test")

private func cache() -> ReadCache {
    ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "asks-\(UUID())"))
}

/// Back in reach, each answer kept goes in order: one for another Life is dropped unsent, one that failed with nothing
/// done stays for next time, and what went and what was dropped is said once; the queue is kept across launches.
@MainActor @Test func aFlushSendsEachKeptAnswerToItsLifeOnceAndSaysWhatWent() async throws {
    let kept = cache()
    let asks = ThreadAsks(cache: kept)
    asks.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    asks.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeB, clientID: "client-b", at: at)
    asks.queue(AnswerRequest(ref: "c", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    #expect(ThreadAsks(cache: kept).queued.entries.map(\.request.ref) == ["a", "b", "c"])
    var sent: [String] = []
    await asks.flush(origin: lifeA, clientID: "client-a") { entry in
        sent.append(entry.request.ref)
        return entry.request.ref == "a"
            ? .succeeded(.recorded, steps: [])
            : .failed(ActionFailure(reason: "Not now", retry: .allowed), steps: [])
    }
    #expect(sent == ["a", "c"])
    #expect(asks.queued.entries.map(\.request.ref) == ["c"] && asks.isQueued("c"))
    #expect(asks.caughtUp == ThreadAsks.Catchup(sent: 1, dropped: 1))
    #expect(ThreadAsks(cache: kept).queued.entries.map(\.request.ref) == ["c"])
}

/// Another Life, or none: nothing of the last one's asks or answers stays, and an edit's hold under way is let go.
@MainActor @Test func startingOverForgetsEveryAskAndAnswer() throws {
    let asks = ThreadAsks(cache: cache())
    let read = try ThreadRead.parsed(wireText("life/read_thread.json"))
    asks.items.apply(.succeeded(read, at))
    asks.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    (asks.naming, asks.namingWords, asks.openedAskRef) = ("a", "Cla", "a")
    asks.beginDraftEdit(.init(ref: "a", title: "Reply", matter: nil, kind: .byWords))
    _ = asks.commitDraftEdit("Shorter")
    #expect(asks.sentChange != nil)
    asks.beginDraftEdit(.init(ref: "a", title: "Reply", matter: nil, kind: .byHand(originalText: "Hi")))
    asks.show("a", row: UUID(), isShown: true)
    asks.startOver()
    #expect(asks.threadScreen.visible == nil)
    #expect(asks.items.value == nil && asks.queued.entries.isEmpty && asks.caughtUp == nil)
    #expect(asks.naming == nil && asks.namingWords.isEmpty && asks.openedAskRef == nil && asks.draftEdit == nil)
    #expect(asks.sentChange == nil)
    #expect(read.asks.allSatisfy { asks.ask($0.ref) == nil })
}

/// His edit of a draft holds its matter while open; unchanged, it hands the matter back and sends nothing; changed,
/// it is the answer replacing the card with his exact text.
@MainActor @Test func aDraftEditHoldsItsMatterAndSendsOnlyAChange() async throws {
    let asks = ThreadAsks(cache: nil)
    let holds = Holds()
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return true
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))
    asks.beginDraftEdit(edit)
    #expect(asks.commitDraftEdit("  ") == nil && asks.draftEdit == edit)
    #expect(asks.commitDraftEdit("See you at 8 ") == nil && asks.draftEdit == nil)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false"])
    asks.beginDraftEdit(edit)
    #expect(asks.commitDraftEdit("See you at 9") == .editing("dec_1", to: "See you at 9"))
    #expect(asks.draftEdit == nil)
    for _ in 0..<50 where holds.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false", "m_1:true"])
    // Editing the same matter again after a committed edit acquires a fresh hold rather than reusing the old one.
    asks.beginDraftEdit(edit)
    for _ in 0..<50 where holds.calls.count < 4 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false", "m_1:true", "m_1:true"])
    asks.cancelDraftEdit()
    for _ in 0..<50 where holds.calls.count < 5 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false", "m_1:true", "m_1:true", "m_1:false"])
}

/// A failed draft hold (Mac unreachable) clears its cached task so cancelling, reconnecting, and editing again asks
/// the Mac to hold the matter fresh.
@MainActor @Test func aFailedDraftHoldRetriesAfterReconnect() async throws {
    let asks = ThreadAsks(cache: nil)
    let holds = Holds()
    var reachable = false
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return reachable
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))
    asks.beginDraftEdit(edit)
    for _ in 0..<50 where holds.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(20))
    asks.cancelDraftEdit()
    try await Task.sleep(for: .milliseconds(20))
    #expect(holds.calls == ["m_1:true"])

    reachable = true
    asks.beginDraftEdit(edit)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:true"])
    asks.cancelDraftEdit()
    for _ in 0..<50 where holds.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:true", "m_1:false"])
}

@MainActor private final class Holds {
    var calls: [String] = []
}

/// A voice he named while Life was out of reach leaves the voices to name at once: the row moves on to the next.
@MainActor @Test func aQueuedVoiceLeavesTheVoicesToName() throws {
    let asks = ThreadAsks(cache: nil)
    asks.items.apply(.succeeded(try ThreadRead.parsed(wireText("../e2e/lab_asks.json")), at))
    let first = try #require(asks.voiceAsks.first)
    asks.queue(AnswerRequest(ref: first.ref, options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    #expect(!asks.voiceAsks.contains { $0.ref == first.ref })
}

/// Another pairing while a queued answer was on its way: the old flush stops there and touches nothing of the new.
@MainActor @Test func aFlushStopsWhenThePairingChangesUnderIt() async {
    let asks = ThreadAsks(cache: nil)
    asks.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    asks.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    var sent: [String] = []
    await asks.flush(origin: lifeA, clientID: "client-a") { entry in
        sent.append(entry.request.ref)
        asks.startOver()
        asks.queue(AnswerRequest(ref: "new", options: ["done"]), origin: lifeB, clientID: "client-b", at: at)
        return .succeeded(.recorded, steps: [])
    }
    #expect(sent == ["a"])
    #expect(asks.queued.entries.map(\.request.ref) == ["new"] && asks.caughtUp == nil)
}

/// An answer taken under one pairing settles nothing once another began while it went.
@MainActor @Test func anAnswerFromAnEarlierPairingSettlesNothing() throws {
    let asks = ThreadAsks(cache: nil)
    let read = try ThreadRead.parsed(wireText("../e2e/lab_asks.json"))
    asks.items.apply(.succeeded(read, at))
    let shown = try #require(asks.voiceAsks.first)
    let pairing = asks.pairing
    asks.startOver()
    asks.items.apply(.succeeded(read, at))
    asks.keepAnswered(shown, by: AnswerRequest(ref: shown.ref, options: ["a"]), at: at, pairing: pairing)
    #expect(asks.voiceAsks.contains { $0.ref == shown.ref })
    asks.keepAnswered(shown, by: AnswerRequest(ref: shown.ref, options: ["a"]), at: at, pairing: asks.pairing)
    #expect(!asks.voiceAsks.contains { $0.ref == shown.ref })
}

/// His words from the thread carry the asks on screen (at most 20, the latest seen kept), so Life knows which card he
/// means; a row that left is not sent, unless another row of the same ask is still on screen.
@MainActor @Test func theThreadScreenNamesTheAsksOnScreen() {
    let asks = ThreadAsks(cache: cache())
    #expect(asks.threadScreen.visible == nil)
    let rows = (0..<22).map { _ in UUID() }
    for i in 0..<22 { asks.show("card/\(i)", row: rows[i], isShown: true) }
    asks.show("card/21", row: rows[21], isShown: false)
    asks.show("card/0", row: rows[0], isShown: true)
    #expect(asks.threadScreen.visible == (2..<21).map { "card/\($0)" } + ["card/0"])
    // The same ask shown twice: one row leaving keeps it while the other stays.
    let twice = UUID()
    asks.show("card/0", row: twice, isShown: true)
    asks.show("card/0", row: rows[0], isShown: false)
    #expect(asks.threadScreen.visible?.last == "card/0")
    #expect(asks.threadScreen.tab == "thread")
}

/// Across a cold start, queued answers persisted under one client ID at a shared loopback origin are never replayed
/// to a different client ID at that same origin, nor are legacy entries that lack a client ID.
@MainActor @Test func aColdStartFlushRefusesQueuedAnswersFromAnotherClientAtTheSameOrigin() async throws {
    let kept = cache()
    let loopback = testURL("http://127.0.0.1:4242")
    let firstLaunch = ThreadAsks(cache: kept)
    firstLaunch.queue(AnswerRequest(ref: "old_card", options: ["send"]), origin: loopback, clientID: "client-a", at: at)

    // Cold-start relaunch paired to a different Mac sharing the same loopback origin.
    let secondLaunch = ThreadAsks(cache: kept)
    var sent: [String] = []
    await secondLaunch.flush(origin: loopback, clientID: "client-b") { entry in
        sent.append(entry.request.ref)
        return .succeeded(.recorded, steps: [])
    }
    #expect(sent.isEmpty)
    #expect(secondLaunch.queued.entries.isEmpty)
    #expect(secondLaunch.caughtUp == ThreadAsks.Catchup(sent: 0, dropped: 1))

    // Legacy persisted entry with no `clientID` is also refused and dropped rather than replayed.
    let legacyCache = cache()
    let legacyJSON = """
        {"entries":[{"request":{"ref":"legacy_card","options":["done"]},"key":"k1","origin":"http://127.0.0.1:4242","at":1800000000}]}
        """
    legacyCache.store(legacyJSON, key: "queued_answers")
    let legacyLaunch = ThreadAsks(cache: legacyCache)
    #expect(legacyLaunch.queued.entries.count == 1 && legacyLaunch.queued.entries[0].clientID == nil)
    var legacySent: [String] = []
    await legacyLaunch.flush(origin: loopback, clientID: "client-b") { entry in
        legacySent.append(entry.request.ref)
        return .succeeded(.recorded, steps: [])
    }
    #expect(legacySent.isEmpty)
    #expect(legacyLaunch.queued.entries.isEmpty)
    #expect(legacyLaunch.caughtUp == ThreadAsks.Catchup(sent: 0, dropped: 1))

    // Queued Later (with custom `until`) and draft revision (`revise`) round-trip cleanly across cold start without
    // losing their payload fields.
    let roundTripCache = cache()
    let laterRequest = AnswerRequest.later("later_card", until: at.addingTimeInterval(3600))
    let reviseRequest = AnswerRequest.revising("revise_card", "Make it warmer")
    let beforeCrash = ThreadAsks(cache: roundTripCache)
    beforeCrash.queue(laterRequest, origin: loopback, clientID: "client-b", at: at)
    beforeCrash.queue(reviseRequest, origin: loopback, clientID: "client-b", at: at)

    let afterCrash = ThreadAsks(cache: roundTripCache)
    var replayed: [AnswerRequest] = []
    await afterCrash.flush(origin: loopback, clientID: "client-b") { entry in
        replayed.append(entry.request)
        return .succeeded(.recorded, steps: [])
    }
    #expect(replayed == [laterRequest, reviseRequest])
}

/// Reopening Edit while the previous Cancel's hand-back is still in flight waits for the hand-back to finish before
/// reacquiring the hold so Life never rejects the second hold or stays the holder while the owner edits.
@MainActor @Test func reopeningDraftEditDuringHandBackWaitsThenReacquires() async throws {
    let asks = ThreadAsks(cache: nil)
    let holds = Holds()
    var releasePaused: CheckedContinuation<Bool, Never>?
    var handBackStarted = false
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        if !isHis, !handBackStarted {
            handBackStarted = true
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))
    asks.beginDraftEdit(edit)
    for _ in 0..<50 where holds.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true"])

    asks.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false"])

    // Reopen Edit while hand-back is paused: must not fire a concurrent hold yet.
    asks.beginDraftEdit(edit)
    try await Task.sleep(for: .milliseconds(30))
    #expect(holds.calls == ["m_1:true", "m_1:false"])

    // Finish hand-back: the reopened Edit now acquires the hold cleanly.
    releasePaused?.resume(returning: true)
    for _ in 0..<50 where holds.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false", "m_1:true"])
}

/// Cancelling a hand edit while its hold is still in flight and then opening "Change something…" (`.byWords`, which
/// owns no hold) on the same draft still releases the matter once the paused hold finishes.
@MainActor @Test func cancellingHandEditThenOpeningByWordsStillReleasesMatter() async throws {
    let asks = ThreadAsks(cache: nil)
    let holds = Holds()
    var holdPaused: CheckedContinuation<Bool, Never>?
    var holdStarted = false
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        if isHis, !holdStarted {
            holdStarted = true
            return await withCheckedContinuation { holdPaused = $0 }
        }
        return true
    }
    let byHand = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))
    let byWords = ThreadAsks.DraftEdit(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byWords)

    asks.beginDraftEdit(byHand)
    for _ in 0..<50 where !holdStarted { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    asks.beginDraftEdit(byWords)

    holdPaused?.resume(returning: true)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false"])
}

/// Pausing the first hold, cancelling, reopening the hand edit (which reuses the hold), committing changed text, and
/// then resuming the hold keeps the single hold and performs zero hand-backs.
@MainActor @Test func committingReopenedHandEditCancelsPendingHandBack() async throws {
    let asks = ThreadAsks(cache: nil)
    let holds = Holds()
    var holdPaused: CheckedContinuation<Bool, Never>?
    var holdStarted = false
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        if isHis, !holdStarted {
            holdStarted = true
            return await withCheckedContinuation { holdPaused = $0 }
        }
        return true
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))

    asks.beginDraftEdit(edit)
    for _ in 0..<50 where !holdStarted { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    asks.beginDraftEdit(edit)
    #expect(asks.commitDraftEdit("See you at 9") == .editing("dec_1", to: "See you at 9"))

    holdPaused?.resume(returning: true)
    try await Task.sleep(for: .milliseconds(40))
    #expect(holds.calls == ["m_1:true"])
}

/// Pausing an already-sent hand-back, reopening Edit, and committing changed text before the hand-back completes
/// orders the commit after the hand-back finishes and does not reacquire the hold after commit.
@MainActor @Test func committingReopenedDraftWaitsForInFlightHandBack() async throws {
    let asks = ThreadAsks(cache: nil)
    let events = Holds()
    var releasePaused: CheckedContinuation<Bool, Never>?
    var handBackStarted = false
    asks.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        if !isHis, !handBackStarted {
            handBackStarted = true
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))

    asks.beginDraftEdit(edit)
    for _ in 0..<50 where events.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }

    // Reopen Edit while hand-back is paused, cancel, reopen a second time, then commit via the production
    // `waitForHandBackAndCommit` path (which waits BEFORE committing, so the edit stays active across the wait).
    asks.beginDraftEdit(edit)
    asks.cancelDraftEdit()
    asks.beginDraftEdit(edit)
    asks.draftEditWords = "See you at 9"
    let submission = try #require(asks.captureDraftEditSubmission())
    let submit = Task { @MainActor in
        if let request = await asks.waitForHandBackAndCommit(submission) {
            events.calls.append("commit:\(request.edit ?? "")")
        }
    }
    try await Task.sleep(for: .milliseconds(30))
    #expect(events.calls == ["m_1:true", "m_1:false"])

    // Resume hand-back: commit runs after release, with no stray hold reacquisition.
    releasePaused?.resume(returning: true)
    await submit.value
    try await Task.sleep(for: .milliseconds(30))
    #expect(events.calls == ["m_1:true", "m_1:false", "commit:See you at 9"])
}

/// Cancelling a held draft edit while offline keeps the hand-back pending even across an offline reopen + second
/// cancel and across app termination/relaunch, retrying on reconnect only for its original `(origin, clientID)`.
@MainActor @Test func offlineCancelRetriesMatterHandBackOnReconnect() async throws {
    let kept = cache()
    let asks = ThreadAsks(cache: kept)
    asks.pairingIdentity = { (lifeA, "client-a") }
    let events = Holds()
    var reachable = true
    asks.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis):\(reachable)")
        return reachable
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))

    // Acquire hold online, then disconnect, cancel, reopen offline (hold fails), and cancel again.
    asks.beginDraftEdit(edit)
    for _ in 0..<50 where events.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    reachable = false
    asks.cancelDraftEdit()
    for _ in 0..<50 where events.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    asks.beginDraftEdit(edit)
    for _ in 0..<50 where events.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    try await Task.sleep(for: .milliseconds(20))
    #expect(events.calls == ["m_1:true:true", "m_1:false:false", "m_1:true:false"])

    // Simulate app termination and cold-start relaunch before reconnect: persisted hand-back still flushes to Mac.
    let relaunched = ThreadAsks(cache: kept)
    let relaunchedEvents = Holds()
    relaunched.holdMatter = { matter, isHis in
        relaunchedEvents.calls.append("\(matter):\(isHis)")
        return true
    }
    await relaunched.flushPendingHandBacks(origin: lifeA, clientID: "client-a")
    #expect(relaunchedEvents.calls == ["m_1:false"])
    // Subsequent flush is a no-op once confirmed.
    await relaunched.flushPendingHandBacks(origin: lifeA, clientID: "client-a")
    #expect(relaunchedEvents.calls == ["m_1:false"])

    // Write-ahead persistence: pausing the release, reopening the draft while offline (both release and new hold fail),
    // and committing offline leaves in-memory and relaunched reconnect flushing the exact same release once.
    let kept2 = cache()
    let live = ThreadAsks(cache: kept2)
    live.pairingIdentity = { (lifeA, "client-a") }
    var releasePaused: CheckedContinuation<Bool, Never>?
    var pauseRelease = true
    var liveOnline = true
    let liveEvents = Holds()
    live.holdMatter = { matter, isHis in
        liveEvents.calls.append("\(matter):\(isHis)")
        if !isHis, pauseRelease {
            pauseRelease = false
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return liveOnline
    }
    live.beginDraftEdit(edit)
    for _ in 0..<50 where liveEvents.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    liveOnline = false
    live.cancelDraftEdit()
    for _ in 0..<50 where releasePaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    // Reopen while release is in flight, then fail release + new hold, and commit offline.
    live.beginDraftEdit(edit)
    releasePaused?.resume(returning: false)
    for _ in 0..<50 where liveEvents.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    live.draftEditWords = "Offline edit"
    #expect(live.commitDraftEdit() == .editing("dec_1", to: "Offline edit"))
    // Both a cold relaunch and same-process reconnect flush the exact same release once.
    let relaunched2 = ThreadAsks(cache: kept2)
    let relaunched2Events = Holds()
    relaunched2.holdMatter = { matter, isHis in
        relaunched2Events.calls.append("\(matter):\(isHis)")
        return true
    }
    await relaunched2.flushPendingHandBacks(origin: lifeA, clientID: "client-a")
    #expect(relaunched2Events.calls == ["m_1:false"])
    liveOnline = true
    await live.flushPendingHandBacks(origin: lifeA, clientID: "client-a")
    #expect(liveEvents.calls == ["m_1:true", "m_1:false", "m_1:true", "m_1:false"])

    // Lost-reply hand-back decoded through `MatterHolderAnswer`: `{"done":[]}` confirms an already-released matter
    // (removing the retry so a later manual hold is never undone), while `isWritten` stays false for acquiring holds.
    #expect(!MatterHolderAnswer.isWritten(#"{"done":[]}"#))
    #expect(MatterHolderAnswer.isConfirmed(#"{"done":[]}"#))
    #expect(MatterHolderAnswer.isConfirmed(#"{"done":[{"id":"m_1","rev":2}]}"#))
    #expect(!MatterHolderAnswer.isConfirmed("Not done: no matter m_1."))
    let lostReplyCache = cache()
    let lostReply = ThreadAsks(cache: lostReplyCache)
    lostReply.pairingIdentity = { (lifeA, "client-a") }
    var responses = [#"{"done":[{"id":"m_1","rev":1}]}"#, "network error", #"{"done":[]}"#]
    let lostEvents = Holds()
    lostReply.holdMatter = { matter, isHis in
        let reply = responses.isEmpty ? #"{"done":[]}"# : responses.removeFirst()
        lostEvents.calls.append("\(matter):\(isHis)")
        return isHis ? MatterHolderAnswer.isWritten(reply) : MatterHolderAnswer.isConfirmed(reply)
    }
    lostReply.beginDraftEdit(edit)
    for _ in 0..<50 where lostEvents.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    lostReply.cancelDraftEdit()
    for _ in 0..<50 where lostEvents.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    await lostReply.flushPendingHandBacks(origin: lifeA, clientID: "client-a")
    await lostReply.flushPendingHandBacks(origin: lifeA, clientID: "client-a")
    #expect(lostEvents.calls == ["m_1:true", "m_1:false", "m_1:false"])
}

/// Overlapping foreground and reachability flushes with two pending matters (A and B) serialize cleanly so B is
/// released exactly once even while A is paused in flight.
@MainActor @Test func overlappingHandBackFlushesReleaseEachPendingMatterOnce() async throws {
    let asks = ThreadAsks(cache: nil)
    asks.pairingIdentity = { (lifeA, "client-a") }
    var online = true
    var pauseFirstFlush = false
    var firstFlushPaused: CheckedContinuation<Bool, Never>?
    let events = Holds()
    asks.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis):\(online)")
        if !isHis, online, pauseFirstFlush {
            pauseFirstFlush = false
            return await withCheckedContinuation { firstFlushPaused = $0 }
        }
        return online
    }
    let editA = ThreadAsks.DraftEdit(
        ref: "dec_a", title: "A", matter: "m_a", kind: .byHand(originalText: "Text A"))
    let editB = ThreadAsks.DraftEdit(
        ref: "dec_b", title: "B", matter: "m_b", kind: .byHand(originalText: "Text B"))

    // Acquire holds on A and B online, then disconnect and cancel both.
    asks.beginDraftEdit(editA)
    for _ in 0..<50 where events.calls.count < 1 { try await Task.sleep(for: .milliseconds(10)) }
    online = false
    asks.cancelDraftEdit()
    for _ in 0..<50 where events.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    online = true
    asks.beginDraftEdit(editB)
    for _ in 0..<50 where events.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    online = false
    asks.cancelDraftEdit()
    for _ in 0..<50 where events.calls.count < 4 { try await Task.sleep(for: .milliseconds(10)) }

    // Reconnect and start two overlapping flushes with the first release paused.
    online = true
    pauseFirstFlush = true
    let flush1 = Task { @MainActor in await asks.flushPendingHandBacks(origin: lifeA, clientID: "client-a") }
    for _ in 0..<50 where firstFlushPaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    let flush2 = Task { @MainActor in await asks.flushPendingHandBacks(origin: lifeA, clientID: "client-a") }
    await flush2.value
    firstFlushPaused?.resume(returning: true)
    await flush1.value

    let onlineReleases = events.calls.filter { $0.hasSuffix(":false:true") }.sorted()
    #expect(onlineReleases == ["m_a:false:true", "m_b:false:true"])
}

/// Cold-launch recovery via `flushAll` sends a persisted hand-back BEFORE a newer persisted offline draft edit on the
/// same matter, leaving the owner as the final holder on the Mac.
@MainActor @Test func coldLaunchFlushAllOrdersHandBackBeforeNewerOfflineDraftEdit() async throws {
    let kept = cache()
    let beforeCrash = ThreadAsks(cache: kept)
    beforeCrash.pairingIdentity = { (lifeA, "client-a") }
    var online = true
    let setupEvents = Holds()
    beforeCrash.holdMatter = { matter, isHis in
        setupEvents.calls.append("\(matter):\(isHis)")
        return online
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))

    // 1. Hold online, disconnect, cancel (persists pending hand-back), then queue a newer offline draft edit.
    beforeCrash.beginDraftEdit(edit)
    for _ in 0..<50 where setupEvents.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    online = false
    beforeCrash.cancelDraftEdit()
    for _ in 0..<50 where setupEvents.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    beforeCrash.queue(.editing("dec_1", to: "See you at 9"), origin: lifeA, clientID: "client-a", at: at)

    // 2. Cold launch restores BOTH queues: overlapping `flushAll` calls serialize, a failed hand-back keeps the
    // dependent queued edit waiting, and a subsequent retry releases first then submits the edit (final holder: owner).
    let relaunched = ThreadAsks(cache: kept)
    var macHolder = "owner"
    let macLog = Holds()
    var pauseFirstRelease = true
    var firstReleasePaused: CheckedContinuation<MatterHoldOutcome, Never>?
    relaunched.holdMatterOutcome = { matter, isHis in
        if !isHis, pauseFirstRelease {
            pauseFirstRelease = false
            return await withCheckedContinuation { firstReleasePaused = $0 }
        }
        macHolder = isHis ? "owner" : "life"
        macLog.calls.append("hold:\(matter):\(macHolder)")
        return .written
    }
    let sendAnswer: (QueuedAnswers.Entry) async -> ActionState<ActionProof> = { entry in
        if entry.request.edit != nil {
            macHolder = "owner"
            macLog.calls.append("edit:\(entry.request.ref):owner")
        }
        return .succeeded(.recorded, steps: [])
    }
    let flush1 = Task { @MainActor in await relaunched.flushAll(origin: lifeA, clientID: "client-a", send: sendAnswer) }
    for _ in 0..<50 where firstReleasePaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    // Overlapping second `flushAll` while first is paused on hand-back must NOT overtake and send the edit.
    await relaunched.flushAll(origin: lifeA, clientID: "client-a", send: sendAnswer)
    #expect(macLog.calls.isEmpty)
    // First release fails -> queued draft edit stays queued (never sent before its older release is confirmed).
    firstReleasePaused?.resume(returning: .failed)
    await flush1.value
    #expect(macLog.calls.isEmpty && relaunched.queued.entries.count == 1)
    // Next retry succeeds -> hand-back runs first, then edit -> final holder is owner.
    await relaunched.flushAll(origin: lifeA, clientID: "client-a", send: sendAnswer)
    #expect(macLog.calls == ["hold:m_1:life", "edit:dec_1:owner"])
    #expect(macHolder == "owner")

    // 3. Pairing change while `flushAll` awaits a paused hand-back never touches answers queued under the new pairing.
    let keptPairing = cache()
    let beforeRepair = ThreadAsks(cache: keptPairing)
    beforeRepair.pairingIdentity = { (lifeA, "client-a") }
    var onlineRepair = true
    beforeRepair.holdMatterOutcome = { _, _ in onlineRepair ? .written : .failed }
    beforeRepair.beginDraftEdit(edit)
    try await Task.sleep(for: .milliseconds(20))
    onlineRepair = false
    beforeRepair.cancelDraftEdit()
    try await Task.sleep(for: .milliseconds(30))
    var repairPaused: CheckedContinuation<MatterHoldOutcome, Never>?
    beforeRepair.holdMatterOutcome = { _, _ in await withCheckedContinuation { repairPaused = $0 } }
    let staleFlush = Task { @MainActor in
        await beforeRepair.flushAll(origin: lifeA, clientID: "client-a") { _ in .succeeded(.recorded, steps: []) }
    }
    for _ in 0..<50 where repairPaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    beforeRepair.startOver()
    beforeRepair.queue(
        AnswerRequest(ref: "new_pairing_card", options: ["yes"]), origin: lifeB, clientID: "client-b", at: at)
    repairPaused?.resume(returning: .written)
    await staleFlush.value
    #expect(beforeRepair.queued.entries.count == 1 && beforeRepair.queued.entries[0].request.ref == "new_pairing_card")
}

/// An edit that finds the matter already held (`.alreadyInState`) or fails to confirm acquisition (`.failed`) never
/// hands back the matter on Cancel, protecting manual holds even after relaunch, and clears its cached acquisition so
/// a subsequent edit after manual hand-back reacquires cleanly.
@MainActor @Test func alreadyHeldOrUnconfirmedHoldProtectsManualHoldAndClearsCache() async throws {
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))

    let asks = ThreadAsks(cache: nil)
    let events = Holds()
    var outcomes: [MatterHoldOutcome] = [.alreadyInState, .written, .written]
    asks.holdMatterOutcome = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        return outcomes.isEmpty ? .written : outcomes.removeFirst()
    }
    // 1. First edit sees `.alreadyInState` (owner already held manually): Cancel does NOT hand back, and clears the
    // cached acquisition so the next edit reacquires fresh after the owner hands the matter back to Life.
    asks.beginDraftEdit(edit)
    for _ in 0..<50 where events.calls.count < 1 { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    try await Task.sleep(for: .milliseconds(30))
    #expect(events.calls == ["m_1:true"])

    asks.beginDraftEdit(edit)
    for _ in 0..<50 where events.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    for _ in 0..<50 where events.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(events.calls == ["m_1:true", "m_1:true", "m_1:false"])

    // 2. Lost reply on initial hold (`.failed`): without proof this edit acquired the hold, Cancel does NOT release a
    // potentially manual hold.
    let failedAsks = ThreadAsks(cache: nil)
    let failedEvents = Holds()
    failedAsks.holdMatterOutcome = { matter, isHis in
        failedEvents.calls.append("\(matter):\(isHis)")
        return .failed
    }
    failedAsks.beginDraftEdit(edit)
    for _ in 0..<50 where failedEvents.calls.count < 1 { try await Task.sleep(for: .milliseconds(10)) }
    failedAsks.cancelDraftEdit()
    try await Task.sleep(for: .milliseconds(30))
    #expect(failedEvents.calls == ["m_1:true"])
}

/// A pairing change (`startOver`) while an earlier hand-back is paused cancels any queued hand-back behind it so the
/// old matter is never handed back to the newly paired Mac.
@MainActor @Test func pairingChangeCancelsDelayedHandBack() async throws {
    let asks = ThreadAsks(cache: nil)
    let events = Holds()
    var holdPaused: CheckedContinuation<Bool, Never>?
    var holdStarted = false
    asks.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        if isHis, !holdStarted {
            holdStarted = true
            return await withCheckedContinuation { holdPaused = $0 }
        }
        return true
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))

    asks.beginDraftEdit(edit)
    for _ in 0..<50 where !holdStarted { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    // Re-pair before the paused hold finishes and before the hand-back runs.
    asks.startOver()
    holdPaused?.resume(returning: true)
    try await Task.sleep(for: .milliseconds(40))
    #expect(events.calls == ["m_1:true"])
}

/// Switching between two drafts (A -> B -> A) while A's hold is still in flight preserves A's pending acquisition so
/// reopening A reuses its token and cancels A's release instead of handing A back while A is still open.
@MainActor @Test func switchingDraftsABAThenResumingHoldKeepsMatterAHeld() async throws {
    let asks = ThreadAsks(cache: nil)
    let events = Holds()
    var holdAPaused: CheckedContinuation<Bool, Never>?
    var holdAStarted = false
    asks.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        if matter == "m_a", isHis, !holdAStarted {
            holdAStarted = true
            return await withCheckedContinuation { holdAPaused = $0 }
        }
        return true
    }
    let editA = ThreadAsks.DraftEdit(
        ref: "dec_a", title: "Reply A", matter: "m_a", kind: .byHand(originalText: "Text A"))
    let editB = ThreadAsks.DraftEdit(
        ref: "dec_b", title: "Reply B", matter: "m_b", kind: .byHand(originalText: "Text B"))

    asks.beginDraftEdit(editA)
    for _ in 0..<50 where !holdAStarted { try await Task.sleep(for: .milliseconds(10)) }
    // Switch to B, then back to A while A's initial hold is still paused.
    asks.beginDraftEdit(editB)
    for _ in 0..<50 where !events.calls.contains("m_b:true") { try await Task.sleep(for: .milliseconds(10)) }
    asks.beginDraftEdit(editA)

    holdAPaused?.resume(returning: true)
    for _ in 0..<50 where !events.calls.contains("m_b:false") { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(30))
    // B was held and released; A was held once and NEVER released while open.
    #expect(events.calls.contains("m_a:true"))
    #expect(!events.calls.contains("m_a:false"))
    #expect(events.calls.contains("m_b:true"))
    #expect(events.calls.contains("m_b:false"))
}

/// A queued answer whose card is currently busy (another action running on that card) is retained in the queue for
/// retry rather than dropped.
@MainActor @Test func flushRetainsQueuedEntryWhenCardIsBusy() async {
    let asks = ThreadAsks(cache: nil)
    asks.queue(AnswerRequest(ref: "busy_card", options: ["send"]), origin: lifeA, clientID: "client-a", at: at)
    await asks.flush(origin: lifeA, clientID: "client-a") { _ in .running(steps: [], limit: nil) }
    #expect(asks.queued.entries.count == 1 && asks.queued.entries[0].request.ref == "busy_card")
    #expect(asks.caughtUp == nil)
}

/// Submitting a hand edit while another answer (e.g., a foreground notification Later) is already running — either
/// before commit starts or starting during an in-flight matter hand-back — preserves the visible `draftEditWords`
/// and keeps `draftEdit` open until the competing answer finishes and commit is accepted.
@MainActor @Test func committingDraftEditWhileAnotherAnswerRunsKeepsEditOpen() async throws {
    let asks = ThreadAsks(cache: nil)
    var releasePaused: CheckedContinuation<Bool, Never>?
    var handBackStarted = false
    asks.holdMatter = { _, isHis in
        if !isHis, !handBackStarted {
            handBackStarted = true
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))

    // Timing 1: competing answer already running when commit is attempted -> visible `draftEditWords` preserved.
    asks.beginDraftEdit(edit)
    #expect(asks.draftEditWords == "See you at 8")
    asks.draftEditWords = "See you at 9"
    #expect(asks.commitDraftEdit(isCardBusy: true) == nil)
    #expect(asks.draftEdit == edit && asks.draftEditWords == "See you at 9")

    // Timing 2: competing answer starts while waiting for an in-flight hand-back -> `draftEdit` never closes and
    // `draftEditWords` still holds the exact submitted text (never reverted to originalText or cleared).
    asks.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }
    asks.beginDraftEdit(edit)
    asks.draftEditWords = "See you at 10"
    let busy = Holds()
    let submit = Task { @MainActor () -> AnswerRequest? in
        await asks.waitForMatterHandBack(edit.matter)
        return asks.commitDraftEdit(isCardBusy: !busy.calls.isEmpty)
    }
    try await Task.sleep(for: .milliseconds(20))
    busy.calls.append("later")
    releasePaused?.resume(returning: true)
    #expect(await submit.value == nil)
    #expect(asks.draftEdit == edit && asks.draftEditWords == "See you at 10")

    // Once the competing answer finishes, committing from `draftEditWords` succeeds and clears the field.
    #expect(asks.commitDraftEdit(isCardBusy: false) == .editing("dec_1", to: "See you at 10"))
    #expect(asks.draftEdit == nil && asks.draftEditWords.isEmpty)
}

/// Changing the visible words OR cancelling and reopening the same draft while a pending submission awaits an
/// in-flight hand-back aborts that stale submission, leaving the newer edit open, its words intact, and the matter
/// held on the Mac so Life never redrafts underneath the open editor.
@MainActor @Test func pendingDraftSubmissionAbortsIfWordsChangeOrEditReopensDuringHandBack() async throws {
    let asks = ThreadAsks(cache: nil)
    let events = Holds()
    var releasePaused: CheckedContinuation<Bool, Never>?
    var pauseNextRelease = true
    asks.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        if !isHis, pauseNextRelease {
            pauseNextRelease = false
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = ThreadAsks.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(originalText: "See you at 8"))

    // 1. Owner edits text during hand-back wait -> production `waitForHandBackAndCommit` aborts, keeps the newer words
    // open, and reacquires the matter hold so Life does not redraft underneath the open editor.
    asks.beginDraftEdit(edit)
    asks.cancelDraftEdit()
    for _ in 0..<50 where releasePaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    asks.beginDraftEdit(edit)
    asks.draftEditWords = "See you at 9"
    let firstTap = try #require(asks.captureDraftEditSubmission())
    let firstSubmit = Task { @MainActor () -> AnswerRequest? in
        await asks.waitForHandBackAndCommit(firstTap)
    }
    try await Task.sleep(for: .milliseconds(20))
    asks.draftEditWords = "See you at 10"
    releasePaused?.resume(returning: true)
    releasePaused = nil
    #expect(await firstSubmit.value == nil)
    for _ in 0..<50 where events.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(asks.draftEdit == edit && asks.draftEditWords == "See you at 10")
    #expect(events.calls == ["m_1:true", "m_1:false", "m_1:true"])

    // 2. Owner cancels and reopens the exact same draft during hand-back wait -> stale session aborts.
    pauseNextRelease = true
    asks.cancelDraftEdit()
    for _ in 0..<50 where releasePaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    asks.beginDraftEdit(edit)
    asks.draftEditWords = "See you at 11"
    let secondTap = try #require(asks.captureDraftEditSubmission())
    let secondSubmit = Task { @MainActor () -> AnswerRequest? in
        await asks.waitForHandBackAndCommit(secondTap)
    }
    try await Task.sleep(for: .milliseconds(20))
    asks.cancelDraftEdit()
    asks.beginDraftEdit(edit)
    asks.draftEditWords = "See you at 11"
    releasePaused?.resume(returning: true)
    #expect(await secondSubmit.value == nil)
    #expect(asks.draftEdit == edit && asks.draftEditWords == "See you at 11")
}

/// "Change something…" goes through the Ask Life field: no matter held, his words go as `revise` and stay shown as on
/// their way until Life answers.
@MainActor @Test func aChangeByWordsGoesThroughTheFieldAsARevise() {
    let asks = ThreadAsks(cache: nil)
    var held: [String] = []
    asks.holdMatter = { matter, _ in
        held.append(matter)
        return true
    }
    asks.beginDraftEdit(.init(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byWords))
    #expect(asks.commitDraftEdit(" ") == nil && asks.draftEdit != nil)
    #expect(asks.commitDraftEdit("Make it warmer") == .revising("dec_1", "Make it warmer"))
    #expect(asks.draftEdit == nil && asks.sentChange == .init(ref: "dec_1", words: "Make it warmer"))
    asks.changeSettled("dec_1")
    #expect(asks.sentChange == nil && held.isEmpty)
}
