@testable import LifeCache
import LifeNavigation
import LifeReadState
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing
import Wire

private let at = Date(timeIntervalSince1970: 1_800_000_000)
private let lifeB = testURL("https://life-b.example.test")

private func cache() -> ReadCache {
    ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "cards-\(UUID())"))
}

/// Back in reach, each answer kept goes in order: one for another Life is dropped unsent, one that failed with nothing
/// done stays for next time, and what went and what was dropped is said once; the queue is kept across launches.
@MainActor @Test func aFlushSendsEachKeptAnswerToItsLifeOnceAndSaysWhatWent() async {
    let kept = cache()
    let cards = ThreadRequests(cache: kept)
    cards.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    cards.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeB, clientID: "client-b", at: at)
    cards.queue(AnswerRequest(ref: "c", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    #expect(ThreadRequests(cache: kept).queued.entries.map(\.request.ref) == ["a", "b", "c"])
    var sent: [String] = []
    await cards.flush(origin: lifeA, clientID: "client-a") { entry in
        sent.append(entry.request.ref)
        return entry.request.ref == "a"
            ? .succeeded(.recorded, steps: [])
            : .failed(ActionFailure(reason: "Not now", retry: .allowed), steps: [])
    }
    #expect(sent == ["a", "c"])
    #expect(cards.queued.entries.map(\.request.ref) == ["c"] && cards.isQueued("c"))
    #expect(cards.caughtUp == ThreadRequests.Catchup(sent: 1, dropped: 1))
    #expect(ThreadRequests(cache: kept).queued.entries.map(\.request.ref) == ["c"])
}

/// SHARED-RULES §5: cancelling a queued answer removes it immediately and persists the removal across relaunches.
@MainActor @Test func cancelingAQueuedAnswerRemovesItAndPersists() {
    let kept = cache()
    let cards = ThreadRequests(cache: kept)
    let done = AnswerRequest(ref: "a", options: ["done"])
    cards.queue(done, origin: lifeA, clientID: "client-a", at: at)
    cards.queue(AnswerRequest(ref: "b", options: ["not-yet"]), origin: lifeA, clientID: "client-a", at: at)
    #expect(cards.queued.entry(for: "a")?.request == done)
    cards.cancelQueued("a")
    #expect(!cards.isQueued("a"))
    #expect(cards.queued.entry(for: "a") == nil)
    #expect(cards.queued.entries.map(\.request.ref) == ["b"])
    #expect(ThreadRequests(cache: kept).queued.entries.map(\.request.ref) == ["b"])
}

/// Cancelling card B while card A is in flight during reconnect flush prevents B from being sent, and trying to cancel
/// A while `flushingRef == "a"` is ignored so A stays queued until its send completes. Replacing C with a new tap key
/// during flush also skips the stale snapshot entry.
@MainActor @Test func cancelingQueuedAnswerDuringReconnectFlushPreventsSend() async {
    let kept = cache()
    let cards = ThreadRequests(cache: kept)
    cards.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    cards.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    cards.queue(AnswerRequest(ref: "c", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    var sent: [String] = []
    var sawFlushingA = false
    var aRemainedQueuedAfterCancelAttempt = false
    await cards.flush(origin: lifeA, clientID: "client-a") { entry in
        sent.append(entry.request.ref)
        if entry.request.ref == "a" {
            sawFlushingA = cards.flushingRef == "a"
            // Cancelling the entry currently in flight is refused.
            cards.cancelQueued("a")
            aRemainedQueuedAfterCancelAttempt = cards.isQueued("a")
            // Cancelling a later queued entry removes it before the loop reaches it.
            cards.cancelQueued("b")
            // Replacing another queued entry with a different answer/key skips the stale snapshot entry.
            cards.queue(AnswerRequest(ref: "c", options: ["not-yet"]), origin: lifeA, clientID: "client-a", at: at)
        }
        return .succeeded(.recorded, steps: [])
    }
    #expect(sawFlushingA)
    #expect(aRemainedQueuedAfterCancelAttempt)
    #expect(cards.flushingRef == nil)
    #expect(sent == ["a"])
    #expect(!cards.isQueued("a"))
    #expect(!cards.isQueued("b"))
    // The newly queued replacement for C remains for the next flush instead of being dropped or sent stale.
    #expect(cards.queued.entries.map(\.request.ref) == ["c"])
    #expect(cards.queued.entry(for: "c")?.request.options == ["not-yet"])
    #expect(ThreadRequests(cache: kept).queued.entries.map(\.request.ref) == ["c"])
}

/// When `flush` sees `.running` (an answer already in flight on the same card), the entry stays in the saving state
/// after `flush` returns so Cancel never reappears while that send lands; a retryable failure clears saving and allows
/// Cancel again.
@MainActor @Test func flushRunningKeepsSavingStateAndRetryableFailureAllowsCancel() async {
    let kept = cache()
    let cards = ThreadRequests(cache: kept)
    cards.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    cards.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)

    await cards.flush(origin: lifeA, clientID: "client-a") { entry in
        if entry.request.ref == "a" {
            return .running(steps: [], limit: nil)
        }
        return .failed(ActionFailure(.unreachable), steps: [])
    }

    // Card A was `.running`: stays queued AND saving, so Cancel is refused.
    #expect(cards.isQueued("a"))
    #expect(cards.isSavingQueued("a"))
    cards.cancelQueued("a")
    #expect(cards.isQueued("a"))

    // Card B had a retryable failure (`retry == .allowed && mayHaveHappened == false`): stays queued, not saving, and
    // Cancel succeeds and persists.
    #expect(cards.isQueued("b"))
    #expect(!cards.isSavingQueued("b"))
    cards.cancelQueued("b")
    #expect(!cards.isQueued("b"))
    #expect(ThreadRequests(cache: kept).queued.entries.map(\.request.ref) == ["a"])

    // Once card A succeeds on a subsequent flush, saving clears and the entry leaves the queue.
    await cards.flush(origin: lifeA, clientID: "client-a") { _ in .succeeded(.recorded, steps: []) }
    #expect(!cards.isQueued("a"))
    #expect(!cards.isSavingQueued("a"))
}

/// The queued row every page draws (the card page, and a draft card on the matter or chat page) shows a queued Later or
/// "Discard" going, with no Cancel, once the flush sends it or its answer runs; before that it waits with Cancel.
@MainActor @Test func everyQueuedRowShowsItsFlushGoing() async {
    let cards = ThreadRequests(cache: cache())
    cards.queue(AnswerRequest.later("a"), origin: lifeA, clientID: "client-a", at: at)
    #expect(!cards.isSendingQueued("a", isAnswerRunning: false))
    #expect(cards.isSendingQueued("a", isAnswerRunning: true))
    await cards.flush(origin: lifeA, clientID: "client-a") { _ in .running(steps: [], limit: nil) }
    #expect(cards.isSendingQueued("a", isAnswerRunning: false))
    cards.cancelQueued("a")
    #expect(cards.isQueued("a"))
}

/// Another Life, or none: nothing of the last one's cards or answers stays, and an edit's hold under way is let go.
@MainActor @Test func startingOverForgetsEveryAskAndAnswer() throws {
    let cards = ThreadRequests(cache: cache())
    let read = try ThreadRead.parsed(wireText("life/read_life_conversation.json"))
    cards.read.apply(.succeeded(read, at))
    cards.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    let page = UUID()
    cards.registerOpenedAsk(id: page)
    cards.changeOpenedAsk(id: page, .open("a"))
    (cards.naming, cards.namingWords) = ("a", "Cla")
    cards.beginDraftEdit(.init(ref: "a", title: "Reply", matter: nil, kind: .byWords))
    _ = cards.commitDraftEdit("Shorter")
    #expect(cards.sentChange != nil)
    cards.beginDraftEdit(.init(ref: "a", title: "Reply", matter: nil, kind: .byHand(original: ["Hi"])))
    cards.show("a", row: UUID(), isShown: true)
    cards.startOver()
    #expect(cards.threadScreen().visible == nil)
    #expect(cards.read.value == nil && cards.queued.entries.isEmpty && cards.caughtUp == nil)
    #expect(cards.naming == nil && cards.namingWords.isEmpty && cards.draftEdit() == nil)
    #expect(cards.openRef(onTop: [page]) == nil)
    #expect(cards.sentChange == nil)
    #expect(read.cards.allSatisfy { cards.ask($0.ref) == nil })
}

/// Review of #3578: "Change something…" names the version of the card he opened it on, so Life refuses it once his
/// hand edit elsewhere moved the card (same ref, new `cardVersion`).
@MainActor @Test func aChangeNamesTheCardVersionHeSaw() {
    let cards = ThreadRequests(cache: nil)
    cards.beginDraftEdit(.init(ref: "a", title: "Reply", matter: nil, kind: .byWords, cardVersion: "0104321d383d0c65"))
    #expect(cards.commitDraftEdit("Shorter") == .revising("a", "Shorter", cardVersion: "0104321d383d0c65"))
}

/// His edit of a draft holds its matter while open; unchanged, it hands the matter back and sends nothing; changed,
/// it is the answer replacing the card with his exact text.
@MainActor @Test func aDraftEditHoldsItsMatterAndSendsOnlyAChange() async throws {
    let cards = ThreadRequests(cache: nil)
    let holds = Holds()
    cards.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return true
    }
    let edit = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))
    cards.beginDraftEdit(edit)
    #expect(cards.commitDraftEdit("  ") == nil && cards.draftEdit() == edit)
    #expect(cards.commitDraftEdit("See you at 8 ") == nil && cards.draftEdit() == nil)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false"])
    cards.beginDraftEdit(edit)
    #expect(cards.commitDraftEdit("See you at 9") == .editing("dec_1", bubbles: [.init(i: 0, text: "See you at 9")]))
    #expect(cards.draftEdit() == nil)
    for _ in 0..<50 where holds.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false", "m_1:true"])
    // Editing the same matter again after a committed edit acquires a fresh hold rather than reusing the old one.
    cards.beginDraftEdit(edit)
    for _ in 0..<50 where holds.calls.count < 4 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false", "m_1:true", "m_1:true"])
    cards.cancelDraftEdit()
    for _ in 0..<50 where holds.calls.count < 5 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false", "m_1:true", "m_1:true", "m_1:false"])
}

