@testable import LifeCache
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
        "id": id, "at": ISO8601DateFormatter().string(from: Date(timeIntervalSinceNow: Double(id) - 3600)),
        "words": words,
        "answer": answer, "handed": [], "reactions": [], "refs": [],
    ]
    fields["askKey"] = askKey
    return try JSONDecoder.wire.decode(ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: fields))
}

private let severalAsked = """
    Three things for the move.

    ```life:question
    {"questions":[
      {"name":"Van","question":"Which van?","recommended":"Small",
       "answers":[{"answer":"Large"},{"answer":"Small","why":"One trip is enough."}]},
      {"name":"Day","question":"Which day?","answers":[{"answer":"Friday"},{"answer":"Saturday"}]},
      {"name":"Boxes","question":"What do you still need?","several":true,
       "answers":[{"answer":"Tape"},{"answer":"Boxes"}]}
    ]}
    ```
    """

/// A thread where Life asked on entry 4 and the chat went on.
@MainActor private func threadWithAQuestion(
    _ life: FakeLife, asks: String = asking, cache: ReadCache? = nil
) throws -> LifeThread {
    life.asked = { _ in #"{"kind":"reply","entry":6,"text":"Booked.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life, cache: cache)
    thread.adopt([
        try record(4, words: "Book the bike shop", answer: asks), try record(5, words: "Thanks", answer: "Sure."),
    ])
    thread.setOpenQuestions([4])
    return thread
}

@MainActor private func states(_ thread: LifeThread) -> [AskedQuestion.State] {
    thread.questions(in: thread.entries[0]).map(\.state)
}

private let screen = MainSessionScreen(tab: "thread")

@MainActor @Test func anOlderQuestionIsAnsweredOnceAsAReplyToItsEntry() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    let (asked, later) = (thread.entries[0], thread.entries[1])
    #expect(states(thread) == [.open] && thread.questions(in: later).isEmpty)
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Friday", screen: screen))
    // The second tap of a double tap asks nothing.
    #expect(states(thread) == [.answered("Friday")])
    #expect(!thread.answerOpenQuestion(0, in: asked, with: "Saturday", screen: screen))
    try await until { thread.entries.first { $0.words == "Friday" }?.phase == .answered }
    let sent = try #require(life.askedRequests.withLock { $0.last })
    #expect(life.askedRequests.withLock { $0.count } == 1 && sent.words == "Friday")
    #expect(
        sent.screen?.title
            == "Reply to #4 · Ask: Book the bike shop · Life: Both slots are free. Which one suits you?")
    #expect(life.askedKeys.withLock { $0 } == ["00000000-0000-4000-8000-000000000004"])
    // The chat went on, so his bubble says what it answers.
    let reply = try #require(thread.entries.last)
    #expect(thread.questionAnswered(by: reply) != nil)
}

@MainActor @Test func aQuestionGoesOnceLifeOrAnotherDeviceClosedIt() throws {
    let thread = try threadWithAQuestion(FakeLife())
    // An older page's read says nothing of them.
    thread.setOpenQuestions(nil)
    #expect(states(thread) == [.open])
    // Tapped on his other device: its entry holds the tap's key before the next whole read.
    thread.adopt([
        try record(6, words: "Friday", answer: "Booked.", askKey: "00000000-0000-4000-8000-000000000004")
    ])
    #expect(states(thread) == [.answered("Friday")])
    let other = try threadWithAQuestion(FakeLife())
    other.setOpenQuestions([])
    #expect(states(other).isEmpty)
}

