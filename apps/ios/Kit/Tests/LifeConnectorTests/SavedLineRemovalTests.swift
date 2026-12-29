@testable import LifeThreadState
import Foundation
import LifeWire
import Synchronization
import Testing

private func answer(_ json: String) throws -> SavedLineAnswer {
    try JSONDecoder().decode(SavedLineAnswer.self, from: Data(json.utf8))
}

private func preview(
    _ confirm: String = "a", cards: [String] = [], matters: Int = 0, todos: Int = 0, copies: Int = 0,
    aloud: Bool = false
) throws -> SavedLinePreview {
    func ids(_ count: Int) -> String { "[\((0..<count).map { #""x\#($0)""# }.joined(separator: ","))]" }
    let lines = cards.map { "\"\($0)\"" }.joined(separator: ",")
    let retained = (0..<copies).map { #"{"id":"ins_\#($0)"}"# }.joined(separator: ",")
    let asked = try answer(
        """
        {"confirm":"\(confirm)","cardLines":[\(lines)],"matters":\(ids(matters)),"retained":[\(retained)],"saidAloud":\(aloud),
        "reaches":{"todoItems":\(ids(todos)),"matters":["one that stays"]}}
        """)
    guard case .asks(let preview) = asked else { throw MCPError.unreadable }
    return preview
}

/// Answers `script` in order, and keeps each `confirm` asked with.
private final class Script: Sendable {
    let left: Mutex<[Result<SavedLineAnswer, MCPError>]>
    let confirms = Mutex<[String?]>([])
    init(_ script: [Result<SavedLineAnswer, MCPError>]) { left = Mutex(script) }

    @MainActor func removal() -> SavedLineRemoval {
        SavedLineRemoval { confirm in
            self.confirms.withLock { $0.append(confirm) }
            return try self.left.withLock { $0.removeFirst() }.get()
        }
    }
}

@Test func theQuestionSaysOnlyWhatGoesAndWhatStays() throws {
    let facts = "Life forgets this and the facts it took from it."
    #expect(SavedLinePreview.title == "Remove this from memory?")
    #expect(try preview().message == facts)
    #expect(
        try preview(
            cards: ["This also withdraws 2 cards.", "1 open draft stays."], matters: 1, todos: 1, copies: 1, aloud: true
        ).message == """
            \(facts)
            You said this aloud. The recording stays, so Life can still learn from it.
            This also withdraws 2 cards.
            1 open draft stays.
            1 matter goes with it.
            1 to-do goes with it.
            Your chat or instructions still contain these words.
            """)
    #expect(
        try preview(matters: 2, todos: 3).message == """
            \(facts)
            2 matters go with it.
            3 to-dos go with it.
            """)
}

/// Life's own answers (`delete-saved-line.test.ts` writes them).
@Test func lifesAnswersToRemoveAreRead() throws {
    guard case .asks(let asked) = try answer(try wireText("life/delete_from_memory.saved_line.json")) else {
        Issue.record("a preview asks")
        return
    }
    #expect(asked.confirm == "0123456789abcdef")
    #expect(
        asked.message == """
            Life forgets this and the facts it took from it.
            This also withdraws 1 card. You edited it.
            1 open draft stays. Life can’t tell if it uses this.
            1 matter goes with it.
            """)
    #expect(try answer(try wireText("life/delete_from_memory.saved_line_done.json")) == .removed())
    #expect(
        try answer(#"{"at":"2026-11-18T10:00:00.000Z","todosLeft":2,"todoError":"left","rebuildError":"later"}"#)
            == .removed(todosLeft: 2))
    #expect(throws: (any Error).self) { try answer("{}") }
}

@MainActor @Test func aRemovalIsAskedFirstThenDone() async throws {
    let shown = try preview()
    let script = Script([.success(.asks(shown)), .success(.removed())])
    let removal = script.removal()
    await removal.read()
    await removal.read()
    #expect(removal.phase == .open && removal.preview == shown)
    #expect(await removal.remove(shown) == false)
    #expect(removal.phase == .removed)
    #expect(script.confirms.withLock { $0 } == [nil, "a"])
}

@MainActor @Test func aSetThatChangedIsAskedAgain() async throws {
    let (first, next) = (try preview("a"), try preview("b", cards: ["This also withdraws 1 card."]))
    let removal = Script([.success(.asks(first)), .success(.asks(next)), .success(.removed())]).removal()
    await removal.read()
    #expect(await removal.remove(first))
    #expect(removal.phase == .open && removal.preview == next)
    #expect(await removal.remove(next) == false)
    #expect(removal.phase == .removed)
}

@MainActor @Test func aLineAlreadyGoneSaysSoOnOpeningAndClosesAfterRemove() async throws {
    let opened = Script([.failure(.alreadyRemoved)]).removal()
    await opened.read()
    #expect(opened.phase == .alreadyRemoved && opened.failure == nil)
    #expect(MCPError.alreadyRemoved.reason == "Already removed from memory")

    // A Remove whose answer was lost: the next one finds it gone.
    let shown = try preview()
    let retried = Script([.success(.asks(shown)), .failure(.unreachable), .failure(.alreadyRemoved)]).removal()
    await retried.read()
    #expect(await retried.remove(shown) == false)
    #expect(retried.phase == .open && retried.failure == MCPError.unreachable.reason)
    #expect(await retried.remove(shown) == false)
    #expect(retried.phase == .removed && retried.failure == nil && retried.todosLeft == 0)
}

/// What became of its to-dos was in the lost answer: he is told to look.
@MainActor @Test func aLostAnswerNeverHidesItsToDos() async throws {
    let shown = try preview(todos: 2)
    let removal = Script([.success(.asks(shown)), .failure(.unreachable), .failure(.alreadyRemoved)]).removal()
    await removal.read()
    _ = await removal.remove(shown)
    #expect(removal.todosLeft == 0)
    _ = await removal.remove(shown)
    #expect(removal.phase == .removed && removal.todosLeft == 2)
}

@MainActor @Test func aReadThatFailedIsTriedAgainOnTheTap() async throws {
    let removal = Script([.failure(.unreachable), .success(.asks(try preview()))]).removal()
    await removal.read()
    #expect(removal.phase == .open && removal.preview == nil && removal.failure != nil)
    await removal.read()
    #expect(removal.preview != nil && removal.failure == nil)
}

@MainActor @Test func toDosLeftOnTheListAreSaidOnceItIsRemoved() async throws {
    let shown = try preview(todos: 2)
    let removal = Script([.success(.asks(shown)), .success(.removed(todosLeft: 2))]).removal()
    await removal.read()
    #expect(removal.todosLeft == 0)
    #expect(await removal.remove(shown) == false)
    #expect(removal.phase == .removed && removal.todosLeft == 2 && removal.failure == nil)
    #expect(
        SavedLineAnswer.leftWords(2) == "Removed from memory. 2 to-dos may still be on your list. Check there.")
    #expect(SavedLineAnswer.leftWords(1) == "Removed from memory. 1 to-do may still be on your list. Check there.")
}