/// A failed draft hold (Mac unreachable) clears its cached task so cancelling, reconnecting, and editing again cards
/// the Mac to hold the matter fresh.
@MainActor @Test func aFailedDraftHoldRetriesAfterReconnect() async throws {
    let cards = ThreadRequests(cache: nil)
    let holds = Holds()
    var reachable = false
    cards.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return reachable
    }
    let edit = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))
    cards.beginDraftEdit(edit)
    for _ in 0..<50 where holds.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(20))
    cards.cancelDraftEdit()
    try await Task.sleep(for: .milliseconds(20))
    #expect(holds.calls == ["m_1:true"])

    reachable = true
    cards.beginDraftEdit(edit)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:true"])
    cards.cancelDraftEdit()
    for _ in 0..<50 where holds.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:true", "m_1:false"])
}

@MainActor private final class Holds {
    var calls: [String] = []
}

/// A voice he named while Life was out of reach leaves the voices to name at once: the row moves on to the next.
@MainActor @Test func aQueuedVoiceLeavesTheVoicesToName() throws {
    let cards = ThreadRequests(cache: nil)
    cards.read.apply(.succeeded(try ThreadRead.parsed(wireText("../e2e/lab_asks.json")), at))
    let first = try #require(cards.voiceAsks.first)
    cards.queue(AnswerRequest(ref: first.ref, options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    #expect(!cards.voiceAsks.contains { $0.ref == first.ref })
}

/// His pick of 18 Dec 2026: the list shows each voice he answered since the app started, once, in the order he
/// answered, with what he said whatever the answer (a name or "TV or video"); an undone answer leaves it, and
/// none stays after another pairing.
@MainActor @Test func everyVoiceHeAnswersStaysOnTheListOnceUntilStartOver() throws {
    let cards = ThreadRequests(cache: nil)
    cards.read.apply(.succeeded(try ThreadRead.parsed(wireText("../e2e/lab_asks.json")), at))
    let voices = cards.voiceAsks.compactMap(\.requestForOwner)
    try #require(voices.count >= 2)
    let (first, second) = (voices[0], voices[1])
    cards.named(first, who: "Clara")
    cards.named(second, who: "TV or video")
    #expect(cards.namedVoices.map(\.ref) == [first.ref, second.ref])
    #expect(
        cards.namedVoices.first?.heard?.text
            == first.clips.max { ($0.at ?? .distantPast) < ($1.at ?? .distantPast) }?.text)
    // Answered again: once, with the newest words, last.
    cards.named(first, who: "Me")
    #expect(cards.namedVoices.map(\.ref) == [second.ref, first.ref])
    #expect(cards.namedVoices.map(\.who) == ["TV or video", "Me"])
    // No answer said (a skip): nothing more named.
    cards.named(voices.last!, who: nil)
    #expect(cards.namedVoices.count == 2)
    cards.unsettle(second.ref)
    #expect(cards.namedVoices.map(\.ref) == [first.ref])
    cards.startOver()
    #expect(cards.namedVoices.isEmpty)
}

/// A voice's Yes names only Life's guess (`subject`): the people it may be are never put in its mouth.
@MainActor @Test func aVoiceSuggestsOnlyItsSubject() throws {
    let text = try wireText("../e2e/lab_asks.json")
    let card = { (read: ThreadRead) in
        read.cards.compactMap(\RequestThreadItem.requestForOwner).first { $0.ref == "dec_000000000011" }
    }
    let guessed = try #require(card(try ThreadRead.parsed(text)))
    let subject = try #require(guessed.subject)
    #expect(guessed.suggestedParty?.ref == subject)
    #expect(!guessed.likelyPeople.isEmpty)
    let unguessed = try #require(
        card(
            try ThreadRead.parsed(
                text.replacingOccurrences(of: "\"subject\": \"\(subject)\"", with: "\"subject\": null"))))
    #expect(unguessed.subject == nil)
    #expect(unguessed.suggestedParty == nil)
}