@MainActor @Test func eachAnswerSendsImmediatelyWhileOtherQuestionsStayOpenAndClearsStaleSuggestion() async throws {
    let life = FakeLife()
    let release = AsyncStream.makeStream(of: Void.self)
    life.asked = { _ in
        var iterator = release.stream.makeAsyncIterator()
        _ = await iterator.next()
        return #"{"kind":"reply","entry":6,"text":"On it.","refs":[],"acts":[]}"#
    }
    let thread = LifeThread(api: life)
    thread.adopt([try record(4, words: "Move", answer: severalAsked)])
    thread.setOpenQuestions([4])
    thread.setPromptSuggestion(.init(entry: 4, text: "Small van, Friday, and tape"))
    #expect(thread.offeredPromptSuggestion == "Small van, Friday, and tape")

    let asked = thread.entries[0]
    #expect(thread.questions(in: asked).first?.question.answers.map(\.answer) == ["Small", "Large"])
    // Answering one question sends immediately even though two questions remain open.
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Small", screen: screen))
    #expect(thread.isWorking)
    #expect(thread.offeredPromptSuggestion == nil)
    #expect(states(thread) == [.answered("Small"), .open, .open])
    let vanReply = try #require(thread.entries.last)
    #expect(vanReply.words == "Van: Small" && vanReply.phase == .sending)
    #expect(thread.questions(in: asked)[0].delivery == .working(vanReply.id))
    let timelineWhileOpen = thread.timeline(calendar: .current, hiding: [])
    #expect(timelineWhileOpen.hasReplyDirectlyBelow(turnAt: 0, workingID: vanReply.id))
    #expect(timelineWhileOpen.questionTurnAbove(replyAt: 1)?.entry.entry == 4)
    try await until { life.askedRequests.withLock { $0.count } == 1 }

    // Answering a second question while the first is still running sends immediately and adds no duplicate bubble.
    #expect(thread.answerOpenQuestion(1, in: asked, with: "Friday\nafter lunch", screen: screen))
    #expect(states(thread) == [.answered("Small"), .answered("Friday after lunch"), .open])
    let dayReply = try #require(thread.entries.last)
    #expect(dayReply.words == "Day: Friday after lunch")
    #expect(dayReply.key == "00000000-0001-4000-8000-000000000004")
    let timelineTwoInFlight = thread.timeline(calendar: .current, hiding: [])
    #expect(
        timelineTwoInFlight.lines.compactMap {
            if case .turn(let turn, _, _, _) = $0 { turn.hasQuestion } else { nil }
        } == [true, false, false])

    release.continuation.yield()
    release.continuation.yield()
    try await until { thread.entries.filter { $0.answersQuestionsOf == 4 }.allSatisfy { $0.phase == .answered } }
    #expect(
        life.askedRequests.withLock { $0.map(\.words) } == ["Van: Small", "Day: Friday after lunch"])
    #expect(thread.questions(in: asked).prefix(2).map(\.delivery) == [.settled, .settled])
}

@MainActor @Test func replacingADictatedQuestionAnswerKeepsExactInputProvenance() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life, asks: severalAsked)
    let asked = thread.entries[0]
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Small", screen: screen, input: .dictated))
    try await until { life.askedRequests.withLock { $0.count } == 1 }
    #expect(life.askedRequests.withLock { $0.last?.input } == .dictated)
    thread.reopenQuestion(0, in: asked)
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Large", screen: screen, input: .typed))
    try await until { life.askedRequests.withLock { $0.count } == 2 }
    #expect(life.askedRequests.withLock { $0.last?.input } == .typed)
}

