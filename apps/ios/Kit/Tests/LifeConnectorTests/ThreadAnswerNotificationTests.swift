import Foundation
import LifeWire
import Testing

// What the notification of Life's answer keeps to be drawn whole, and when it goes. Made-up words.

private let question = """
    ```life:question
    {"questions":[{"question":"Which train?","answers":[{"answer":"9:12","why":"Sits by the window"},{"answer":"10:40"}]}]}
    ```
    """

/// Entry 50 as Life reads it for its push: `answer` its own, or shared from entry 49 (`holder`).
private func read(
    answer: String?, error: String? = nil, holder: String? = nil, sound: String? = nil
) throws -> ThreadRead {
    func entry(_ id: Int, _ answer: String?, _ error: String? = nil, replyEntry: Int? = nil) -> [String: Any] {
        [
            "kind": "entry", "id": id, "at": "2026-12-16T10:00:00Z", "words": "Plan my Saturday",
            "answer": answer ?? NSNull(), "answeredAt": "2026-12-16T10:00:05Z", "error": error ?? NSNull(),
            "follows": NSNull(), "handed": [Any](), "reactions": [Any](), "refs": [Any](),
            "replyEntry": replyEntry ?? NSNull(), "sound": sound ?? NSNull(),
        ]
    }
    let items =
        [entry(50, answer, error, replyEntry: holder == nil ? nil : 49)] + (holder.map { [entry(49, $0)] } ?? [])
    let page = try JSONSerialization.data(withJSONObject: ["matchedEntryId": 50, "items": items])
    return try ThreadRead.parsed(try #require(String(bytes: page, encoding: .utf8)))
}

@Test func anAnswerPlaysItsOwnSoundAndAFailureNone() throws {
    let sound = "snd_0123456789abcdef"
    func played(_ read: ThreadRead) -> String? { ThreadNotification.of(kind: "thread.answered", read: read)?.sound }
    #expect(played(try read(answer: "Booked.", sound: sound)) == sound)
    #expect(played(try read(answer: nil, holder: "Booked.", sound: sound)) == sound)
    #expect(played(try read(answer: "Booked.")) == nil)
    #expect(played(try read(answer: nil, error: "The site was down.", sound: sound)) == nil)
}

private func kept(_ answer: String) throws -> String? {
    try #require(ThreadNotification.of(kind: "thread.answered", read: try read(answer: answer))).answer
}

@Test func anAnswerIsKeptWholeWithItsBlocksAndNoWebPage() throws {
    let page = "<p>" + String(repeating: "x", count: 60_000) + "</p>"
    let body = try JSONSerialization.data(withJSONObject: ["html": page, "fallback": "Coffee 3, lunch 9."])
    let visual = try #require(String(bytes: body, encoding: .utf8))
    let answer = """
        **Saturday** is free.

        | Time | What |
        |---|---|
        | 10:00 | Market |

        ```life:place
        {"name":"Café Lune","address":"12 Rue Neuve, Lille"}
        ```

        ```life:visual
        \(visual)
        ```

        ```life:made-up
        {}
        ```
        """
    let drawn = AnswerPart.parts(of: try #require(try kept(answer)))
    // The words with the table as they are, the place, the visual in words; a block this phone can't read is gone.
    #expect(
        drawn == [
            .markdown("**Saturday** is free.\n\n| Time | What |\n|---|---|\n| 10:00 | Market |"),
            .block(.place(.init(address: "12 Rue Neuve, Lille", name: "Café Lune"))),
            .markdown("Coffee 3, lunch 9."),
        ])
}

@Test func anAnswerOverTheLimitIsCutAtAParagraphAndKeepsItsQuestion() throws {
    let paragraph = String(repeating: "A word or two. ", count: 60).trimmingCharacters(in: .whitespaces)
    let long = Array(repeating: paragraph, count: 20).joined(separator: "\n\n") + "\n\n" + question
    let text = try #require(try kept(long))
    #expect(text.utf8.count <= 8_000)
    let drawn = AnswerPart.parts(of: text)
    guard case .markdown(let words)? = drawn.first, case .block(.questions(let asked))? = drawn.last else {
        Issue.record("Expected the words, then the question")
        return
    }
    let paragraphs = words.components(separatedBy: "\n\n")
    #expect(paragraphs.last == "The rest is in Life.")
    #expect(paragraphs.count > 2 && paragraphs.dropLast().allSatisfy { $0 == paragraph })
    #expect(asked.first?.answers.map(\.answer) == ["9:12", "10:40"])
}

/// Regression case `cut-after-the-question-said-nothing`: cut below its question, the answer just stopped.
@Test func anAnswerCutAfterItsQuestionSaysSoOnceAtTheEnd() throws {
    let paragraph = String(repeating: "A word or two. ", count: 60).trimmingCharacters(in: .whitespaces)
    let long = ([question] + Array(repeating: paragraph, count: 10)).joined(separator: "\n\n")
    let text = try #require(try kept(long))
    #expect(text.utf8.count <= 8_000)
    let drawn = AnswerPart.parts(of: text)
    guard case .block(.questions)? = drawn.first, case .markdown(let words)? = drawn.last else {
        Issue.record("Expected the question, then the words")
        return
    }
    #expect(words.components(separatedBy: "\n\n").last == "The rest is in Life.")
    #expect(text.components(separatedBy: "The rest is in Life.").count == 2)
}

@Test(arguments: [
    // One table, one unbroken paragraph, a code block and a script of three bytes a letter: nowhere good to cut.
    "| A | B |\n|---|---|\n" + String(repeating: "| one | two |\n", count: 1_000),
    String(repeating: "word ", count: 3_000),
    "```\n" + String(repeating: "let x = 1\n\n", count: 1_000) + "```",
    String(repeating: "ก", count: 5_000),
])
func anAnswerWithNoParagraphToCutAtStillFits(answer: String) throws {
    let text = try #require(try kept(answer + "\n\n" + question))
    #expect(text.utf8.count <= 8_000 && text.utf8.count > 7_000)
    let fences = text.split(separator: "\n").filter { $0.hasPrefix("```") }.count
    #expect(fences.isMultiple(of: 2))
    #expect(AnswerPart.parts(of: text).last.map { if case .block(.questions) = $0 { true } else { false } } == true)
}

@Test func nothingToDrawKeepsNoAnswer() throws {
    #expect(try kept("```life:made-up\n{}\n```") == nil)
    let failed = try #require(
        ThreadNotification.of(kind: "thread.failed", read: try read(answer: nil, error: "Out of reach")))
    #expect(failed.answer == nil && failed.holderId == nil)
}