/// Another pairing while a queued answer was on its way: the old flush stops there and touches nothing of the new.
@MainActor @Test func aFlushStopsWhenThePairingChangesUnderIt() async {
    let cards = ThreadRequests(cache: nil)
    cards.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    cards.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeA, clientID: "client-a", at: at)
    var sent: [String] = []
    await cards.flush(origin: lifeA, clientID: "client-a") { entry in
        sent.append(entry.request.ref)
        cards.startOver()
        cards.queue(AnswerRequest(ref: "new", options: ["done"]), origin: lifeB, clientID: "client-b", at: at)
        return .succeeded(.recorded, steps: [])
    }
    #expect(sent == ["a"])
    #expect(cards.queued.entries.map(\.request.ref) == ["new"] && cards.caughtUp == nil)
}

/// An answer taken under one pairing settles nothing once another began while it went.
@MainActor @Test func anAnswerFromAnEarlierPairingSettlesNothing() throws {
    let cards = ThreadRequests(cache: nil)
    let read = try ThreadRead.parsed(wireText("../e2e/lab_asks.json"))
    cards.read.apply(.succeeded(read, at))
    let shown = try #require(cards.voiceAsks.first)
    let pairing = cards.pairing
    cards.startOver()
    cards.read.apply(.succeeded(read, at))
    cards.keepAnswered(shown, by: AnswerRequest(ref: shown.ref, options: ["a"]), at: at, pairing: pairing)
    #expect(cards.voiceAsks.contains { $0.ref == shown.ref })
    cards.keepAnswered(shown, by: AnswerRequest(ref: shown.ref, options: ["a"]), at: at, pairing: cards.pairing)
    #expect(!cards.voiceAsks.contains { $0.ref == shown.ref })
}

/// His words from the thread name what he sees, top to bottom, each turn above its cards (at most the lowest 20), so Life
/// knows which one he means; a row that left is not sent, unless another row of the same ask is still on screen.
@MainActor @Test func theThreadScreenNamesTheTurnsAndCardsOnScreenTopToBottom() {
    func turn(_ entry: Int, refs: [String] = []) -> (id: UUID, turn: ThreadEntry?) {
        var turn = ThreadEntry(id: UUID(), at: at, words: "Ask \(entry)", key: "\(entry)", phase: .answered)
        (turn.entry, turn.refs) = (entry, refs)
        return (turn.id, turn)
    }
    let cards = ThreadRequests(cache: cache())
    #expect(cards.threadScreen() == MainSessionScreen(tab: "thread"))
    let alone = UUID()
    // They came on screen from the bottom up.
    cards.show("card/b", row: UUID(), isShown: true)
    cards.show("card/alone", row: alone, isShown: true)
    cards.show("card/a", row: UUID(), isShown: true)
    cards.readRowsInView = {
        [
            turn(4, refs: ["card/a", "card/scrolled-away", "matter/x"]),
            (ThreadTimeline.rowID(ofRequest: "card/alone"), nil), turn(5, refs: ["card/b"]),
        ]
    }
    #expect(cards.threadScreen().visible == ["entry:4", "card/a", "card/alone", "entry:5", "card/b"])
    // The same ask shown twice: one row leaving keeps it while the other stays.
    let twice = UUID()
    cards.show("card/alone", row: twice, isShown: true)
    cards.show("card/alone", row: alone, isShown: false)
    #expect(cards.threadScreen().visible?.contains("card/alone") == true)
    cards.show("card/alone", row: twice, isShown: false)
    #expect(cards.threadScreen().visible?.contains("card/alone") == false)
    cards.readRowsInView = { (1...25).map { turn($0) } }
    #expect(cards.threadScreen().visible?.count == 20)
}

/// Across a cold start, queued answers persisted under one client ID at a shared loopback origin are never replayed
/// to a different client ID at that same origin.
@MainActor @Test func aColdStartFlushRefusesQueuedAnswersFromAnotherClientAtTheSameOrigin() async {
    let kept = cache()
    let loopback = testURL("http://127.0.0.1:4242")
    let firstLaunch = ThreadRequests(cache: kept)
    firstLaunch.queue(AnswerRequest(ref: "old_card", options: ["send"]), origin: loopback, clientID: "client-a", at: at)

    // Cold-start relaunch paired to a different Mac sharing the same loopback origin.
    let secondLaunch = ThreadRequests(cache: kept)
    var sent: [String] = []
    await secondLaunch.flush(origin: loopback, clientID: "client-b") { entry in
        sent.append(entry.request.ref)
        return .succeeded(.recorded, steps: [])
    }
    #expect(sent.isEmpty)
    #expect(secondLaunch.queued.entries.isEmpty)
    #expect(secondLaunch.caughtUp == ThreadRequests.Catchup(sent: 0, dropped: 1))

    // A queued Later (with no `until`) round-trips across a cold start; a change of a draft is never kept: it is of the
    // words he saw.
    let roundTripCache = cache()
    let laterRequest = AnswerRequest.later("later_card")
    let reviseRequest = AnswerRequest.revising("revise_card", "Make it warmer")
    let beforeCrash = ThreadRequests(cache: roundTripCache)
    beforeCrash.queue(laterRequest, origin: loopback, clientID: "client-b", at: at)
    beforeCrash.queue(reviseRequest, origin: loopback, clientID: "client-b", at: at)

    let afterCrash = ThreadRequests(cache: roundTripCache)
    var replayed: [AnswerRequest] = []
    let clock: () -> Date = { at }
    await afterCrash.flush(origin: loopback, clientID: "client-b", now: clock) { entry in
        replayed.append(entry.request)
        return .succeeded(.recorded, steps: [])
    }
    #expect(replayed == [laterRequest])
}

/// Reopening Edit while the previous Cancel's hand-back is still in flight waits for the hand-back to finish before
/// reacquiring the hold so Life never rejects the second hold or stays the holder while the owner edits.
@MainActor @Test func reopeningDraftEditDuringHandBackWaitsThenReacquires() async throws {
    let cards = ThreadRequests(cache: nil)
    let holds = Holds()
    var releasePaused: CheckedContinuation<Bool, Never>?
    var handBackStarted = false
    cards.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        if !isHis, !handBackStarted {
            handBackStarted = true
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))
    cards.beginDraftEdit(edit)
    for _ in 0..<50 where holds.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true"])

    cards.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false"])

    // Reopen Edit while hand-back is paused: must not fire a concurrent hold yet.
    cards.beginDraftEdit(edit)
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
    let cards = ThreadRequests(cache: nil)
    let holds = Holds()
    var holdPaused: CheckedContinuation<Bool, Never>?
    var holdStarted = false
    cards.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        if isHis, !holdStarted {
            holdStarted = true
            return await withCheckedContinuation { holdPaused = $0 }
        }
        return true
    }
    let byHand = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))
    let byWords = DraftEdit(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byWords)

    cards.beginDraftEdit(byHand)
    for _ in 0..<50 where !holdStarted { try await Task.sleep(for: .milliseconds(10)) }
    cards.cancelDraftEdit()
    cards.beginDraftEdit(byWords)

    holdPaused?.resume(returning: true)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(holds.calls == ["m_1:true", "m_1:false"])
}

