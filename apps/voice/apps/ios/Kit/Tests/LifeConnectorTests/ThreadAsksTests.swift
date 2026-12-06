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
    asks.beginDraftEdit(.init(ref: "a", title: "Reply", matter: nil, originalText: "Hi"))
    asks.startOver()
    #expect(asks.items.value == nil && asks.queued.entries.isEmpty && asks.caughtUp == nil)
    #expect(asks.naming == nil && asks.namingWords.isEmpty && asks.openedAskRef == nil && asks.draftEdit == nil)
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
    let edit = ThreadAsks.DraftEdit(ref: "dec_1", title: "Reply", matter: "m_1", originalText: "See you at 8")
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