@Test func anAnswerSharedWithAnotherAskKeepsItsHolder() throws {
    let shared = try #require(
        ThreadNotification.of(kind: "thread.answered", read: try read(answer: nil, holder: "Both are booked.")))
    #expect(shared.entryId == 50 && shared.holderId == 49 && shared.answer == "Both are booked.")
    let own = try #require(ThreadNotification.of(kind: "thread.answered", read: try read(answer: "Yes.")))
    #expect(own.holderId == nil && own.answer == "Yes.")

    // Deleting either entry takes it, on the next read of the thread; a card is never the thread's.
    let info: [AnyHashable: Any] = [
        "kind": "thread.answered", ThreadNotification.entryIdKey: 50, ThreadNotification.holderKey: 49,
    ]
    let taken = [48, 49, 50].map { ThreadNotification.shows(anyOf: [$0], in: info) }
    #expect(taken == [false, true, true])
    let card: [AnyHashable: Any] = ["kind": "requestForOwner.new", ThreadNotification.entryIdKey: 50]
    let isCardTaken = ThreadNotification.shows(anyOf: [50], in: card)
    #expect(!isCardTaken)
}

/// Regression case `ended-push-kept-a-dead-stop`: an answer whose read failed still offered Stop.
@Test func aPushOfWhatEndedNeverOffersStopWhateverItsRead() {
    #expect(ThreadNotification.category(ofPush: "thread.answered") == ThreadNotification.endedCategory)
    #expect(ThreadNotification.category(ofPush: "thread.failed") == ThreadNotification.endedCategory)
    for kind in ["thread.heard", "requestForOwner.new", nil] {
        #expect(ThreadNotification.category(ofPush: kind) == nil)
    }
}

@Test func lifesPushTakesAThreadNotificationInEveryStateAndSparesACardsResult() throws {
    let thread: [AnyHashable: Any] = ["kind": "thread.answered", "pushId": "0123456789abcdef"]
    let card: [AnyHashable: Any] = ["kind": "requestForOwner.new", "pushId": "0123456789abcdef"]
    let gone: Set = ["0123456789abcdef"]
    for isResult in [false, true] {
        #expect(NotificationRoute.isTaken(thread, by: gone, isResult: isResult))
        #expect(!NotificationRoute.isTaken(thread, by: ["fedcba9876543210"], isResult: isResult))
    }
    #expect(NotificationRoute.isTaken(card, by: gone, isResult: false))
    #expect(!NotificationRoute.isTaken(card, by: gone, isResult: true))
    // A read of the open cards removes by `pushId`: a thread's has none there, or it would wipe every answer.
    #expect(try #require(NotificationRoute(userInfo: thread)).pushId == nil)
}

@Test func aTableStaysOffTheBanner() throws {
    let answer = "Two trains:\n\n| Train | Price |\n|---|---|\n| 9:04 | 24 |\n\nTake the first."
    let shown = try #require(ThreadNotification.of(kind: "thread.answered", read: try read(answer: answer)))
    #expect(shown.body == "Two trains: Take the first.")
}