/// Pausing the first hold, cancelling, reopening the hand edit (which reuses the hold), committing changed text, and
/// then resuming the hold keeps the single hold and performs zero hand-backs.
@MainActor @Test func committingReopenedHandEditCancelsPendingHandBack() async throws {
    let cards = ThreadRequests(cache: nil)
    let holds = Holds()
    var holdPaused: CheckedContinuation<Bool, Never>?
    var holdStarted = false
    cards.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        if isHis, !holdStarted {
            holdStarted = true
            return await withCheckedContinuation { holdPaused = $0 }
        }
        return true
    }
    let edit = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    cards.beginDraftEdit(edit)
    for _ in 0..<50 where !holdStarted { try await Task.sleep(for: .milliseconds(10)) }
    cards.cancelDraftEdit()
    cards.beginDraftEdit(edit)
    #expect(cards.commitDraftEdit("See you at 9") == .editing("dec_1", bubbles: [.init(i: 0, text: "See you at 9")]))

    holdPaused?.resume(returning: true)
    try await Task.sleep(for: .milliseconds(40))
    #expect(holds.calls == ["m_1:true"])
}

/// Pausing an already-sent hand-back, reopening Edit, and committing changed text before the hand-back completes
/// orders the commit after the hand-back finishes and does not reacquire the hold after commit.
@MainActor @Test func committingReopenedDraftWaitsForInFlightHandBack() async throws {
    let cards = ThreadRequests(cache: nil)
    let events = Holds()
    var releasePaused: CheckedContinuation<Bool, Never>?
    var handBackStarted = false
    cards.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        if !isHis, !handBackStarted {
            handBackStarted = true
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    cards.beginDraftEdit(edit)
    for _ in 0..<50 where events.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    cards.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }

    // Reopen Edit while hand-back is paused, cancel, reopen a second time, then commit via the production
    // `waitForHandBackAndCommit` path (which waits BEFORE committing, so the edit stays active across the wait).
    cards.beginDraftEdit(edit)
    cards.cancelDraftEdit()
    cards.beginDraftEdit(edit)
    cards.setDraftEditWords("See you at 9")
    let submission = try #require(cards.captureDraftEditSubmission())
    let submit = Task { @MainActor in
        if let request = await cards.waitForHandBackAndCommit(submission) {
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
    let cards = ThreadRequests(cache: nil)
    let events = Holds()
    var holdPaused: CheckedContinuation<Bool, Never>?
    var holdStarted = false
    cards.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        if isHis, !holdStarted {
            holdStarted = true
            return await withCheckedContinuation { holdPaused = $0 }
        }
        return true
    }
    let edit = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    cards.beginDraftEdit(edit)
    for _ in 0..<50 where !holdStarted { try await Task.sleep(for: .milliseconds(10)) }
    cards.cancelDraftEdit()
    // Re-pair before the paused hold finishes and before the hand-back runs.
    cards.startOver()
    holdPaused?.resume(returning: true)
    try await Task.sleep(for: .milliseconds(40))
    #expect(events.calls == ["m_1:true"])
}

/// Switching between two drafts (A -> B -> A) while A's hold is still in flight preserves A's pending acquisition so
/// reopening A reuses its token and cancels A's release instead of handing A back while A is still open.
@MainActor @Test func switchingDraftsABAThenResumingHoldKeepsMatterAHeld() async throws {
    let cards = ThreadRequests(cache: nil)
    let events = Holds()
    var holdAPaused: CheckedContinuation<Bool, Never>?
    var holdAStarted = false
    cards.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        if matter == "m_a", isHis, !holdAStarted {
            holdAStarted = true
            return await withCheckedContinuation { holdAPaused = $0 }
        }
        return true
    }
    let editA = DraftEdit(
        ref: "dec_a", title: "Reply A", matter: "m_a", kind: .byHand(original: ["Text A"]))
    let editB = DraftEdit(
        ref: "dec_b", title: "Reply B", matter: "m_b", kind: .byHand(original: ["Text B"]))

    cards.beginDraftEdit(editA)
    for _ in 0..<50 where !holdAStarted { try await Task.sleep(for: .milliseconds(10)) }
    // Switch to B, then back to A while A's initial hold is still paused.
    cards.beginDraftEdit(editB)
    for _ in 0..<50 where !events.calls.contains("m_b:true") { try await Task.sleep(for: .milliseconds(10)) }
    cards.beginDraftEdit(editA)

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
    let cards = ThreadRequests(cache: nil)
    cards.queue(AnswerRequest(ref: "busy_card", options: ["send"]), origin: lifeA, clientID: "client-a", at: at)
    await cards.flush(origin: lifeA, clientID: "client-a") { _ in .running(steps: [], limit: nil) }
    #expect(cards.queued.entries.count == 1 && cards.queued.entries[0].request.ref == "busy_card")
    #expect(cards.caughtUp == nil)
}

/// Submitting a hand edit while another answer (e.g., a foreground notification Later) is already running — either
/// before commit starts or starting during an in-flight matter hand-back — preserves the visible `draftEditWords`
/// and keeps `draftEdit` open until the competing answer finishes and commit is accepted.
@MainActor @Test func committingDraftEditWhileAnotherAnswerRunsKeepsEditOpen() async throws {
    let cards = ThreadRequests(cache: nil)
    var releasePaused: CheckedContinuation<Bool, Never>?
    var handBackStarted = false
    cards.holdMatter = { _, isHis in
        if !isHis, !handBackStarted {
            handBackStarted = true
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    // Timing 1: competing answer already running when commit is attempted -> visible `draftEditWords` preserved.
    cards.beginDraftEdit(edit)
    #expect(cards.draftEditWords() == "See you at 8")
    cards.setDraftEditWords("See you at 9")
    #expect(cards.commitDraftEdit(isCardBusy: true) == nil)
    #expect(cards.draftEdit() == edit && cards.draftEditWords() == "See you at 9")

    // Timing 2: competing answer starts while waiting for an in-flight hand-back -> `draftEdit` never closes and
    // `draftEditWords` still holds the exact submitted text (never reverted to originalText or cleared).
    cards.cancelDraftEdit()
    for _ in 0..<50 where !handBackStarted { try await Task.sleep(for: .milliseconds(10)) }
    cards.beginDraftEdit(edit)
    cards.setDraftEditWords("See you at 10")
    let busy = Holds()
    let submit = Task { @MainActor () -> AnswerRequest? in
        await cards.waitForMatterHandBack(edit.matter)
        return cards.commitDraftEdit(isCardBusy: !busy.calls.isEmpty)
    }
    try await Task.sleep(for: .milliseconds(20))
    busy.calls.append("later")
    releasePaused?.resume(returning: true)
    #expect(await submit.value == nil)
    #expect(cards.draftEdit() == edit && cards.draftEditWords() == "See you at 10")

    // Once the competing answer finishes, committing from `draftEditWords` succeeds and clears the field.
    #expect(
        cards.commitDraftEdit(isCardBusy: false) == .editing("dec_1", bubbles: [.init(i: 0, text: "See you at 10")]))
    #expect(cards.draftEdit() == nil && cards.draftEditWords().isEmpty)
}

/// Changing the visible words OR cancelling and reopening the same draft while a pending submission awaits an
/// in-flight hand-back aborts that stale submission, leaving the newer edit open, its words intact, and the matter
/// held on the Mac so Life never redrafts underneath the open editor.
@MainActor @Test func pendingDraftSubmissionAbortsIfWordsChangeOrEditReopensDuringHandBack() async throws {
    let cards = ThreadRequests(cache: nil)
    let events = Holds()
    var releasePaused: CheckedContinuation<Bool, Never>?
    var pauseNextRelease = true
    cards.holdMatter = { matter, isHis in
        events.calls.append("\(matter):\(isHis)")
        if !isHis, pauseNextRelease {
            pauseNextRelease = false
            return await withCheckedContinuation { releasePaused = $0 }
        }
        return true
    }
    let edit = DraftEdit(
        ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["See you at 8"]))

    // 1. Owner edits text during hand-back wait -> production `waitForHandBackAndCommit` aborts, keeps the newer words
    // open, and reacquires the matter hold so Life does not redraft underneath the open editor.
    cards.beginDraftEdit(edit)
    cards.cancelDraftEdit()
    for _ in 0..<50 where releasePaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    cards.beginDraftEdit(edit)
    cards.setDraftEditWords("See you at 9")
    let firstTap = try #require(cards.captureDraftEditSubmission())
    let firstSubmit = Task { @MainActor () -> AnswerRequest? in
        await cards.waitForHandBackAndCommit(firstTap)
    }
    try await Task.sleep(for: .milliseconds(20))
    cards.setDraftEditWords("See you at 10")
    releasePaused?.resume(returning: true)
    releasePaused = nil
    #expect(await firstSubmit.value == nil)
    for _ in 0..<50 where events.calls.count < 3 { try await Task.sleep(for: .milliseconds(10)) }
    #expect(cards.draftEdit() == edit && cards.draftEditWords() == "See you at 10")
    #expect(events.calls == ["m_1:true", "m_1:false", "m_1:true"])

    // 2. Owner cancels and reopens the exact same draft during hand-back wait -> stale session aborts.
    pauseNextRelease = true
    cards.cancelDraftEdit()
    for _ in 0..<50 where releasePaused == nil { try await Task.sleep(for: .milliseconds(10)) }
    cards.beginDraftEdit(edit)
    cards.setDraftEditWords("See you at 11")
    let secondTap = try #require(cards.captureDraftEditSubmission())
    let secondSubmit = Task { @MainActor () -> AnswerRequest? in
        await cards.waitForHandBackAndCommit(secondTap)
    }
    try await Task.sleep(for: .milliseconds(20))
    cards.cancelDraftEdit()
    cards.beginDraftEdit(edit)
    cards.setDraftEditWords("See you at 11")
    releasePaused?.resume(returning: true)
    #expect(await secondSubmit.value == nil)
    #expect(cards.draftEdit() == edit && cards.draftEditWords() == "See you at 11")
}

