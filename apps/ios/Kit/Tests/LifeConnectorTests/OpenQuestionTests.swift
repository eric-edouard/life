@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

// Life's questions in the thread: each stays tappable while the chat goes on, and is answered once.

private let asking = """
    Both slots are free. Which one suits you?

    ```life:question
    {"answers":["Friday","Saturday"],"recommended":"Friday"}
    ```
    """

private func record(_ id: Int, words: String, answer: String, askKey: String? = nil) throws -> ThreadWireEntry {
    var fields: [String: Any] = [
        "id": id, "at": ISO8601DateFormatter().string(from: Date(timeIntervalSinceNow: Double(id))), "words": words,
        "answer": answer, "handed": [], "reactions": [], "refs": [],
    ]
    fields["askKey"] = askKey
    return try JSONDecoder.wire.decode(ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: fields))
}

/// A thread where Life asked on entry 4 and the chat went on.
@MainActor private func threadWithAQuestion(_ life: FakeLife) throws -> LifeThread {
    life.asked = { _ in #"{"kind":"reply","entry":6,"text":"Booked.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life)
    thread.adopt([
        try record(4, words: "Book the bike shop", answer: asking), try record(5, words: "Thanks", answer: "Sure."),
    ])
    thread.setOpenQuestions([4])
    return thread
}

@MainActor @Test func anOlderQuestionIsAnsweredOnceAsAReplyToItsEntry() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    let (asked, later) = (thread.entries[0], thread.entries[1])
    #expect(thread.canAnswerQuestion(in: asked) && !thread.canAnswerQuestion(in: later))
    #expect(thread.answerQuestion(in: asked, with: "Friday", screen: MainSessionScreen(tab: "thread")) != nil)
    // The second tap of a double tap asks nothing.
    #expect(!thread.canAnswerQuestion(in: asked))
    #expect(thread.answerQuestion(in: asked, with: "Saturday", screen: MainSessionScreen()) == nil)
    try await until { thread.entries.first { $0.words == "Friday" }?.phase == .answered }
    let sent = try #require(life.askedRequests.withLock { $0.last })
    #expect(life.askedRequests.withLock { $0.count } == 1 && sent.words == "Friday")
    #expect(
        sent.screen?.title
            == "Reply to #4 · Ask: Book the bike shop · Life: Both slots are free. Which one suits you?")
    #expect(life.askedKeys.withLock { $0 } == ["00000000-0000-4000-8000-000000000004"])
    #expect(!thread.canAnswerQuestion(in: asked))
}

@MainActor @Test func aQuestionGoesOnceLifeOrAnotherDeviceClosedIt() throws {
    let thread = try threadWithAQuestion(FakeLife())
    let asked = thread.entries[0]
    // An older page's read says nothing of them.
    thread.setOpenQuestions(nil)
    #expect(thread.canAnswerQuestion(in: asked))
    // Tapped on his other device: its entry holds the tap's key before the next whole read.
    thread.adopt([
        try record(6, words: "Friday", answer: "Booked.", askKey: "00000000-0000-4000-8000-000000000004")
    ])
    #expect(!thread.canAnswerQuestion(in: asked))
    let other = try threadWithAQuestion(FakeLife())
    other.setOpenQuestions([])
    #expect(!other.canAnswerQuestion(in: other.entries[0]))
}

/// Life takes a key with this start for a tap on words it wrote (`isQuestionAskKey`), which approves nothing.
private let tapStart = "00000000-0000-4000-8000-"
private let questionKey = tapStart + "000000000004"