@MainActor @Test func offlineAndFailedQuestionRepliesReportAccurateDeliveryState() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life)
    thread.adopt([try record(4, words: "Move", answer: severalAsked)])
    thread.setOpenQuestions([4])
    #expect(thread.answerOpenQuestion(0, in: thread.entries[0], with: "Small", screen: screen))
    try await until { thread.entries.last?.phase == .waiting }
    #expect(thread.questions(in: thread.entries[0])[0].delivery == .waiting)
    #expect(thread.offeredPromptSuggestion == nil)

    // A failed reply reports `.failed` instead of `.settled`, and reopening + picking the same option resends it.
    life.asked = { _ in #"{"kind":"error","entry":6,"what":"Couldn't answer"}"# }
    #expect(thread.answerOpenQuestion(1, in: thread.entries[0], with: "Friday", screen: screen))
    try await until { thread.entries.last?.phase == .failed }
    #expect(thread.questions(in: thread.entries[0])[1].delivery == .failed)
    life.asked = { _ in #"{"kind":"reply","entry":7,"text":"Booked.","refs":[],"acts":[]}"# }
    thread.reopenQuestion(1, in: thread.entries[0])
    #expect(thread.answerOpenQuestion(1, in: thread.entries[0], with: "Friday", screen: screen))
    try await until { thread.entries.last?.phase == .answered }
    #expect(thread.questions(in: thread.entries[0])[1].delivery == .settled)
}

@MainActor @Test func steeredQuestionReplyFollowsSharedTurnThroughWorkingAndFailure() async throws {
    let life = FakeLife()
    let releaseFirst = AsyncStream.makeStream(of: String.self)
    life.asked = { progress in
        let words = life.askedRequests.withLock { $0.last?.words }
        if words == "Van: Small" {
            progress(Data(#"{"kind":"thinking","entry":5}"#.utf8))
            var iterator = releaseFirst.stream.makeAsyncIterator()
            return await iterator.next() ?? #"{"kind":"reply","entry":5,"text":"Done.","refs":[],"acts":[]}"#
        }
        // Steered reply finishes immediately with empty text and points to root entry 5.
        progress(Data(#"{"kind":"thinking","entry":6}"#.utf8))
        return #"{"kind":"reply","entry":6,"replyEntry":5,"text":"","refs":[],"acts":[]}"#
    }
    let thread = LifeThread(api: life)
    thread.adopt([try record(4, words: "Move", answer: severalAsked)])
    thread.setOpenQuestions([4])
    let asked = thread.entries[0]

    #expect(thread.answerOpenQuestion(0, in: asked, with: "Small", screen: screen))
    try await until { thread.entries.last?.entry == 5 }
    let first = try #require(thread.entries.first { $0.entry == 5 })

    // Second answer steers into entry 5: its own reply finishes empty, but delivery stays `.working(first.id)`.
    #expect(thread.answerOpenQuestion(1, in: asked, with: "Friday", screen: screen))
    try await until { thread.entries.contains { $0.entry == 6 && $0.phase == .answered && $0.replyEntry == 5 } }
    #expect(thread.questions(in: asked)[0].delivery == .working(first.id))
    #expect(thread.questions(in: asked)[1].delivery == .working(first.id))

    // If the shared root turn fails, the steered answer also reflects `.failed` (never falsely `.settled`).
    releaseFirst.continuation.yield(#"{"kind":"error","entry":5,"what":"Couldn't finish"}"#)
    try await until { thread.entries.first { $0.entry == 5 }?.phase == .failed }
    #expect(thread.questions(in: asked)[0].delivery == .failed)
    #expect(thread.questions(in: asked)[1].delivery == .failed)
}

@MainActor @Test func aChangedAnswerIsANewReplyToTheSameEntry() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    let asked = thread.entries[0]
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Friday", screen: screen))
    thread.reopenQuestion(0, in: asked)
    #expect(states(thread) == [.open] && thread.questions(in: asked).first?.picked == "Friday")
    // Opened and left as it was: closing reopened questions sends nothing more.
    thread.closeReopenedQuestions()
    #expect(states(thread) == [.answered("Friday")] && thread.entries.count == 3)
    thread.reopenQuestion(0, in: asked)
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Saturday", screen: screen))
    #expect(states(thread) == [.answered("Saturday")])
    try await until { life.askedKeys.withLock { $0.count } == 2 }
    #expect(
        Set(life.askedKeys.withLock { $0 }) == [
            "00000000-0000-4000-8000-000000000004", "00000000-0001-4000-8000-000000000004",
        ])
}

@MainActor @Test func theSameAnswerAgainOnlyClosesTheQuestion() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    let asked = thread.entries[0]
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Friday", screen: screen))
    thread.reopenQuestion(0, in: asked)
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Friday", screen: screen))
    #expect(states(thread) == [.answered("Friday")] && thread.entries.count == 3)
    thread.closeReopenedQuestions()
    #expect(thread.entries.count == 3)
}

@MainActor @Test func aReplyNumberLifeAlreadyTookMovesOnUntilOneIsFree() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    // His other phone answered twice and this one never read it.
    let taken: Set<String> = [questionKey, "00000000-0001-4000-8000-000000000004"]
    life.asked = { _ in
        taken.contains(life.askedKeys.withLock { $0.last.flatMap { $0 } ?? "" })
            ? #"{"kind":"error","what":"Not done: this key asked other words."}"#
            : #"{"kind":"reply","entry":9,"text":"Moved.","refs":[],"acts":[]}"#
    }
    #expect(thread.answerOpenQuestion(0, in: thread.entries[0], with: "Saturday", screen: screen))
    for tries in 1...2 {
        try await until {
            life.askedKeys.withLock { $0.count } == tries
                && thread.entries.first { $0.words == "Saturday" }?.phase == .failed
        }
        thread.askAgain(try #require(thread.entries.first { $0.words == "Saturday" }).id, screen: screen)
    }
    try await until { thread.entries.first { $0.words == "Saturday" }?.phase == .answered }
    #expect(life.askedKeys.withLock { $0.last.flatMap { $0 } } == "00000000-0002-4000-8000-000000000004")
}

@MainActor @Test func aTapDropsTheBarForThatQuestionAlone() throws {
    let thread = try threadWithAQuestion(FakeLife(), asks: severalAsked)
    let asked = thread.entries[0]
    thread.replyTarget = .init(entry: asked, quote: "Which day?", question: 1)
    #expect(thread.answerOpenQuestion(0, in: asked, with: "Small", screen: screen))
    #expect(thread.replyTarget != nil)
    #expect(thread.answerOpenQuestion(1, in: asked, with: "Friday", screen: screen))
    #expect(thread.replyTarget == nil)
}

@Test func tickedAnswersReadBackWhateverCommasTheyHold() {
    let question = LifeBlock.Question(
        answers: ["Paris, France", "Rome", "Oslo, Norway", "Rome"].map { .init(answer: $0) }, isSeveral: true)
    #expect(question.answers.map(\.answer) == ["Paris, France", "Rome", "Oslo, Norway"])
    for ticked: Set<String> in [["Paris, France"], ["Rome", "Paris, France"], ["Oslo, Norway", "Rome"]] {
        #expect(question.ticked(in: question.words(ticked: ticked)) == ticked)
    }
    #expect(question.words(ticked: ["Rome", "Paris, France"]) == "Paris, France, Rome")
    #expect(question.ticked(in: "Rome or Paris").isEmpty && question.ticked(in: "").isEmpty)
}

@Test func oneAnswerAsksOnce() {
    let twice = severalAsked + "\n\nAnd one more?\n\n" + asking
    let asked = AnswerPart.parts(of: twice).compactMap { part -> [LifeBlock.Question]? in
        if case .block(.questions(let questions)) = part { questions } else { nil }
    }
    #expect(asked.count == 1 && asked.first?.count == 3)
    // One answer written twice is no choice.
    let same = "Sure?\n\n```life:question\n{\"answers\":[\"Yes\",\"Yes\"]}\n```"
    #expect(AnswerPart.parts(of: same) == [.markdown("Sure?")])
}

@MainActor @Test func aQuestionLifeSettledSaysHowAndCanBeOpenedAgain() throws {
    let thread = try threadWithAQuestion(FakeLife(), asks: severalAsked)
    let settling =
        "Noted.\n\n```life:question\n{\"settles\":[{\"entry\":4,\"name\":\"Day\",\"how\":\"You told Sam\"}]}\n```"
    thread.adopt([try record(6, words: "Friday then", answer: settling)])
    #expect(states(thread) == [.open, .settled(how: "You told Sam"), .open])
    thread.reopenQuestion(1, in: thread.entries[0])
    #expect(states(thread) == [.open, .open, .open])
}

@MainActor @Test func hisAnswerStandsInPlaceOfHisBubbleRightAfterItsQuestion() throws {
    let key = "00000000-0000-4000-8000-000000000004"
    let turns = { (entries: [ThreadWireEntry]) -> [Bool] in
        let thread = LifeThread(api: FakeLife())
        thread.adopt(entries)
        return thread.timeline(calendar: .current, hiding: []).lines.compactMap {
            if case .turn(let turn, _, _, _) = $0 { turn.hasQuestion } else { nil }
        }
    }
    let (question, reply) = (
        try record(4, words: "Book the bike shop", answer: asking),
        try record(6, words: "Friday", answer: "Booked.", askKey: key)
    )
    #expect(turns([question, reply]) == [true, false])
    #expect(turns([question, try record(5, words: "Thanks", answer: "Sure."), reply]) == [true, true, true])
    // A changed answer keeps his bubble, and the questions keep their place above both.
    let thread = LifeThread(api: FakeLife())
    let changed = try record(
        7, words: "Saturday", answer: "Moved.", askKey: "00000000-0001-4000-8000-000000000004")
    thread.adopt([question, reply, changed, try record(8, words: "Thanks", answer: "Sure.")])
    #expect(
        thread.timeline(calendar: .current, hiding: []).lines.map(\.isUnderItsQuestions) == [false, true, true, false])
    // The pin stays on the questions while he answers them, also while he speaks to Life.
    let spoken = ThreadTimeline(
        entries: Array(thread.entries.dropLast()), lateReplies: { _ in [] }, calendar: .current,
        pendingSpokenWakeID: UUID())
    #expect(spoken.lastRead == 0)
}

/// Life takes a key with this start for a tap on words it wrote (`isQuestionAskKey`), which approves nothing.
private let questionKey = "00000000-0000-4000-8000-000000000004"

@MainActor @Test func askingATappedAnswerAgainIsStillATap() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    // Life took the tap, then its turn failed.
    life.asked = { _ in #"{"kind":"error","entry":6,"what":"Couldn't answer"}"# }
    thread.answerOpenQuestion(0, in: thread.entries[0], with: "Friday", screen: screen)
    try await until { thread.entries.first { $0.words == "Friday" }?.phase == .failed }
    let failed = try #require(thread.entries.first { $0.words == "Friday" })
    thread.askAgain(failed.id, screen: screen)
    try await until { life.askedKeys.withLock { $0.count } == 2 }
    // The same from Life's record alone, as another phone or a relaunch has it.
    let other = LifeThread(api: life)
    let kept =
        #"{"id":6,"at":"2026-12-24T09:00:00Z","words":"Friday","error":"Couldn't answer","askKey":"\#(questionKey)","handed":[],"refs":[],"reactions":[]}"#
    other.adopt([try JSONDecoder.wire.decode(ThreadWireEntry.self, from: Data(kept.utf8))])
    other.askAgain(other.entries[0].id, screen: screen)
    try await until { life.askedKeys.withLock { $0.count } == 3 }
    let keys = life.askedKeys.withLock { $0.compactMap { $0 } }
    // The next reply to the same questions, on both paths.
    #expect(keys == [questionKey, "00000000-0001-4000-8000-000000000004", "00000000-0001-4000-8000-000000000004"])
    #expect(keys.allSatisfy { UUID(uuidString: $0) != nil })
    // His words still show as his.
    #expect(thread.entries.first { $0.words == "Friday" }?.tap == nil)
}

/// The failed row's "Try again" once sent a quick answer as words he wrote, which may publish a page (review of #6098).
@MainActor @Test func aQuickAnswerAskedAgainIsStillATap() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    life.asked = { _ in #"{"kind":"error","entry":6,"what":"Couldn't answer"}"# }
    thread.ask("Put it online", screen: screen, key: LifeThread.tapKey())
    try await until { thread.entries.first { $0.words == "Put it online" }?.phase == .failed }
    let failed = try #require(thread.entries.first { $0.words == "Put it online" })
    thread.askAgain(failed.id, screen: screen)
    try await until { life.askedKeys.withLock { $0.count } == 2 }
    #expect(life.askedKeys.withLock { $0 }.allSatisfy(QuestionReply.isTap))
}

@MainActor @Test func goingOnWithAnInterruptedTapIsStillATap() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    life.asked = { _ in #"{"kind":"error","entry":6,"what":"Interrupted","code":"interrupted"}"# }
    thread.answerOpenQuestion(0, in: thread.entries[0], with: "Friday", screen: screen)
    try await until { thread.entries.first { $0.words == "Friday" }?.isInterrupted == true }
    let cut = try #require(thread.entries.first { $0.words == "Friday" })
    thread.continueAsk(cut.id, screen: screen)
    try await until { life.askedKeys.withLock { $0.count } == 2 }
    // "Continue" is a tap, and no answer.
    let last = life.askedKeys.withLock { $0.last.flatMap { $0 } }
    #expect(QuestionReply.isTap(last) && QuestionReply.parse(last) == nil)
    #expect(QuestionReply.isTap(questionKey) && !QuestionReply.isTap(UUID().uuidString) && !QuestionReply.isTap(nil))
}

@MainActor @Test func anotherPhonesDifferentAnswerNeitherSwallowsHisNorSticks() async throws {
    let life = FakeLife()
    let thread = try threadWithAQuestion(life)
    life.asked = { _ in throw MCPError.offline }
    thread.answerOpenQuestion(0, in: thread.entries[0], with: "Saturday", screen: screen)
    try await until { thread.entries.first { $0.words == "Saturday" }?.phase == .waiting }
    // Out of reach, Life never replied: the key stays the question's.
    thread.adopt([try record(6, words: "Friday", answer: "Booked.", askKey: questionKey)])
    #expect(Set(thread.entries.map(\.words)).isSuperset(of: ["Friday", "Saturday"]))
    life.asked = { _ in #"{"kind":"error","what":"Not done: this key asked other words."}"# }
    await thread.sendWaiting(screen: screen)
    let refused = try #require(thread.entries.first { $0.words == "Saturday" })
    #expect(refused.phase == .failed && refused.key == questionKey)
    life.asked = { _ in #"{"kind":"reply","entry":7,"text":"Moved.","refs":[],"acts":[]}"# }
    thread.askAgain(refused.id, screen: screen)
    try await until { thread.entries.first { $0.words == "Saturday" }?.phase == .answered }
    let last = try #require(life.askedKeys.withLock { $0.compactMap { $0 }.last })
    #expect(last == "00000000-0001-4000-8000-000000000004")
}

@Test func theReadNamesItsOpenQuestionsAndASettlingBlockDrawsNothing() throws {
    #expect(try ThreadRead.parsed(#"{"items":[],"openQuestions":[4,9]}"#).openQuestions == [4, 9])
    #expect(try ThreadRead.parsed(#"{"items":[]}"#).openQuestions == nil)
    let settling = "Friday it is.\n\n```life:question\n{\"settles\":[{\"entry\":4,\"how\":\"You told Sam\"}]}\n```"
    #expect(AnswerPart.parts(of: settling) == [.markdown("Friday it is.")])
}