/// "Change something…" goes through the Ask Life field: no matter held, his words go as `revise` and stay shown as on
/// their way until Life answers.
@MainActor @Test func aChangeByWordsGoesThroughTheFieldAsARevise() {
    let cards = ThreadRequests(cache: nil)
    var held: [String] = []
    cards.holdMatter = { matter, _ in
        held.append(matter)
        return true
    }
    cards.beginDraftEdit(.init(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byWords))
    #expect(cards.commitDraftEdit(" ") == nil && cards.draftEdit() != nil)
    #expect(cards.commitDraftEdit("Make it warmer") == .revising("dec_1", "Make it warmer"))
    #expect(cards.draftEdit() == nil && cards.sentChange == .init(ref: "dec_1", words: "Make it warmer"))
    cards.changeSettled("dec_1", isTaken: true)
    #expect(cards.sentChange == nil && held.isEmpty)
}

/// Regression case `opened-ask-order-from-door`: the top Ask page is the door's newest one mounted, whatever order the
/// pages mounted in.
@MainActor @Test func theTopAskPageIsTheDoorsNewest() {
    let cards = ThreadRequests(cache: cache())
    let (below, above) = (UUID(), UUID())
    cards.registerOpenedAsk(id: above, isCard: false)
    cards.changeOpenedAsk(id: above, .open("obs_above"))
    cards.registerOpenedAsk(id: below, isCard: false)
    cards.changeOpenedAsk(id: below, .open("obs_below"))
    #expect(cards.openRef(onTop: [below, above]) == "obs_above")
    #expect(cards.openRef(onTop: [below]) == "obs_below")
}

/// Regression case `composer-words-per-owner` (Kit half, draft edits): one edit per card ref wherever it shows. The same
/// card opened in Life's field then on its chat page is one edit, moved with its words and session, its matter held
/// once and handed back once, when that edit ends; each field holds at most one edit.
@MainActor @Test func aCardOpenInLifeThenOnItsChatPageIsOneEditMovedWithItsWords() async throws {
    let cards = ThreadRequests(cache: nil)
    let holds = Holds()
    cards.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return true
    }
    let chat = ChatPageTarget.chat(ChatRef(source: "whatsapp", key: "mira"))
    let edit = DraftEdit(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["Hi"]))
    cards.beginDraftEdit(edit)
    cards.setDraftEditWords("Hi Mira, see you at 8")
    for _ in 0..<50 where holds.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    let session = try #require(cards.draftEdits["dec_1"]?.session)

    cards.beginDraftEdit(edit, in: chat)
    #expect(cards.draftEdits.count == 1 && cards.draftEdit() == nil && cards.draftEdit(in: chat) == edit)
    #expect(cards.draftEditWords(in: chat) == "Hi Mira, see you at 8" && cards.draftEdits["dec_1"]?.session == session)

    // Another card opened on the chat page ends the moved one there: one edit per field.
    let other = DraftEdit(ref: "dec_2", title: "Reply", matter: nil, kind: .byWords)
    cards.beginDraftEdit(other, in: chat)
    #expect(cards.draftEdit(in: chat) == other && cards.draftEdits["dec_1"] == nil)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(20))
    #expect(holds.calls == ["m_1:true", "m_1:false"])

    // A field's commit names its own card only.
    #expect(cards.commitDraftEdit("Shorter") == nil)
    #expect(cards.commitDraftEdit("Shorter", in: chat) == .revising("dec_2", "Shorter"))
}

/// Regression case `composer-words-per-owner` (Kit half, counted holds): two cards of one matter edited at once, one in
/// each field, hold it once and hand it back only when the second ends.
@MainActor @Test func twoCardsOfOneMatterReleaseItsHoldOnlyWhenTheSecondEnds() async throws {
    let cards = ThreadRequests(cache: nil)
    let holds = Holds()
    cards.holdMatter = { matter, isHis in
        holds.calls.append("\(matter):\(isHis)")
        return true
    }
    let chat = ChatPageTarget.person("person:mira")
    cards.beginDraftEdit(.init(ref: "dec_1", title: "Reply", matter: "m_1", kind: .byHand(original: ["Hi"])))
    cards.beginDraftEdit(
        .init(ref: "dec_2", title: "Reply", matter: "m_1", kind: .byHand(original: ["Yo"])), in: chat)
    for _ in 0..<50 where holds.calls.isEmpty { try await Task.sleep(for: .milliseconds(10)) }
    cards.cancelDraftEdit()
    try await Task.sleep(for: .milliseconds(40))
    #expect(holds.calls == ["m_1:true"])
    cards.cancelDraftEdit(in: chat)
    for _ in 0..<50 where holds.calls.count < 2 { try await Task.sleep(for: .milliseconds(10)) }
    try await Task.sleep(for: .milliseconds(20))
    #expect(holds.calls == ["m_1:true", "m_1:false"])
}

