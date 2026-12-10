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
    let asks = ThreadCards(cache: kept)
    asks.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    asks.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeB, clientID: "client-b", at: at)
    asks.queue(AnswerRequest(ref: "c", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    #expect(ThreadCards(cache: kept).queued.entries.map(\.request.ref) == ["a", "b", "c"])
    var sent: [String] = []
    await asks.flush(origin: lifeA, clientID: "client-a") { entry in
        sent.append(entry.request.ref)
        return entry.request.ref == "a"
            ? .succeeded(.recorded, steps: [])
            : .failed(ActionFailure(reason: "Not now", retry: .allowed), steps: [])
    }
    #expect(sent == ["a", "c"])
    #expect(asks.queued.entries.map(\.request.ref) == ["c"] && asks.isQueued("c"))
    #expect(asks.caughtUp == ThreadCards.Catchup(sent: 1, dropped: 1))
    #expect(ThreadCards(cache: kept).queued.entries.map(\.request.ref) == ["c"])
}

/// Another Life, or none: nothing of the last one's asks or answers stays, and an edit's hold under way is let go.
@MainActor @Test func startingOverForgetsEveryAskAndAnswer() throws {
    let asks = ThreadCards(cache: cache())
    let read = try ThreadRead.parsed(wireText("life/read_thread.json"))
    asks.items.apply(.succeeded(read, at))
    asks.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    let page = UUID()
    asks.registerOpenedAsk(id: page)
    asks.changeOpenedAsk(id: page, .open("a"))
    (asks.naming, asks.namingWords) = ("a", "Cla")
    asks.beginDraftEdit(.init(ref: "a", title: "Reply", matter: nil, kind: .byWords))
    _ = asks.commitDraftEdit("Shorter")
    #expect(asks.sentChange != nil)
    asks.beginDraftEdit(.init(ref: "a", title: "Reply", matter: nil, kind: .byHand(original: ["Hi"])))
    asks.show("a", row: UUID(), isShown: true)
    asks.startOver()
    #expect(asks.threadScreen(onTop: []).visible == nil)
    #expect(asks.items.value == nil && asks.queued.entries.isEmpty && asks.caughtUp == nil)
    #expect(asks.naming == nil && asks.namingWords.isEmpty && asks.draftEdit() == nil)
    #expect(asks.openRef(onTop: [page]) == nil)
    #expect(asks.sentChange == nil)
    #expect(read.asks.allSatisfy { asks.ask($0.ref) == nil })
}

/// His edit of a draft holds its matter while open; unchanged, it hands the matter back and sends nothing; changed,
/// it is the answer replacing the card with his exact text.
@MainActor @Test func aDraftEditHoldsItsMatterAndSendsOnlyAChange() async throws {
    let asks = ThreadCards(cache: nil)
    let holds = Holds()
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return true
    }
    let edit = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))
    asks.beginDraftEdit(edit)
    #expect(asks.commitDraftEdit("  ") == nil && asks.draftEdit() == edit)
    #expect(asks.commitDraftEdit("See you at 8 ") == nil && asks.draftEdit() == nil)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false"])
    asks.beginDraftEdit(edit)
    #expect(asks.commitDraftEdit("See you at 9") == .editing("dec_1", bubbles: [.init(i: 0, text: "See you at 9")]))
    #expect(asks.draftEdit() == nil)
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
    let asks = ThreadCards(cache: nil)
    let holds = Holds()
    var reachable = false
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return reachable
    }
    let edit = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))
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
    let asks = ThreadCards(cache: nil)
    asks.items.apply(.succeeded(try ThreadRead.parsed(wireText("../e2e/lab_asks.json")), at))
    let first = try #require(asks.voiceAsks.first)
    asks.queue(AnswerRequest(ref: first.ref, options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    #expect(!asks.voiceAsks.contains { $0.ref == first.ref })
}

/// Another pairing while a queued answer was on its way: the old flush stops there and touches nothing of the new.
@MainActor @Test func aFlushStopsWhenThePairingChangesUnderIt() async {
    let asks = ThreadCards(cache: nil)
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
    let asks = ThreadCards(cache: nil)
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
    let asks = ThreadCards(cache: cache())
    #expect(asks.threadScreen(onTop: []).visible == nil)
    let rows = (0..<22).map { _ in UUID() }
    for i in 0..<22 { asks.show("card/\(i)", row: rows[i], isShown: true) }
    asks.show("card/21", row: rows[21], isShown: false)
    asks.show("card/0", row: rows[0], isShown: true)
    #expect(asks.threadScreen(onTop: []).visible == (2..<21).map { "card/\($0)" } + ["card/0"])
    // The same ask shown twice: one row leaving keeps it while the other stays.
    let twice = UUID()
    asks.show("card/0", row: twice, isShown: true)
    asks.show("card/0", row: rows[0], isShown: false)
    #expect(asks.threadScreen(onTop: []).visible?.last == "card/0")
    #expect(asks.threadScreen(onTop: []).tab == "thread")
}

/// Across a cold start, queued answers persisted under one client ID at a shared loopback origin are never replayed
/// to a different client ID at that same origin, nor are legacy entries that lack a client ID.
@MainActor @Test func aColdStartFlushRefusesQueuedAnswersFromAnotherClientAtTheSameOrigin() async throws {
    let kept = cache()
    let loopback = testURL("http://127.0.0.1:4242")
    let firstLaunch = ThreadCards(cache: kept)
    firstLaunch.queue(AnswerRequest(ref: "old_card", options: ["send"]), origin: loopback, clientID: "client-a", at: at)

    // Cold-start relaunch paired to a different Mac sharing the same loopback origin.
    let secondLaunch = ThreadCards(cache: kept)
    var sent: [String] = []
    await secondLaunch.flush(origin: loopback, clientID: "client-b") { entry in
        sent.append(entry.request.ref)
        return .succeeded(.recorded, steps: [])
    }
    #expect(sent.isEmpty)
    #expect(secondLaunch.queued.entries.isEmpty)
    #expect(secondLaunch.caughtUp == ThreadCards.Catchup(sent: 0, dropped: 1))

    // Legacy persisted entry with no `clientID` is also refused and dropped rather than replayed.
    let legacyCache = cache()
    let legacyJSON = """
        {"entries":[{"request":{"ref":"legacy_card","options":["done"]},"key":"k1","origin":"http://127.0.0.1:4242","at":1800000000}]}
        """
    legacyCache.store(legacyJSON, key: "queued_answers")
    let legacyLaunch = ThreadCards(cache: legacyCache)
    #expect(legacyLaunch.queued.entries.count == 1 && legacyLaunch.queued.entries[0].clientID == nil)
    var legacySent: [String] = []
    await legacyLaunch.flush(origin: loopback, clientID: "client-b") { entry in
        legacySent.append(entry.request.ref)
        return .succeeded(.recorded, steps: [])
    }
    #expect(legacySent.isEmpty)
    #expect(legacyLaunch.queued.entries.isEmpty)
    #expect(legacyLaunch.caughtUp == ThreadCards.Catchup(sent: 0, dropped: 1))

    // Queued Later (with custom `until`) and draft revision (`revise`) round-trip cleanly across cold start without
    // losing their payload fields.
    let roundTripCache = cache()
    let laterRequest = AnswerRequest.later("later_card", until: at.addingTimeInterval(3600))
    let reviseRequest = AnswerRequest.revising("revise_card", "Make it warmer")
    let beforeCrash = ThreadCards(cache: roundTripCache)
    beforeCrash.queue(laterRequest, origin: loopback, clientID: "client-b", at: at)
    beforeCrash.queue(reviseRequest, origin: loopback, clientID: "client-b", at: at)

    let afterCrash = ThreadCards(cache: roundTripCache)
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
    let asks = ThreadCards(cache: nil)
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
    let edit = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))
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
    let asks = ThreadCards(cache: nil)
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
    let byHand = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))
    let byWords = ThreadCards.DraftEdit(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byWords)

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
    let asks = ThreadCards(cache: nil)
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
    let edit = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    asks.beginDraftEdit(edit)
    for _ in 0..<50 where !holdStarted { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    asks.beginDraftEdit(edit)
    #expect(asks.commitDraftEdit("See you at 9") == .editing("dec_1", bubbles: [.init(i: 0, text: "See you at 9")]))

    holdPaused?.resume(returning: true)
    try await Task.sleep(for: .milliseconds(40))
    #expect(holds.calls == ["m_1:true"])
}

