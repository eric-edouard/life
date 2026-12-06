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
    asks.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, at: at)
    asks.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeB, at: at)
    asks.queue(AnswerRequest(ref: "c", options: ["done"]), origin: lifeA, at: at)
    #expect(ThreadAsks(cache: kept).queued.entries.map(\.request.ref) == ["a", "b", "c"])
    var sent: [String] = []
    await asks.flush(origin: lifeA) { entry in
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
    asks.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, at: at)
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
}

@MainActor private final class Holds {
    var calls: [String] = []
}

/// A voice he named while Life was out of reach leaves the voices to name at once: the row moves on to the next.
@MainActor @Test func aQueuedVoiceLeavesTheVoicesToName() throws {
    let asks = ThreadAsks(cache: nil)
    asks.items.apply(.succeeded(try ThreadRead.parsed(wireText("../e2e/lab_asks.json")), at))
    let first = try #require(asks.voiceAsks.first)
    asks.queue(AnswerRequest(ref: first.ref, options: ["done"]), origin: lifeA, at: at)
    #expect(!asks.voiceAsks.contains { $0.ref == first.ref })
}

/// Another pairing while a queued answer was on its way: the old flush stops there and touches nothing of the new.
@MainActor @Test func aFlushStopsWhenThePairingChangesUnderIt() async {
    let asks = ThreadAsks(cache: nil)
    asks.queue(AnswerRequest(ref: "a", options: ["done"]), origin: lifeA, at: at)
    asks.queue(AnswerRequest(ref: "b", options: ["done"]), origin: lifeA, at: at)
    var sent: [String] = []
    await asks.flush(origin: lifeA) { entry in
        sent.append(entry.request.ref)
        asks.startOver()
        asks.queue(AnswerRequest(ref: "new", options: ["done"]), origin: lifeB, at: at)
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