@MainActor @Test func askingATappedAnswerAgainIsStillATap() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    // Life took the tap, then its turn failed.
    life.asked = { _ in #"{"kind":"error","entry":6,"what":"Couldn't answer"}"# }
    thread.answerQuestion(in: thread.entries[0], with: "Friday", screen: MainSessionScreen())
    try await until { thread.entries.first { $0.words == "Friday" }?.phase == .failed }
    let failed = try #require(thread.entries.first { $0.words == "Friday" })
    thread.askAgain(failed.id, screen: MainSessionScreen())
    try await until { life.askedKeys.withLock { $0.count } == 2 }
    // The same from Life's record alone, as another phone or a relaunch has it.
    let other = LifeThread(api: life)
    let kept =
        #"{"id":6,"at":"2026-12-24T09:00:00Z","words":"Friday","error":"Couldn't answer","askKey":"\#(questionKey)","handed":[],"refs":[],"reactions":[]}"#
    other.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(kept.utf8))])
    other.askAgain(other.entries[0].id, screen: MainSessionScreen())
    try await until { life.askedKeys.withLock { $0.count } == 3 }
    let keys = life.askedKeys.withLock { $0.compactMap { $0 } }
    #expect(keys[0] == questionKey && Set(keys).count == 3)
    #expect(keys.allSatisfy { $0.hasPrefix(tapStart) && UUID(uuidString: $0) != nil })
    // His words still show as his.
    #expect(thread.entries.first { $0.words == "Friday" }?.tap == nil)
}

@MainActor @Test func goingOnWithAnInterruptedTapIsStillATap() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    life.asked = { _ in #"{"kind":"error","entry":6,"what":"Interrupted","code":"interrupted"}"# }
    thread.answerQuestion(in: thread.entries[0], with: "Friday", screen: MainSessionScreen())
    try await until { thread.entries.first { $0.words == "Friday" }?.isInterrupted == true }
    let cut = try #require(thread.entries.first { $0.words == "Friday" })
    thread.continueAsk(cut.id, screen: MainSessionScreen())
    try await until { life.askedKeys.withLock { $0.count } == 2 }
    #expect(life.askedKeys.withLock { $0.allSatisfy { $0?.hasPrefix(tapStart) == true } })
    #expect(LifeThread.tapKey().hasPrefix(tapStart) && LifeThread.tapKey() != questionKey)
}

@MainActor @Test func anotherPhonesDifferentAnswerNeitherSwallowsHisNorSticks() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    life.asked = { _ in throw MCPError.offline }
    thread.answerQuestion(in: thread.entries[0], with: "Saturday", screen: MainSessionScreen())
    try await until { thread.entries.first { $0.words == "Saturday" }?.phase == .waiting }
    // Out of reach, Life never replied: the key stays the question's.
    thread.adopt([try record(6, words: "Friday", answer: "Booked.", askKey: questionKey)])
    #expect(Set(thread.entries.map(\.words)).isSuperset(of: ["Friday", "Saturday"]))
    life.asked = { _ in #"{"kind":"error","what":"Not done: this key asked other words."}"# }
    await thread.sendWaiting(screen: MainSessionScreen())
    let refused = try #require(thread.entries.first { $0.words == "Saturday" })
    #expect(refused.phase == .failed && refused.key == questionKey)
    life.asked = { _ in #"{"kind":"reply","entry":7,"text":"Moved.","refs":[],"acts":[]}"# }
    thread.askAgain(refused.id, screen: MainSessionScreen())
    try await until { thread.entries.first { $0.words == "Saturday" }?.phase == .answered }
    let last = try #require(life.askedKeys.withLock { $0.compactMap { $0 }.last })
    #expect(last.hasPrefix(tapStart) && last != questionKey)
}

@Test func theReadNamesItsOpenQuestionsAndASettlingBlockDrawsNothing() throws {
    #expect(try ThreadRead.parsed(#"{"items":[],"openQuestions":[4,9]}"#).openQuestions == [4, 9])
    #expect(try ThreadRead.parsed(#"{"items":[]}"#).openQuestions == nil)
    let settling = "Friday it is.\n\n```life:question\n{\"settles\":[{\"entry\":4,\"how\":\"You told Sam\"}]}\n```"
    #expect(AnswerPart.parts(of: settling) == [.markdown("Friday it is.")])
}