/// Pausing an already-sent hand-back, reopening Edit, and committing changed text before the hand-back completes
/// orders the commit after the hand-back finishes and does not reacquire the hold after commit.
@MainActor @Test func committingReopenedDraftWaitsForInFlightHandBack() async throws {
    let asks = ThreadCards(cache: nil)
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
    let edit = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    asks.beginDraftEdit(edit)
    for _ in 0..<50 where events.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }

    // Reopen Edit while hand-back is paused, cancel, reopen a second time, then commit via the production
    // `waitForHandBackAndCommit` path (which waits BEFORE committing, so the edit stays active across the wait).
    asks.beginDraftEdit(edit)
    asks.cancelDraftEdit()
    asks.beginDraftEdit(edit)
    asks.setDraftEditWords("See you at 9")
    let submission = try #require(asks.captureDraftEditSubmission())
    let submit = Task { @MainActor in
        if let request = await asks.waitForHandBackAndCommit(submission) {
            events.calls.append("commit:\(request.edit?.bubbles.map(\.text).joined() ?? "")")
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

/// A pairing change (`startOver`) while an earlier hand-back is paused cancels any queued hand-back behind it so the
/// old matter is never handed back to the newly paired Mac.
@MainActor @Test func pairingChangeCancelsDelayedHandBack() async throws {
    let asks = ThreadCards(cache: nil)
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
    let edit = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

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
    let asks = ThreadCards(cache: nil)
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
    let editA = ThreadCards.DraftEdit(
        ref: "dec_a", title: "Reply A", matter: "m_a", kind: .byHand(original: ["Text A"]))
    let editB = ThreadCards.DraftEdit(
        ref: "dec_b", title: "Reply B", matter: "m_b", kind: .byHand(original: ["Text B"]))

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
    let asks = ThreadCards(cache: nil)
    asks.queue(AnswerRequest(ref: "busy_card", options: ["send"]), origin: lifeA, clientID: "client-a", at: at)
    await asks.flush(origin: lifeA, clientID: "client-a") { _ in .running(steps: [], limit: nil) }
    #expect(asks.queued.entries.count == 1 && asks.queued.entries[0].request.ref == "busy_card")
    #expect(asks.caughtUp == nil)
}

/// Submitting a hand edit while another answer (e.g., a foreground notification Later) is already running — either
/// before commit starts or starting during an in-flight matter hand-back — preserves the visible `draftEditWords`
/// and keeps `draftEdit` open until the competing answer finishes and commit is accepted.
@MainActor @Test func committingDraftEditWhileAnotherAnswerRunsKeepsEditOpen() async throws {
    let asks = ThreadCards(cache: nil)
    var releasePaused: CheckedContinuation<Bool, Never>?
    var handBackStarted = false
    asks.holdMatter = { _, isHis in
        if !isHis, !handBackStarted {
            handBackStarted = true
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    // Timing 1: competing answer already running when commit is attempted -> visible `draftEditWords` preserved.
    asks.beginDraftEdit(edit)
    #expect(asks.draftEditWords() == "See you at 8")
    asks.setDraftEditWords("See you at 9")
    #expect(asks.commitDraftEdit(isCardBusy: true) == nil)
    #expect(asks.draftEdit() == edit && asks.draftEditWords() == "See you at 9")

    // Timing 2: competing answer starts while waiting for an in-flight hand-back -> `draftEdit` never closes and
    // `draftEditWords` still holds the exact submitted text (never reverted to originalText or cleared).
    asks.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }
    asks.beginDraftEdit(edit)
    asks.setDraftEditWords("See you at 10")
    let busy = Holds()
    let submit = Task { @MainActor () -> AnswerRequest? in
        await asks.waitForMatterHandBack(edit.matter)
        return asks.commitDraftEdit(isCardBusy: !busy.calls.isEmpty)
    }
    try await Task.sleep(for: .milliseconds(20))
    busy.calls.append("later")
    releasePaused?.resume(returning: true)
    #expect(await submit.value == nil)
    #expect(asks.draftEdit() == edit && asks.draftEditWords() == "See you at 10")

    // Once the competing answer finishes, committing from `draftEditWords` succeeds and clears the field.
    #expect(asks.commitDraftEdit(isCardBusy: false) == .editing("dec_1", bubbles: [.init(i: 0, text: "See you at 10")]))
    #expect(asks.draftEdit() == nil && asks.draftEditWords().isEmpty)
}

/// Changing the visible words OR cancelling and reopening the same draft while a pending submission awaits an
/// in-flight hand-back aborts that stale submission, leaving the newer edit open, its words intact, and the matter
/// held on the Mac so Life never redrafts underneath the open editor.
@MainActor @Test func pendingDraftSubmissionAbortsIfWordsChangeOrEditReopensDuringHandBack() async throws {
    let asks = ThreadCards(cache: nil)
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
    let edit = ThreadCards.DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    // 1. Owner edits text during hand-back wait -> production `waitForHandBackAndCommit` aborts, keeps the newer words
    // open, and reacquires the matter hold so Life does not redraft underneath the open editor.
    asks.beginDraftEdit(edit)
    asks.cancelDraftEdit()
    for _ in 0..<50 where releasePaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    asks.beginDraftEdit(edit)
    asks.setDraftEditWords("See you at 9")
    let firstTap = try #require(asks.captureDraftEditSubmission())
    let firstSubmit = Task { @MainActor () -> AnswerRequest? in
        await asks.waitForHandBackAndCommit(firstTap)
    }
    try await Task.sleep(for: .milliseconds(20))
    asks.setDraftEditWords("See you at 10")
    releasePaused?.resume(returning: true)
    releasePaused = nil
    #expect(await firstSubmit.value == nil)
    for _ in 0..<50 where events.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(asks.draftEdit() == edit && asks.draftEditWords() == "See you at 10")
    #expect(events.calls == ["m_1:true", "m_1:false", "m_1:true"])

    // 2. Owner cancels and reopens the exact same draft during hand-back wait -> stale session aborts.
    pauseNextRelease = true
    asks.cancelDraftEdit()
    for _ in 0..<50 where releasePaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    asks.beginDraftEdit(edit)
    asks.setDraftEditWords("See you at 11")
    let secondTap = try #require(asks.captureDraftEditSubmission())
    let secondSubmit = Task { @MainActor () -> AnswerRequest? in
        await asks.waitForHandBackAndCommit(secondTap)
    }
    try await Task.sleep(for: .milliseconds(20))
    asks.cancelDraftEdit()
    asks.beginDraftEdit(edit)
    asks.setDraftEditWords("See you at 11")
    releasePaused?.resume(returning: true)
    #expect(await secondSubmit.value == nil)
    #expect(asks.draftEdit() == edit && asks.draftEditWords() == "See you at 11")
}

/// "Change something…" goes through the Ask Life field: no matter held, his words go as `revise` and stay shown as on
/// their way until Life answers.
@MainActor @Test func aChangeByWordsGoesThroughTheFieldAsARevise() {
    let asks = ThreadCards(cache: nil)
    var held: [String] = []
    asks.holdMatter = { matter, _ in
        held.append(matter)
        return true
    }
    asks.beginDraftEdit(.init(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byWords))
    #expect(asks.commitDraftEdit(" ") == nil && asks.draftEdit() != nil)
    #expect(asks.commitDraftEdit("Make it warmer") == .revising("dec_1", "Make it warmer"))
    #expect(asks.draftEdit() == nil && asks.sentChange == .init(ref: "dec_1", words: "Make it warmer"))
    asks.changeSettled("dec_1")
    #expect(asks.sentChange == nil && held.isEmpty)
}

/// Regression case `opened-ask-order-from-door`: the top Ask page is the door's newest one mounted, whatever order the
/// pages mounted in.
@MainActor @Test func theTopAskPageIsTheDoorsNewest() {
    let asks = ThreadCards(cache: cache())
    let (below, above) = (UUID(), UUID())
    asks.registerOpenedAsk(id: above, isCard: false)
    asks.changeOpenedAsk(id: above, .open("obs_above"))
    asks.registerOpenedAsk(id: below, isCard: false)
    asks.changeOpenedAsk(id: below, .open("obs_below"))
    #expect(asks.openRef(onTop: [below, above]) == "obs_above")
    #expect(asks.threadScreen(onTop: [below, above]).open == "obs_above")
    #expect(asks.openRef(onTop: [below]) == "obs_below")
}

/// Regression case `composer-words-per-owner` (Kit half, draft edits): one edit per card ref wherever it shows. The same
/// card opened in Life's field then on its chat page is one edit, moved with its words and session, its matter held
/// once and handed back once, when that edit ends; each field holds at most one edit.
@MainActor @Test func aCardOpenInLifeThenOnItsChatPageIsOneEditMovedWithItsWords() async throws {
    let asks = ThreadCards(cache: nil)
    let holds = Holds()
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return true
    }
    let chat = ChatPageTarget.chat(ChatRef(source: "whatsapp", key: "mira"))
    let edit = ThreadCards.DraftEdit(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["Hi"]))
    asks.beginDraftEdit(edit)
    asks.setDraftEditWords("Hi Mira, see you at 8")
    for _ in 0..<50 where holds.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    let session = try #require(asks.draftEdits["dec_1"]?.session)

    asks.beginDraftEdit(edit, in: chat)
    #expect(asks.draftEdits.count == 1 && asks.draftEdit() == nil && asks.draftEdit(in: chat) == edit)
    #expect(asks.draftEditWords(in: chat) == "Hi Mira, see you at 8" && asks.draftEdits["dec_1"]?.session == session)

    // Another card opened on the chat page ends the moved one there: one edit per field.
    let other = ThreadCards.DraftEdit(ref: "dec_2", title: "Reply", matter: nil, kind: .byWords)
    asks.beginDraftEdit(other, in: chat)
    #expect(asks.draftEdit(in: chat) == other && asks.draftEdits["dec_1"] == nil)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(20))
    #expect(holds.calls == ["m_1:true", "m_1:false"])

    // A field's commit names its own card only.
    #expect(asks.commitDraftEdit("Shorter") == nil)
    #expect(asks.commitDraftEdit("Shorter", in: chat) == .revising("dec_2", "Shorter"))
}

/// Regression case `composer-words-per-owner` (Kit half, counted holds): two cards of one matter edited at once, one in
/// each field, hold it once and hand it back only when the second ends.
@MainActor @Test func twoCardsOfOneMatterReleaseItsHoldOnlyWhenTheSecondEnds() async throws {
    let asks = ThreadCards(cache: nil)
    let holds = Holds()
    asks.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return true
    }
    let chat = ChatPageTarget.person("person:mira")
    asks.beginDraftEdit(.init(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["Hi"])))
    asks.beginDraftEdit(
        .init(ref: "dec_2", title: "Reply", matter: "m_1", kind: .byHand(original: ["Yo"])), in: chat)
    for _ in 0..<50 where holds.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    asks.cancelDraftEdit()
    try await Task.sleep(for: .milliseconds(40))
    #expect(holds.calls == ["m_1:true"])
    asks.cancelDraftEdit(in: chat)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(20))
    #expect(holds.calls == ["m_1:true", "m_1:false"])
}