/// An edit's commit after it moved still lands: its session is kept, so the Send tapped in Life commits on the chat page.
@MainActor @Test func aSubmissionCommitsTheEditWhereverItMoved() async throws {
    let cards = ThreadRequests(cache: nil)
    cards.holdMatter = { _, _ in true }
    let chat = ChatPageTarget.chat(ChatRef(source: "line", key: "ben"))
    let edit = DraftEdit(ref: "dec_1", title: "Reply", matter: nil, kind: .byHand(original: ["Hi"]))
    cards.beginDraftEdit(edit)
    cards.setDraftEditWords("Hi Ben")
    let submission = try #require(cards.captureDraftEditSubmission())
    cards.beginDraftEdit(edit, in: chat)
    #expect(
        await cards.waitForHandBackAndCommit(submission) == .editing("dec_1", bubbles: [.init(i: 0, text: "Hi Ben")]))
    #expect(cards.draftEdits.isEmpty)
}

/// A row's mark says where the ask stands: an answer waiting for Life is queued, never just muted like one that is out of
/// date, so the row can say "Goes when you're back" from its mark alone.
@Test func aCardRowsMarkTellsAQueuedAnswerFromAMutedAsk() throws {
    func ask(_ state: String) throws -> RequestThreadItem {
        try JSONDecoder().decode(RequestThreadItem.self, from: Data(#"{"ref":"dec_a","state":"\#(state)"}"#.utf8))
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

private func matterCheck(_ ref: String, draft: String? = nil) throws -> RequestForOwner {
    try JSONDecoder().decode(RequestForOwner.self, from: Data(matterCheckJSON(ref, draft: draft).utf8))
}

/// A thread read listing `ref` as an open ask.
private func threadListing(_ ref: String) throws -> ThreadRead {
    try ThreadRead.parsed(
        #"{"items":[{"kind":"ask","ref":""# + ref + #"","state":"needs_you","isOpen":true,"requestForOwner":"#
            + matterCheckJSON(ref) + "}]}")
}

/// Regression case `matter-page-checks-open`: a matter page's ending check (its ref is the matter's id) and a hidden
/// your-move draft, which the thread's read never lists, resolve on the matter page and its Ask page; an Ask page open
/// on one is not withdrawn by a thread read; and routing still opens the matter id as the matter.
@MainActor @Test func matterPageChecksOpenAndRoutingKeepsTheMatter() throws {
    let cards = ThreadRequests(cache: nil)
    let matter = "matter_00000000000a"
    let ending = try matterCheck(matter)
    let hidden = try matterCheck("dec_00000000000b", draft: "See you at 8")
    let empty = try ThreadRead.parsed(#"{"items":[]}"#)
    cards.read.apply(.succeeded(empty, at))
    cards.keep(matterChecks: [ending, hidden], of: matter)
    #expect(cards.askOnAMatter(matter)?.requestForOwner?.ref == matter)
    #expect(cards.askOnAMatter(hidden.ref)?.requestForOwner?.draft != nil)
    #expect(cards.ask(matter) == nil && cards.ask(hidden.ref) == nil)
    #expect(LifeRefPage(matter, hasHeldAsk: cards.ask(matter) != nil) == .matter)
    #expect(CardRow.itemsRows(of: [matter], ask: cards.ask) == [.matter(matter)])
    let page = UUID()
    cards.registerOpenedAsk(id: page)
    cards.changeOpenedAsk(id: page, .open(hidden.ref))
    cards.reconcile(empty, asked: at.addingTimeInterval(1))
    #expect(!cards.isWithdrawn(hidden.ref))
    #expect(cards.openRef(onTop: [page]) == hidden.ref)
    cards.keep(matterChecks: [ending], of: matter)
    #expect(cards.askOnAMatter(hidden.ref) == nil)
    cards.startOver()
    #expect(cards.askOnAMatter(matter) == nil)
}

/// Regression case `matter-checks-withdrawn`: a request the thread lists stays the thread's even when its matter's
/// page lists it too (kept before or after the thread's first read): withdrawn from the thread, an Ask page open on it
/// says so, and no stale copy of it is served.
@MainActor @Test func aThreadRequestOnAMatterIsWithdrawnWithTheThread() throws {
    let matter = "matter_00000000000a"
    let ref = "dec_00000000000c"
    let empty = try ThreadRead.parsed(#"{"items":[]}"#)
    for isKeptBeforeTheRead in [false, true] {
        let cards = ThreadRequests(cache: nil)
        let listing = try threadListing(ref)
        if !isKeptBeforeTheRead { cards.read.apply(.succeeded(listing, at)) }
        cards.keep(matterChecks: [try matterCheck(matter), try matterCheck(ref)], of: matter)
        let page = UUID()
        cards.registerOpenedAsk(id: page)
        cards.changeOpenedAsk(id: page, .open(ref))
        cards.reconcile(listing, asked: at.addingTimeInterval(1))
        cards.read.apply(.succeeded(listing, at.addingTimeInterval(1)))
        #expect(!cards.isWithdrawn(ref))
        cards.reconcile(empty, asked: at.addingTimeInterval(2))
        cards.read.apply(.succeeded(empty, at.addingTimeInterval(2)))
        #expect(cards.isWithdrawn(ref))
        #expect(cards.askOnAMatter(ref) == nil)
        #expect(cards.askOnAMatter(matter) != nil)
    }
}

/// Regression case `resolved-card-stays-open` (23 Dec 2026): a request that came and resolved itself between two equal
/// reads leaves after his tap on its notification, though Life answers the read "unchanged".
@MainActor @Test func anUnchangedReadAfterHisTapWithdrawsAResolvedCard() async throws {
    let cards = ThreadRequests(cache: nil)
    let held = try ThreadRead.parsed(#"{"items":[],"version":"v1"}"#)
    cards.readStore.apply(.succeeded(held, at))
    let ask = try #require(try threadListing("dec_00000000000d").cards.first)
    let tap = at.addingTimeInterval(60)
    #expect(cards.hold(ask, at: tap))
    await cards.readStore.read(
        now: { tap.addingTimeInterval(1) }, parse: ThreadRead.parsed,
        fetch: { version in
            #expect(version == "v1")
            return #"{"version":"v1","unchanged":true}"#
        })
    #expect(cards.read.loadedAt == at)
    cards.reconcile(try #require(cards.read.value), asked: try #require(cards.readConfirmedAt))
    #expect(cards.isWithdrawn(ask.ref))
    #expect(cards.ask(ask.ref) == nil)
}

/// Regression case `matter-check-answered-settles`: his answer to a check only its matter's page lists shows settled
/// there at once, and its matter id never becomes an ask for routing.
@MainActor @Test func anAnsweredMatterCheckSettlesOnItsMatter() throws {
    let cards = ThreadRequests(cache: nil)
    let matter = "matter_00000000000a"
    cards.read.apply(.succeeded(try ThreadRead.parsed(#"{"items":[]}"#), at))
    cards.keep(matterChecks: [try matterCheck(matter)], of: matter)
    let shown = try #require(cards.askOnAMatter(matter))
    cards.keepAnswered(shown, by: AnswerRequest(ref: matter, options: ["done"]), at: at, pairing: cards.pairing)
    #expect(cards.askOnAMatter(matter)?.state == .settled)
    #expect(cards.ask(matter) == nil)
    #expect(LifeRefPage(matter, hasHeldAsk: cards.ask(matter) != nil) == .matter)
}

/// Regression case `matter-checks-trimmed`: a matter page `LifeStore` no longer keeps takes its checks with it.
@MainActor @Test func matterChecksAreTrimmedWithTheirPages() throws {
    let cards = ThreadRequests(cache: nil)
    let (kept, evicted) = ("matter_00000000000a", "matter_00000000000b")
    cards.keep(matterChecks: [try matterCheck(kept)], of: kept)
    cards.keep(matterChecks: [try matterCheck(evicted)], of: evicted)
    cards.trimMatterChecks(to: [kept])
    #expect(cards.askOnAMatter(kept) != nil && cards.askOnAMatter(evicted) == nil)
}

/// Regression case `matter-check-undo-reopens`: his Undo of an answer to a matter-only check opens it again on its
/// matter, and its matter id never becomes an ask for routing.
@MainActor @Test func anUndoneMatterCheckOpensAgainOnItsMatter() throws {
    let cards = ThreadRequests(cache: nil)
    let matter = "matter_00000000000a"
    cards.read.apply(.succeeded(try ThreadRead.parsed(#"{"items":[]}"#), at))
    cards.keep(matterChecks: [try matterCheck(matter)], of: matter)
    let shown = try #require(cards.askOnAMatter(matter))
    cards.keepAnswered(shown, by: AnswerRequest(ref: matter, options: ["done"]), at: at, pairing: cards.pairing)
    cards.unsettle(matter)
    #expect(cards.askOnAMatter(matter) == shown)
    #expect(cards.askOnAMatter(matter)?.isAnswerable == true)
    #expect(cards.ask(matter) == nil)
}

/// Regression: queued answers no build can decode count as none, so the next answer taken offline is still kept.
@MainActor @Test func undecodableQueuedAnswersStillKeepTheNextOne() {
    let kept = cache()
    kept.store(#"{"entries":"cut off"#, key: "queued_answers")
    let loopback = testURL("http://127.0.0.1:4242")
    let first = ThreadRequests(cache: kept)
    #expect(first.queued.entries.isEmpty)
    first.queue(AnswerRequest(ref: "card", options: ["done"]), origin: loopback, clientID: "client-a", at: at)
    #expect(ThreadRequests(cache: kept).queued.entries.map(\.request.ref) == ["card"])
}

private func openAsk(
    _ ref: String, _ group: String, waits: Bool = false, state: String = "needs_you", needs: String = "[]"
) -> String {
    #"{"kind":"ask","ref":"\#(ref)","at":"2026-12-23T09:00:00.000Z","state":"\#(state)","isOpen":true,"#
        + #""requestForOwner":{"ref":"\#(ref)","cardVersion":"0","isWaitingOnOwner":\#(waits),"group":"\#(group)","#
        + #""title":"T","question":"Q","asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[],"needs":\#(needs)}}"#
}

/// Nothing open is out of reach: every ask opens by its ref (a notification, a link, "what's waiting on me?"), who
/// questions are gathered for the voices page, fixes for Settings, put off or not, and the badge counts only what waits on
/// him now.
@MainActor @Test func everyOpenAskIsReachable() throws {
    let cards = ThreadRequests(cache: nil)
    let asks = [
        openAsk("dec_1", "agent question", waits: true),
        openAsk("fix:broken/backup", "fix", waits: true, state: "later"),
        openAsk("fix:not-linked/line", "fix"), openAsk("voice:v1", "voice"), openAsk("name:sam", "name"),
        openAsk("person:inf_a", "guessed person"), openAsk("m1", "ending"), openAsk("move:m2/s", "your move"),
    ]
    cards.read.apply(
        .succeeded(try ThreadRead.parsed(#"{"items":[\#(asks.joined(separator: ","))]}"#), at))
    for ref in [
        "dec_1", "fix:broken/backup", "fix:not-linked/line", "voice:v1", "name:sam", "person:inf_a", "m1", "move:m2/s",
    ] { #expect(cards.ask(ref) != nil, "\(ref)") }
    #expect(cards.whoAsks.map(\.ref) == ["voice:v1", "name:sam", "person:inf_a"])
    #expect(cards.fixes.map(\.ref) == ["fix:broken/backup", "fix:not-linked/line"])
    #expect(cards.waitingCount(isDiscarded: { _ in false }) == 1)
}

/// All the badge counts is on screen (the owner, 23 Dec 2026): an agent's question or draft is a row in the thread at the
/// time it was asked, whether or not a chat or a matter holds it, and broken setup is the line above. What the badge
/// leaves out is no row; an answered card leaves, and so does one whose answer waits for Life to be back.
@MainActor @Test func allTheBadgeCountsIsARowOrTheLine() throws {
    let cards = ThreadRequests(cache: nil)
    let asks = [
        openAsk("dec_1", "agent question", waits: true), openAsk("dec_2", "agent question", waits: true),
        openAsk("dec_later", "agent question", waits: true, state: "later"),
        openAsk("fix:broken/ai", "fix", waits: true), openAsk("fix:not-linked/line", "fix"),
        openAsk("voice:v1", "voice"), openAsk("m1", "ending"), openAsk("move:m2/s", "your move"),
    ]
    let read = try ThreadRead.parsed(#"{"items":[\#(asks.joined(separator: ","))]}"#)
    cards.read.apply(.succeeded(read, at))
    let allRows = cards.threadRows { _ in false }
    let rows = allRows.filter(\.isAnswerable).map(\.ref)
    #expect(rows == ["dec_1", "dec_2"])
    #expect(allRows.map(\.ref) == ["dec_1", "dec_2", "dec_later"], "a deferred card stays as a collapsed receipt row")
    #expect(
        cards.threadRows { $0.ref == "dec_2" }.filter(\.isAnswerable).map(\.ref) == ["dec_1"],
        "a draft he discarded is no open row")
    #expect(cards.waitingCount(isDiscarded: { $0.ref == "dec_2" }) == rows.count, "nor in the badge")
    guard case .problem(let broken)? = SetupLine(read) else {
        Issue.record("broken setup has no line")
        return
    }
    #expect(Set(read.waiting.map(\.ref)) == Set(rows + [broken.ref]))
    #expect(cards.waitingCount(isDiscarded: { _ in false }) == rows.count + 1)
    cards.queue(
        AnswerRequest(ref: "dec_1", options: ["done"]), origin: testURL("http://127.0.0.1:4242"), clientID: "a", at: at)
    #expect(cards.threadRows { _ in false }.filter(\.isAnswerable).map(\.ref) == ["dec_2"])
    #expect(cards.waitingCount(isDiscarded: { _ in false }) == 2)
}

/// A card stands between the turns before and after it was asked, with the day it starts, under the same id at every
/// read; older than all that is loaded it is first, and with nothing said it is alone.
@Test func anAskStandsInTheThreadAtItsOwnTime() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    // Asked on 23 December at 9:00.
    let ask = try #require(
        ThreadRead.parsed(#"{"items":[\#(openAsk("dec_1", "agent question", waits: true))]}"#).cards.first)
    let asked = try #require(ask.at)
    let turn = { (hours: Double) in
        ThreadEntry(id: UUID(), at: asked + hours * 3600, words: "w", key: "", phase: .answered)
    }
    let lines = { (entries: [ThreadEntry]) in
        ThreadTimeline(entries: entries, lateReplies: { _ in [] }, calendar: calendar, requests: [ask])
    }
    let (before, after) = (turn(-20), turn(2))
    let timeline = lines([before, after])
    #expect(timeline.lines.map(\.id) == [before.id.uuidString, "ask dec_1", after.id.uuidString])
    #expect(timeline.lines[1] == .request(ask, day: .day(asked, zone: nil), isDayApart: true, isIndependent: true))
    guard case .turn(_, let day, _, _) = timeline.lines[2] else { return }
    #expect(day == nil && timeline.latest == after.id)
    #expect(timeline.lines[1].turnID == lines([]).lines[0].turnID)
    #expect(lines([after]).lines.map(\.id) == ["ask dec_1", after.id.uuidString])
}

/// Regression case `oldest-drawn-ask-answered`: the oldest line drawn was a request, and answering it takes it out of the
/// thread. The turns he had scrolled up to stay drawn; with none of them left, the newest ones are.
@Test func answeringTheOldestDrawnAskKeepsWhatHeReads() throws {
    let ask = try #require(
        ThreadRead.parsed(#"{"items":[\#(openAsk("dec_1", "agent question", waits: true))]}"#).cards.first)
    let asked = try #require(ask.at)
    let entries = (1...20).map {
        ThreadEntry(id: UUID(), at: asked + Double($0) * 3600, words: "w", key: "", phase: .answered)
    }
    let timeline = { (requests: [RequestThreadItem]) in
        ThreadTimeline(entries: entries, lateReplies: { _ in [] }, calendar: .current, requests: requests)
    }
    let oldest = timeline([ask]).lines[0].turnID
    let drawn = Set(entries.map(\.id))
    #expect(timeline([ask]).firstDrawn(from: oldest, count: 8) { drawn.contains($0) } == 0)
    #expect(timeline([]).firstDrawn(from: oldest, count: 8) { drawn.contains($0) } == 0)
    #expect(timeline([]).firstDrawn(from: oldest, count: 8) { _ in false } == 12)
}

/// Regression case `reminder-rings-grouped-over-a-card`: a card asked between two rings stands between them.
@Test func ringsWithACardBetweenThemStayTwoMessages() throws {
    let ask = try #require(
        ThreadRead.parsed(#"{"items":[\#(openAsk("dec_1", "agent question", waits: true))]}"#).cards.first)
    let asked = try #require(ask.at)
    let reminder = try JSONDecoder.wire.decode(
        ThreadWireEntry.Reminder.self,
        from: Data(#"{"id":"rem_a1","revision":1,"ring":1,"state":"waiting","title":"Take your vitamins"}"#.utf8))
    let ring = { (hours: Double) in
        var entry = ThreadEntry(id: UUID(), at: asked + hours * 3600, words: "", key: "", phase: .answered)
        entry.reminder = reminder
        return entry
    }
    let (before, after) = (ring(-1), ring(1))
    let timeline = ThreadTimeline(
        entries: [before, after], lateReplies: { _ in [] }, calendar: .current, requests: [ask])
    #expect(timeline.lines.map(\.id) == [before.id.uuidString, "ask dec_1", after.id.uuidString])
    #expect(timeline.turnID(of: before.id) == before.id)
}

/// Regression case `request-listed-and-repeated` (27 Dec 2026): what an answer lists is not drawn again under it.
@Test func aRequestTheAnswerListsIsDrawnThereAlone() throws {
    let cards = try ["dec_1", "dec_2"].map { ref in
        try #require(ThreadRead.parsed(#"{"items":[\#(openAsk(ref, "agent question", waits: true))]}"#).cards.first)
    }
    var entry = ThreadEntry(
        id: UUID(), at: try #require(cards.first?.at) - 5, words: "What needs me?", key: "", phase: .answered)
    entry.refs = ["dec_1", "dec_2"]
    func drawn(_ answer: String) -> [String] {
        entry.answer = answer
        return ThreadTimeline(entries: [entry], lateReplies: { _ in [] }, calendar: .current, requests: cards).lines
            .dropFirst().map(\.id)
    }
    #expect(drawn("Two things:\n```life:items\n[\"life:dec_1\"]\n```") == ["ask dec_2"])
    #expect(drawn("See [this](life:dec_1).") == ["ask dec_1", "ask dec_2"])
}

/// An answer lists a request replaced since: its replacement is drawn there only while the phone holds the older one.
@MainActor @Test func aReplacementIsNeverHiddenByWhatThePhoneNoLongerHolds() throws {
    let new = openAsk("dec_2", "agent question", waits: true).replacingOccurrences(
        of: #""needs":[]"#, with: #""needs":[],"replaces":"dec_1""#)
    let old =
        #"{"kind":"ask","ref":"dec_1","at":"2026-12-23T08:00:00.000Z","state":"settled","isOpen":false,"#
        + #""requestForOwner":{"title":"T","withdrawn":{"replacedBy":"dec_2"}}}"#
    func drawn(_ items: String) throws -> [String] {
        let cards = ThreadRequests(cache: nil)
        cards.read.apply(.succeeded(try ThreadRead.parsed(#"{"items":[\#(items)]}"#), Date()))
        let rows = cards.threadRows { _ in false }
        let at = try #require(rows.first?.at)
        var entry = ThreadEntry(id: UUID(), at: at - 5, words: "What needs me?", key: "", phase: .answered)
        (entry.refs, entry.answer) = (["dec_1"], "One thing:\n```life:items\n[\"life:dec_1\"]\n```")
        return ThreadTimeline(
            entries: [entry], lateReplies: { _ in [] }, calendar: .current, requests: rows,
            replacedHere: cards.replacedHere(by: rows)
        ).lines.dropFirst().map(\.id)
    }
    #expect(try drawn(new) == ["ask dec_2"])
    #expect(try drawn("\(old),\(new)") == [])
}

@Test func onlyAdjacentDraftCardsReplaceTheirOwnInlineLinks() throws {
    func draft(_ ref: String) throws -> RequestThreadItem {
        let json = openAsk(ref, "agent question", waits: true).replacingOccurrences(
            of: #""needs":[]"#, with: #""needs":[],"draft":{"to":"Nora","text":"Hello"}"#)
        return try #require(ThreadRead.parsed(#"{"items":[\#(json)]}"#).cards.first)
    }
    let requests = try [draft("dec_1"), draft("dec_2"), draft("dec_3")]
    let at = try #require(requests.first?.at)
    var entry = ThreadEntry(id: UUID(), at: at - 5, words: "Prepare replies", key: "", phase: .answered)
    entry.refs = ["dec_1", "dec_2"]
    entry.answer = "[First](life:dec_1) and [second](life:dec_2)"
    func destinations(_ entries: [ThreadEntry], _ cards: [RequestThreadItem]) -> Set<String> {
        let timeline = ThreadTimeline(entries: entries, lateReplies: { _ in [] }, calendar: .current, requests: cards)
        guard case .turn(let turn, _, _, _) = timeline.lines.first else { return [] }
        return turn.draftDestinations
    }
    #expect(destinations([entry], requests) == ["dec_1", "dec_2"])
    #expect(destinations([entry], []) == [])
    let intervening = ThreadEntry(id: UUID(), at: at - 1, words: "Another topic", key: "", phase: .answered)
    #expect(destinations([entry, intervening], requests) == [])
    entry.phase = .sending
    #expect(destinations([entry], requests) == [])
    entry.phase = .stopped
    #expect(destinations([entry], requests) == [])
}