/// An edit's commit after it moved still lands: its session is kept, so the Send tapped in Life commits on the chat page.
@MainActor @Test func aSubmissionCommitsTheEditWhereverItMoved() async throws {
    let asks = ThreadCards(cache: nil)
    asks.holdMatter = { _, _ in true }
    let chat = ChatPageTarget.chat(ChatRef(source: "line", key: "ben"))
    let edit = ThreadCards.DraftEdit(ref: "dec_1", title: "Reply", matter: nil, kind: .byHand(original: ["Hi"]))
    asks.beginDraftEdit(edit)
    asks.setDraftEditWords("Hi Ben")
    let submission = try #require(asks.captureDraftEditSubmission())
    asks.beginDraftEdit(edit, in: chat)
    #expect(
        await asks.waitForHandBackAndCommit(submission) == .editing("dec_1", bubbles: [.init(i: 0, text: "Hi Ben")]))
    #expect(asks.draftEdits.isEmpty)
}

/// A row's mark says where the ask stands: an answer waiting for Life is queued, never just muted like one that is out of
/// date, so the row can say "Goes when you're back" from its mark alone.
@Test func aCardRowsMarkTellsAQueuedAnswerFromAMutedAsk() throws {
    func ask(_ state: String) throws -> ThreadCard {
        try JSONDecoder().decode(ThreadCard.self, from: Data(#"{"ref":"dec_a","state":"\#(state)"}"#.utf8))
    }
    #expect(try ask("outdated").marker(isQueued: false) == .muted)
    #expect(try ask("needs_you").marker(isQueued: true) == .queued)
    #expect(try ask("settled").marker(isQueued: false) == .settled)
    #expect(try ask("later").marker(isQueued: false) == .later)
    #expect(try ask("under_way").marker(isQueued: false) == .underWay)
}

private func matterCheckJSON(_ ref: String, draft: String? = nil) -> String {
    let drafted = draft.map { #","draft":{"to":"Nora","text":"\#($0)"}"# } ?? ""
    return #"{"ref":""# + ref
        + #"","cardVersion":"0000000000000000","group":"agent question","title":"Is it done?","question":"Is the lease renewed?","asker":"a","options":[],"clips":[],"likelyPeople":[],"links":[]"#
        + drafted + "}"
}

private func matterCheck(_ ref: String, draft: String? = nil) throws -> Decision {
    try JSONDecoder().decode(Decision.self, from: Data(matterCheckJSON(ref, draft: draft).utf8))
}

/// A thread read listing `ref` as an open ask.
private func threadListing(_ ref: String) throws -> ThreadRead {
    try ThreadRead.parsed(
        #"{"items":[{"kind":"ask","ref":""# + ref + #"","state":"needs_you","isOpen":true,"decision":"#
            + matterCheckJSON(ref) + "}]}")
}

/// Regression case `matter-page-checks-open`: a matter page's ending check (its ref is the matter's id) and a hidden
/// your-move draft, which the thread's read never lists, resolve on the matter page and its Ask page; an Ask page open
/// on one is not withdrawn by a thread read; and routing still opens the matter id as the matter.
@MainActor @Test func matterPageChecksOpenAndRoutingKeepsTheMatter() throws {
    let asks = ThreadCards(cache: nil)
    let matter = "matter_00000000000a"
    let ending = try matterCheck(matter)
    let hidden = try matterCheck("dec_00000000000b", draft: "See you at 8")
    let empty = try ThreadRead.parsed(#"{"items":[]}"#)
    asks.items.apply(.succeeded(empty, at))
    asks.keep(matterChecks: [ending, hidden], of: matter)
    #expect(asks.askOnAMatter(matter)?.decision?.ref == matter)
    #expect(asks.askOnAMatter(hidden.ref)?.decision?.draft != nil)
    #expect(asks.ask(matter) == nil && asks.ask(hidden.ref) == nil)
    #expect(LifeRefPage(matter, hasHeldAsk: asks.ask(matter) != nil) == .matter)
    #expect(CardRow.itemsRows(of: [matter], ask: asks.ask) == [.matter(matter)])
    let page = UUID()
    asks.registerOpenedAsk(id: page)
    asks.changeOpenedAsk(id: page, .open(hidden.ref))
    var scroll = ThreadScroll()
    asks.reconcile(empty, asked: at.addingTimeInterval(1), scroll: &scroll)
    #expect(!asks.isWithdrawn(hidden.ref))
    #expect(asks.openRef(onTop: [page]) == hidden.ref)
    asks.keep(matterChecks: [ending], of: matter)
    #expect(asks.askOnAMatter(hidden.ref) == nil)
    asks.startOver()
    #expect(asks.askOnAMatter(matter) == nil)
}

/// Regression case `matter-checks-withdrawn`: a decision the thread lists stays the thread's even when its matter's
/// page lists it too (kept before or after the thread's first read): withdrawn from the thread, an Ask page open on it
/// says so, and no stale copy of it is served.
@MainActor @Test func aThreadDecisionOnAMatterIsWithdrawnWithTheThread() throws {
    let matter = "matter_00000000000a"
    let ref = "dec_00000000000c"
    let empty = try ThreadRead.parsed(#"{"items":[]}"#)
    for isKeptBeforeTheRead in [false, true] {
        let asks = ThreadCards(cache: nil)
        let listing = try threadListing(ref)
        if !isKeptBeforeTheRead { asks.items.apply(.succeeded(listing, at)) }
        asks.keep(matterChecks: [try matterCheck(matter), try matterCheck(ref)], of: matter)
        let page = UUID()
        asks.registerOpenedAsk(id: page)
        asks.changeOpenedAsk(id: page, .open(ref))
        var scroll = ThreadScroll()
        asks.reconcile(listing, asked: at.addingTimeInterval(1), scroll: &scroll)
        asks.items.apply(.succeeded(listing, at.addingTimeInterval(1)))
        #expect(!asks.isWithdrawn(ref))
        asks.reconcile(empty, asked: at.addingTimeInterval(2), scroll: &scroll)
        asks.items.apply(.succeeded(empty, at.addingTimeInterval(2)))
        #expect(asks.isWithdrawn(ref))
        #expect(asks.askOnAMatter(ref) == nil)
        #expect(asks.askOnAMatter(matter) != nil)
    }
}

/// Regression case `matter-check-answered-settles`: his answer to a check only its matter's page lists shows settled
/// there at once, and its matter id never becomes an ask for routing.
@MainActor @Test func anAnsweredMatterCheckSettlesOnItsMatter() throws {
    let asks = ThreadCards(cache: nil)
    let matter = "matter_00000000000a"
    asks.items.apply(.succeeded(try ThreadRead.parsed(#"{"items":[]}"#), at))
    asks.keep(matterChecks: [try matterCheck(matter)], of: matter)
    let shown = try #require(asks.askOnAMatter(matter))
    asks.keepAnswered(shown, by: AnswerRequest(ref: matter, options: ["done"]), at: at, pairing: asks.pairing)
    #expect(asks.askOnAMatter(matter)?.state == .settled)
    #expect(asks.ask(matter) == nil)
    #expect(LifeRefPage(matter, hasHeldAsk: asks.ask(matter) != nil) == .matter)
}

/// Regression case `matter-checks-trimmed`: a matter page `LifeStore` no longer keeps takes its checks with it.
@MainActor @Test func matterChecksAreTrimmedWithTheirPages() throws {
    let asks = ThreadCards(cache: nil)
    let (kept, evicted) = ("matter_00000000000a", "matter_00000000000b")
    asks.keep(matterChecks: [try matterCheck(kept)], of: kept)
    asks.keep(matterChecks: [try matterCheck(evicted)], of: evicted)
    asks.trimMatterChecks(to: [kept])
    #expect(asks.askOnAMatter(kept) != nil && asks.askOnAMatter(evicted) == nil)
}

/// Regression case `matter-check-undo-reopens`: his Undo of an answer to a matter-only check opens it again on its
/// matter, and its matter id never becomes an ask for routing.
@MainActor @Test func anUndoneMatterCheckOpensAgainOnItsMatter() throws {
    let asks = ThreadCards(cache: nil)
    let matter = "matter_00000000000a"
    asks.items.apply(.succeeded(try ThreadRead.parsed(#"{"items":[]}"#), at))
    asks.keep(matterChecks: [try matterCheck(matter)], of: matter)
    let shown = try #require(asks.askOnAMatter(matter))
    asks.keepAnswered(shown, by: AnswerRequest(ref: matter, options: ["done"]), at: at, pairing: asks.pairing)
    asks.unsettle(matter)
    #expect(asks.askOnAMatter(matter) == shown)
    #expect(asks.askOnAMatter(matter)?.isAnswerable == true)
    #expect(asks.ask(matter) == nil)
}
