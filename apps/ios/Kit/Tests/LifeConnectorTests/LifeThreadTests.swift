@testable import LifeCache
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

@Test func anAnswerSplitsIntoWordsAndTheBlocksThatRead() {
    let text = """
        You owe two.

        ```life:items
        ["life:card/a", "life:card/b"]
        ```
          ~~~life:question extra
          {"answers":["Tomas","Nora"],"recommended":"Nora"}
          ~~~
        ```life:unknown
        {}
        ```
        ```life:place
        {"name":"Clinic"}
        ```
        Done.
        """
    let parts = AnswerPart.parts(of: text)
    #expect(
        parts == [
            .markdown("You owe two."), .block(.items(["card/a", "card/b"])),
            .block(
                .questions([
                    .init(answers: [.init(answer: "Tomas"), .init(answer: "Nora")], recommended: "Nora", isPlain: true)
                ])),
            .markdown("Done."),
        ])
}

@Test func retiredPhraseAndWhichPersonBlocksAreDropped() {
    #expect(
        AnswerPart.parts(of: "```life:phrase\n{\"lang\":\"th\",\"mine\":\"Thanks\",\"text\":\"ขอบคุณ\"}\n```").isEmpty)
    #expect(
        AnswerPart.parts(
            of:
                "```life:which_person\n{\"people\":[{\"name\":\"Ana Rivera\",\"line\":\"Google\"},{\"name\":\"Ana Costa\",\"line\":\"Phone\"}]}\n```"
        ).isEmpty)
}

@Test func aFilesBlockReadsWholeOrIsDropped() {
    let id = "file_" + String(repeating: "0a", count: 32)
    let good = #"[{"file":"\#(id)","name":"Rent 2026.xlsx","size":8421,"type":"application/test"}]"#
    #expect(
        AnswerPart.parts(of: "```life:files\n\(good)\n```") == [
            .block(.files([ThreadFile(id: id, name: "Rent 2026.xlsx", type: "application/test", size: 8421)]))
        ])
    for bad in [#"[{"file":"../secret","name":"a"}]"#, #"[{"file":"\#(id)"}]"#, "[]"] {
        #expect(AnswerPart.parts(of: "```life:files\n\(bad)\n```").isEmpty)
    }
}

@Test func aLinksBlockReadsWebLinksAndDropsUnsafeSchemes() throws {
    let single = """
        ```life:links
        {"title":"Release check","line":"Summary","url":"https://github.com/example/repo/pull/42"}
        ```
        """
    let expectedURL = try #require(URL(string: "https://github.com/example/repo/pull/42"))
    #expect(
        AnswerPart.parts(of: single) == [
            .block(.links([.init(url: expectedURL, title: "Release check", line: "Summary")]))
        ])
    for bad in [
        #"{"url":"javascript:alert(1)"}"#,
        #"{"url":"life:matter_0a1b2c3d4e5f"}"#,
        #"{"links":[]}"#,
    ] {
        #expect(AnswerPart.parts(of: "```life:links\n\(bad)\n```").isEmpty)
    }
}

@Test func aFailedAskSaysItsReasonInPlainWords() {
    var entry = ThreadEntry(id: UUID(), at: Date(), words: "Hi", key: "", phase: .failed)
    #expect(entry.failure == "I couldn’t answer that.")
    (entry.why, entry.code) = ("Run agents is off (settings: agentService)", .agentServiceOff)
    #expect(entry.failure == "Life’s agents are off, so nothing can answer yet.")
    (entry.why, entry.code) = ("The Mac is asleep.", nil)
    #expect(entry.failure == "The Mac is asleep.")
}

/// Holds the next fake reply until the test opens it; later calls answer even while that one is held.
private func holdReply(_ life: FakeLife) -> (hasStarted: () -> Bool, release: () -> Void) {
    let started = Mutex(false)
    let (stream, continuation) = AsyncStream<Void>.makeStream()
    life.asked = { _ in
        let wasStarted = started.withLock { value in
            defer { value = true }
            return value
        }
        if !wasStarted { for await _ in stream {} }
        return replyText
    }
    return ({ started.withLock { $0 } }, { continuation.finish() })
}

@MainActor @Test func presenceIsEmptyCoalescedAndNeverHoldsSend() async throws {
    let life = FakeLife()
    let held = holdReply(life)
    defer { held.release() }
    let thread = LifeThread(api: life)
    thread.canReconnect = false
    await thread.keepWarm()
    #expect(life.askedRequests.withLock { $0.isEmpty })
    thread.canReconnect = true
    let warm = Task { await thread.keepWarm() }
    try await until { held.hasStarted() }
    await thread.keepWarm()
    #expect(life.askedRequests.withLock { $0 } == [.present])
    #expect(life.askedKeys.withLock { $0 } == [nil])
    #expect(thread.entries.isEmpty)
    thread.ask("Is it Friday?", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    #expect(life.askedRequests.withLock { $0.map(\.words) } == [nil, "Is it Friday?"])
    held.release()
    await warm.value
}

private let fieldAtRest = ComposerRest(text: "", isFocused: false, isDictating: false, hasAttachments: false)

/// A thread in front with Life in reach, whose every opening Life answers `spoke`.
@MainActor private func threadInFront(_ life: FakeLife, spoke: Bool = true) -> LifeThread {
    life.asked = { _ in #"{"done":true,"spoke":\#(spoke)}"# }
    let thread = LifeThread(api: life)
    (thread.canReconnect, thread.isOnMainThread) = (true, true)
    return thread
}

@MainActor @Test func openingTheAppReadsTheThreadAgainOnlyWhenLifeSpoke() async throws {
    let life = FakeLife()
    let thread = threadInFront(life)
    let reads = Mutex(0)
    thread.refreshConversation = { reads.withLock { $0 += 1 } }
    await thread.opened(field: fieldAtRest)
    #expect(life.askedRequests.withLock { $0 } == [.opened])
    #expect(reads.withLock { $0 } == 1 && thread.entries.isEmpty)
    // The view does the jump and clears it.
    thread.scroll = ThreadScroll()
    life.asked = { _ in #"{"done":true,"spoke":false}"# }
    thread.wentToBackground()
    await thread.opened(field: fieldAtRest)
    life.asked = { _ in throw MCPError.offline }
    thread.wentToBackground()
    await thread.opened(field: fieldAtRest)
    #expect(life.askedRequests.withLock { $0.count } == 3)
    #expect(reads.withLock { $0 } == 1 && thread.entries.isEmpty)
}

/// His last ask is pinned at the top: Life's first message still shows. The thread moves with the message, never before
/// it, and stays where it is when Life has nothing to say or the read fails.
@MainActor @Test func lifeSpeakingFirstTakesThePinnedAskOffTheTopOnce() async throws {
    for (spoke, isRead) in [(true, true), (true, false), (false, true)] {
        let life = FakeLife()
        let thread = threadInFront(life, spoke: spoke)
        thread.keepsBottomOnGrowth = false
        thread.adopt([try wireEntry(1, words: "Plan my week", answer: "Done.")])
        let message = try wireEntry(2, words: "", answer: "Your train leaves at six.")
        var jumpBeforeTheMessage: ThreadScroll.Jump?
        thread.refreshConversation = {
            jumpBeforeTheMessage = thread.scroll.jump
            if isRead { thread.adopt([message]) }
        }
        await thread.opened(field: fieldAtRest)
        #expect(jumpBeforeTheMessage == nil)
        #expect(thread.scroll.jump?.target == (spoke && isRead ? .firstMessage : nil))
        // A later read is no first message.
        thread.scroll = ThreadScroll()
        thread.adopt([try wireEntry(3, words: "", answer: "Late.")])
        #expect(thread.scroll.jump == nil)
    }
}

@MainActor @Test func lifeSpeakingFirstLeavesAThreadThatMovedMeanwhile() async throws {
    let moves: [@MainActor @Sendable (LifeThread) -> Void] = [
        { $0.isAtBottom = false },
        { $0.scroll.dragged() },
        { $0.ask("Is it Friday?", screen: MainSessionScreen()) },
        {
            // A notification's jump, over before the message is read.
            $0.scroll.go(.entry(UUID()))
            if let token = $0.scroll.jump?.token { $0.scroll.clear(token) }
        },
    ]
    for move in moves {
        let life = FakeLife()
        let thread = threadInFront(life)
        let message = try wireEntry(2, words: "", answer: "Your train leaves at six.")
        thread.refreshConversation = {
            move(thread)
            thread.adopt([message])
        }
        await thread.opened(field: fieldAtRest)
        #expect(thread.scroll.jump?.target != .firstMessage)
    }
}

@MainActor @Test func onlyALaunchOrAReturnFromTheBackgroundIsAnOpening() async throws {
    let life = FakeLife()
    let thread = threadInFront(life, spoke: false)
    await thread.opened(field: fieldAtRest)
    // Inactive and active again: Control Center, a system prompt, the app switcher.
    await thread.opened(field: fieldAtRest)
    #expect(life.askedRequests.withLock { $0.count } == 1)
    thread.wentToBackground()
    await thread.opened(field: fieldAtRest)
    await thread.opened(field: fieldAtRest)
    #expect(life.askedRequests.withLock { $0.count } == 2)
}

@MainActor @Test func anOpeningTellsNothingWhileHeIsDoingSomething() async throws {
    let busyFields = [
        ComposerRest(text: "Call", isFocused: false, isDictating: false, hasAttachments: false),
        ComposerRest(text: "", isFocused: true, isDictating: false, hasAttachments: false),
        ComposerRest(text: "", isFocused: false, isDictating: true, hasAttachments: false),
        ComposerRest(text: "", isFocused: false, isDictating: false, hasAttachments: true),
    ]
    for field in busyFields {
        let life = FakeLife()
        await threadInFront(life).opened(field: field)
        #expect(life.askedRequests.withLock { $0.isEmpty })
    }
    let busyThreads: [@MainActor (LifeThread) -> Void] = [
        { $0.isOnMainThread = false },
        { $0.isAtBottom = false },
        { $0.scroll.go(.entry(UUID())) },
    ]
    for become in busyThreads {
        let life = FakeLife()
        let thread = threadInFront(life)
        become(thread)
        await thread.opened(field: fieldAtRest)
        #expect(life.askedRequests.withLock { $0.isEmpty })
        // The opening is used: nothing is told later in the same visit.
        (thread.isOnMainThread, thread.isAtBottom) = (true, true)
        thread.scroll = ThreadScroll()
        await thread.opened(field: fieldAtRest)
        #expect(life.askedRequests.withLock { $0.isEmpty })
    }
}

@MainActor @Test func anAskGetsItsAnswerAndAnOfflineOneWaits() async throws {
    let life = FakeLife()
    life.asked = { progress in
        progress(Data(#"{"kind":"reaction","with":"👀"}"#.utf8))
        progress(Data(#"{"kind":"step","verb":"Reading","what":"the card"}"#.utf8))
        progress(Data(#"{"kind":"words","text":"Friday "}"#.utf8))
        return #"{"kind":"reply","entry":4,"text":"Friday works.","refs":[],"acts":[]}"#
    }
    let thread = LifeThread(api: life)
    thread.ask("  Does Friday work?  ", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    let e = try #require(thread.entries.first)
    #expect(e.words == "Does Friday work?" && e.phase == .answered && e.entry == 4)
    #expect(e.answer == "Friday works." && e.lifeReaction == "👀" && thread.live.isEmpty)
    life.asked = { _ in throw MCPError.offline }
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .waiting }
    #expect(thread.entries.last?.phase == .waiting)
    #expect(life.askedKeys.withLock { $0.count } == 2)
}

/// Stop on a draft still waiting for his computer: Life coming back never writes it.
@MainActor @Test func anAskDroppedWhileItWaitsIsNeverSent() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life)
    let id = try #require(thread.ask("Draft a reply", screen: MainSessionScreen()))
    try await until { thread.entries.last?.phase == .waiting }
    thread.drop(waiting: id)
    #expect(thread.entries.isEmpty)
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(life.askedKeys.withLock { $0.count } == 1)
}

@MainActor @Test func aReplyNamesItsAnswerAndLeavesHisWordsAlone() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":4,"text":"Friday works.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life)
    let plain = MainSessionScreen(tab: "thread")
    #expect(thread.replying(on: plain) == plain)
    thread.ask("Does Friday work?", screen: plain)
    try await until { thread.entries.first?.phase == .answered }
    let answered = try #require(thread.entries.first)
    thread.replyTarget = .init(entry: answered, quote: "Friday works.")
    thread.ask("Book it", screen: thread.replying(on: plain))
    try await until { life.askedRequests.withLock { $0.count } == 2 }
    let sent = try #require(life.askedRequests.withLock { $0.last })
    #expect(sent.words == "Book it" && sent.screen?.tab == "thread")
    #expect(sent.screen?.title == "Reply to #4 · Ask: Does Friday work? · Life: Friday works.")
    #expect(ThreadNotification.replyTitle(entry: 4, words: "Friday?", result: " \n") == "Reply to #4 · Ask: Friday?")
    // Another Life never gets a reply to this one's answer.
    thread.startOver()
    #expect(thread.replyTarget == nil)
}

/// Each answer to his ask begins once (its haptic), however many words, tools or parts it has, and whole or streamed;
/// words sharing an earlier ask's answer, a failure, a stop and history begin none.
@MainActor @Test func anAnswerBeginsOnceAndHistoryNever() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    func ask(_ lines: [String], _ end: String) async throws {
        life.asked = { progress in
            for line in lines { progress(Data(line.utf8)) }
            return end
        }
        let id = try #require(thread.ask("Hello", screen: MainSessionScreen()))
        try await until { ![.sending, .waiting].contains(thread.entries.first { $0.id == id }?.phase) }
    }
    func reply(_ entry: Int, _ text: String) -> String {
        #"{"kind":"reply","entry":\#(entry),"text":"\#(text)","refs":[],"acts":[]}"#
    }
    let words = #"{"kind":"words","text":"Friday "}"#
    let step = #"{"kind":"step","verb":"Reading","what":"the card"}"#
    try await ask([step, words, words, step, words], reply(4, "Friday works."))
    #expect(thread.answersBegun == 1)
    try await ask([], reply(5, "Whole."))
    #expect(thread.answersBegun == 2)
    try await ask(
        [#"{"kind":"thinking","entry":6}"#], #"{"kind":"reply","entry":6,"replyEntry":5,"text":"","refs":[],"acts":[]}"#
    )
    #expect(thread.answersBegun == 2 && thread.asksFailed == 0)
    try await ask([step], #"{"kind":"error","what":"Try again."}"#)
    #expect(thread.answersBegun == 2 && thread.asksFailed == 1)
    thread.adopt([try wireEntry(1, words: "Old", answer: "Then.")])
    #expect(thread.answersBegun == 2 && thread.asksFailed == 1)
    #expect(thread.asksSent == 4)

    // A read on reconnect settles what the stream didn't: felt too, a shared follow-up's aside.
    life.asked = { _ in throw MCPError.offline }
    func settled(_ entry: Int, answer: String? = nil, error: String? = nil, replyEntry: Int? = nil) async throws {
        let id = try #require(thread.ask("Later \(entry)", screen: MainSessionScreen()))
        try await until { thread.entries.first { $0.id == id }?.phase == .waiting }
        var record = try wireEntry(entry, words: "Later \(entry)", answer: answer, error: error)
        record.askKey = life.askedKeys.withLock { $0.last ?? nil }
        record.replyEntry = replyEntry
        for _ in 0..<2 { thread.adopt([record]) }
    }
    try await settled(7, answer: "Friday.")
    #expect(thread.answersBegun == 3 && thread.asksFailed == 1)
    try await settled(8, error: "Try again.")
    #expect(thread.answersBegun == 3 && thread.asksFailed == 2)
    try await settled(9, answer: "Friday.", replyEntry: 7)
    #expect(thread.answersBegun == 3 && thread.asksFailed == 2)
    // An answer already on screen when the stream dropped was felt then.
    life.asked = { progress in
        progress(Data(words.utf8))
        throw MCPError.offline
    }
    let id = try #require(thread.ask("Cut off", screen: MainSessionScreen()))
    try await until { thread.live[id]?.connection == .offline }
    #expect(thread.answersBegun == 4)
    var cutOff = try wireEntry(10, words: "Cut off", answer: "Friday works.")
    cutOff.askKey = life.askedKeys.withLock { $0.last ?? nil }
    // Its call ends just after its words show.
    try await until {
        thread.adopt([cutOff])
        return thread.entries.first { $0.id == id }?.phase == .answered
    }
    #expect(thread.answersBegun == 4 && thread.asksFailed == 2)
}

/// An ask of an earlier launch that Life answered meanwhile is history by the time this launch reads it.
@MainActor @Test func anAskOfAnEarlierLaunchIsNeverFeltAsItsAnswerIsRead() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    let first = LifeThread(api: life, cache: cache)
    first.ask("Hello", screen: MainSessionScreen())
    try await until { first.entries.first?.phase == .waiting }
    await first.savesWritten()
    let restored = LifeThread(api: life, cache: cache)
    var record = try wireEntry(4, words: "Hello", answer: "Done.")
    record.askKey = life.askedKeys.withLock { $0.last ?? nil }
    restored.adopt([record])
    #expect(restored.entries.map(\.phase) == [.answered])
    #expect(restored.answersBegun == 0 && restored.asksSent == 0)
}

@MainActor @Test func filesGoWithAnAskEvenAloneAndIntoAMattersConversation() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":9,"text":"A receipt.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life)
    let photo = ThreadFile(id: "file_a", name: "Receipt.jpg", type: "image/jpeg")
    #expect(thread.ask("Look", files: [photo], screen: MainSessionScreen(), matter: "matter/m") != nil)
    try await until { thread.entries.first?.phase == .answered }
    #expect(thread.entries.first?.files == [photo] && thread.entries.first?.words == "Look")
    let sentMatter = try #require(life.askedRequests.withLock { $0.first })
    #expect(
        sentMatter.matter == "matter/m"
            && sentMatter.files == [.init(id: "file_a", name: "Receipt.jpg", type: "image/jpeg")])
    #expect(thread.ask(" ", files: [photo], screen: MainSessionScreen()) != nil)
    try await until { life.askedRequests.withLock { $0.count } == 2 }
    #expect(
        life.askedRequests.withLock { $0.last?.files } == [.init(id: "file_a", name: "Receipt.jpg", type: "image/jpeg")]
            && life.askedRequests.withLock { $0.last?.words } == nil)
    let request = try #require(life.askedRequests.withLock { $0.last })
    let encoded = try JSONEncoder().encode(request)
    let body = try #require(JSONSerialization.jsonObject(with: encoded) as? [String: Any])
    #expect(body["words"] == nil && body["files"] != nil)
    #expect(thread.ask("  ", screen: MainSessionScreen()) == nil)
    // Told on a matter's card with a photo: Ask Life handles it directly with both matter context and attached files.
    #expect(
        thread.tell(
            about: .init(.request, ref: "dec_a", title: "Dentist"), matter: "matter/m", "This one", files: [photo])
            != nil)
    try await until { life.askedRequests.withLock { $0.count } == 3 }
    let told = try #require(life.askedRequests.withLock { $0.last })
    #expect(told.matter == "matter/m" && told.words == "This one" && told.files?.count == 1)
}

@MainActor @Test func askingAgainAFailedRecordKeepsItsFiles() async throws {
    let life = FakeLife()
    let thread = LifeThread(api: life)
    let photo = ThreadFile(id: "file_a", name: "Receipt.jpg", type: "image/jpeg", size: 3)
    var record = try wireEntry(7, words: "", error: "Down")
    record.files = [photo]
    thread.adopt([record])
    let failed = try #require(thread.entries.first { $0.entry == 7 })
    thread.askAgain(failed.id, screen: MainSessionScreen())
    try await until { life.askedRequests.withLock { !$0.isEmpty } }
    #expect(life.askedRequests.withLock { $0.first?.files?.map(\.id) } == ["file_a"])
    #expect(life.askedRequests.withLock { $0.first?.words } == nil)
}

@MainActor @Test func tellingLifeAboutAnItemIsHisTurnPrefixedWithItsTitleAndOpeningIt() async throws {
    let life = FakeLife()
    let held = holdReply(life)
    defer { held.release() }
    let thread = LifeThread(api: life)
    #expect(thread.tell(about: .init(.request, ref: "card/a", title: "Dentist"), "  ") == nil)
    #expect(thread.entries.isEmpty)
    let told = thread.tell(about: .init(.request, ref: "card/a", title: "Dentist"), " I moved it ")
    let e = try #require(thread.entries.first)
    #expect(told == e.id)
    #expect(e.words == "About Dentist: I moved it")
    #expect(e.screen == MainSessionScreen(open: "card/a", tab: "thread", title: "Dentist"))
    try await until { held.hasStarted() }
    #expect(thread.entries.first?.phase == .sending && thread.isWorking)
    #expect(thread.scroll.jump?.target == .sent(e.id))
    let otherID = UUID()
    thread.scroll.go(.entry(otherID))
    let focus = thread.scroll
    held.release()
    try await until { thread.entries.first?.phase == .answered }
    #expect(thread.scroll == focus)
    #expect(thread.entries.first?.answer == "Done.")
}

/// Regression case `steer-while-answering`: words he sends while Life answers go out at once (Life steers the answer
/// under way with them); the phone never holds them back until the first answer ends. The field staying open for them
/// is the phone's flow `C21SteerWhileAnsweringTests`.
@MainActor @Test func wordsSentWhileLifeAnswersGoOutAtOnceToSteerIt() async throws {
    let life = FakeLife()
    let held = holdReply(life)
    defer { held.release() }
    let thread = LifeThread(api: life)
    _ = thread.ask("Plan my week", screen: MainSessionScreen())
    try await until { held.hasStarted() }
    #expect(thread.isWorking)
    #expect(thread.ask("Skip Friday", screen: MainSessionScreen()) != nil)
    try await until { life.askedRequests.withLock { $0.count } == 2 }
    #expect(life.askedRequests.withLock { $0.map(\.words) } == ["Plan my week", "Skip Friday"])
}

@MainActor @Test func tellingAMatterSendsHisWordsAsWrittenToItsConversation() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"reply","entry":4,"text":"Told Ask Life.","refs":[],"acts":[]}"# }
    let thread = LifeThread(api: life)
    thread.note(.bluetooth, .allowed)
    #expect(
        thread.tell(about: .init(.request, ref: "dec_a", title: "Dentist"), matter: "matter_a", " Make it Friday ")
            != nil)
    try await until { thread.entries.first?.phase == .answered }
    let sent = try #require(life.askedRequests.withLock { $0.first })
    #expect(sent.words == "Make it Friday" && sent.matter == "matter_a")
    // Unified Ask Life carries pending phone changes on the very next Ask Life turn, matter-scoped or not.
    #expect(sent.phoneChanges?.count == 1)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { life.askedRequests.withLock { $0.count } == 2 }
    let next = try #require(life.askedRequests.withLock { $0.last })
    #expect(next.matter == nil && next.phoneChanges == nil)
}

@MainActor @Test func retryingAFailedTellShowsProgressInTheThread() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"error","what":"Try again."}"# }
    let thread = LifeThread(api: life)
    thread.tell(about: .init(.request, ref: "card/a", title: "Appointment"), "Moved")
    try await until { thread.entries.first?.phase == .failed }
    let failed = try #require(thread.entries.first)
    let held = holdReply(life)
    defer { held.release() }
    thread.askAgain(failed.id, screen: MainSessionScreen())
    try await until { held.hasStarted() }
    #expect(thread.isWorking)
    #expect(thread.entries.first?.phase == .sending)
    held.release()
    try await until { thread.entries.first?.phase == .answered }
}

@MainActor @Test func aResumedInterviewAcceptsAnAnswerWithACachedTurn() async throws {
    let life = FakeLife()
    life.asked = { _ in replyText }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    let first = LifeThread(api: life, cache: cache)
    first.adopt([try wireEntry(4, words: "Hello", answer: "Done.")])
    await first.savesWritten()
    let resumed = LifeThread(api: life, cache: cache)
    #expect(resumed.entries.count == 1)
    var setup = Onboarding()
    setup.begin()
    let screen = Onboarding.screen(
        MainSessionScreen(tab: "thread"), asking: setup.next(known: []), isQuestionShown: true)
    if resumed.ask("I run a shop", screen: screen) != nil, screen.tab == Onboarding.setupInterviewTab {
        setup.answer(.setupInterview, isLeft: false)
    }
    try await until { life.askedRequests.withLock { !$0.isEmpty } }
    #expect(life.askedRequests.withLock { $0.last?.screen?.tab } == Onboarding.setupInterviewTab)
    #expect(setup.answered.contains(.setupInterview))
}

/// A saved thread holding phone changes this build no longer knows (Face ID before Send and the halo, removed 9 Dec 2026) keeps
/// everything else: only those changes are dropped.
@MainActor @Test func aSavedThreadWithARemovedSettingsChangeKeepsTheRest() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    let first = LifeThread(api: life, cache: cache)
    first.ask("Hello", screen: MainSessionScreen())
    try await until { first.entries.last?.phase == .waiting }
    await first.savesWritten()
    let saved = try #require(cache.load("thread"))
    var kept = try #require(JSONSerialization.jsonObject(with: Data(saved.text.utf8)) as? [String: Any])
    kept["changes"] = [
        ["at": "1970-01-01T00:00:00Z", "key": "unknown_setting", "value": "off"],
        ["at": "1970-01-01T00:00:00Z", "key": "halo", "value": "on"],
        ["at": "1970-01-01T00:00:00Z", "key": "appearance", "value": "dark"],
        ["at": "1970-01-01T00:00:00Z", "key": "location", "value": "off"],
    ]
    kept["known"] = ["appearance", "dark", "location", "allowed"]
    cache.store(String(decoding: try JSONSerialization.data(withJSONObject: kept), as: UTF8.self), key: "thread")
    let restored = LifeThread(api: life, cache: cache)
    #expect(restored.entries.map(\.words) == ["Hello"])
    await restored.sendWaiting(screen: MainSessionScreen())
    #expect(life.askedRequests.withLock { $0.last?.phoneChanges?.map(\.key) } == [.location])
}

private let replyText = #"{"kind":"reply","entry":4,"text":"Done.","refs":[],"acts":[]}"#

@MainActor @Test func aRetryReusesItsKeyAndTwoSendsNeverSendTwice() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .waiting }
    #expect(thread.entries[0].phase == .waiting)
    // Hold the first retry while the second sendWaiting runs.
    let held = holdReply(life)
    defer { held.release() }
    let sending = Task { await thread.sendWaiting(screen: MainSessionScreen()) }
    try await until { held.hasStarted() }
    await thread.sendWaiting(screen: MainSessionScreen())
    held.release()
    await sending.value
    let keys = life.askedKeys.withLock { $0 }
    #expect(keys.count == 2 && keys[0] == keys[1] && thread.entries[0].phase == .answered)
}

@MainActor @Test func anUnansweredReplayKeepsLifeWorking() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"entry":4}"# }
    let thread = LifeThread(api: life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.live.values.first?.stage == .reconnecting }
    #expect(thread.entries[0].phase == .sending && thread.entries[0].why == nil)
}

@MainActor @Test func aReactionAndAStopSendNoWordsAndNeverAnswerACheck() async throws {
    let life = FakeLife()
    let held = holdReply(life)
    defer { held.release() }
    let thread = LifeThread(api: life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { held.hasStarted() }
    let askKey = try #require(thread.entries.first?.key)
    await thread.stop()
    held.release()
    try await until { thread.entries.first?.phase == .answered }
    await thread.react(thread.entries[0].id, with: "👍")
    let sent = life.askedRequests.withLock { $0 }
    let keys = life.askedKeys.withLock { $0 }
    #expect(sent.dropFirst().allSatisfy { $0.words == nil })
    #expect(sent.contains { $0.stop == true } && sent.contains { $0.react?.with == "👍" })
    #expect(keys.count >= 2 && keys[1] == askKey)
    #expect(life.requests.withLock { $0.isEmpty })
}

@MainActor @Test func stopBindsToTheFirstUnstoppedAskAndNeverRestopsIt() async throws {
    let life = FakeLife()
    let held = holdReply(life)
    defer { held.release() }
    let thread = LifeThread(api: life)
    thread.ask("First", screen: MainSessionScreen())
    try await until { held.hasStarted() }
    let firstKey = try #require(thread.entries.first?.key)
    life.asked = { _ in #"{"done":true}"# }
    await thread.stop()
    // Pressing Stop again while the first ask is already marked stopped does not re-send Stop for it.
    await thread.stop()
    let stops = life.askedRequests.withLock { $0.filter { $0.stop == true } }
    let keys = life.askedKeys.withLock { $0 }
    #expect(stops.count == 1)
    #expect(keys.count == 2 && keys[1] == firstKey)
}

func wireEntry(
    _ id: Int, words: String, answer: String? = nil, error: String? = nil, at: Date = Date(),
    handed: [[String: Any]] = [], askKey: String? = nil
) throws -> ThreadWireEntry {
    var fields: [String: Any] = [
        "id": id, "at": ISO8601DateFormatter().string(from: at), "words": words, "handed": handed, "reactions": [],
        "refs": [],
    ]
    fields["answer"] = answer
    fields["error"] = error
    fields["askKey"] = askKey
    return try JSONDecoder.wire.decode(ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: fields))
}

/// His ask Life's record now holds shows once, and a waiting ask keeps its key, so the send still happens once.
@MainActor @Test func aReadThatHoldsHisAskShowsItOnceAndAWaitingAskKeepsItsKey() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .waiting }
    thread.adopt([try wireEntry(7, words: "Hello")])
    #expect(thread.entries.count == 1 && thread.entries[0].phase == .waiting)
    life.asked = { _ in replyText }
    await thread.sendWaiting(screen: MainSessionScreen())
    let keys = life.askedKeys.withLock { $0 }
    #expect(keys.count == 2 && keys[0] == keys[1])
}

/// An answered entry the read holds drops the phone's copy, and his reaction survives a read that lacks it.
@MainActor @Test func anAdoptedAnswerDropsItsPendingCopyAndHisReactionSurvives() async throws {
    let life = FakeLife()
    life.asked = { _ in replyText }
    let thread = LifeThread(api: life)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    await thread.react(thread.entries[0].id, with: "👍")
    thread.adopt([try wireEntry(4, words: "Hello", answer: "Done.")])
    #expect(thread.entries.count == 1 && thread.entries[0].answer == "Done.")
    #expect(thread.entries[0].ownerReaction == "👍")
}

/// Regression case `agent-service-error-by-code`: a failed ask is said in the phone's words by the server's `code`, never by
/// matching its text; a line with no code (or one this phone doesn't know) is shown as Life wrote it.
@MainActor @Test func aFailedAsksWordsComeFromItsCodeNotItsText() async throws {
    let answers = [
        (
            #"{"kind":"error","what":"Run agents is off (settings: agentService)","code":"agent_service_off"}"#,
            "Life’s agents are off, so nothing can answer yet."
        ),
        (
            #"{"kind":"error","what":"Life’s agent service refused: 502","code":"agent_service_unreachable"}"#,
            "Life’s agents did not answer. Try again in a moment."
        ),
        (
            #"{"kind":"error","what":"Run agents is off, as it said.","code":"agent_service_asleep"}"#,
            "Run agents is off, as it said."
        ),
        (
            #"{"kind":"error","what":"Life’s agent service is a phrase, not a code."}"#,
            "Life’s agent service is a phrase, not a code."
        ),
    ]
    for (answer, said) in answers {
        let life = FakeLife()
        life.asked = { _ in answer }
        let thread = LifeThread(api: life)
        let id = try #require(thread.ask("Hello", screen: MainSessionScreen()))
        if case .error(_, _, .agentServiceUnreachable, _) = MainSessionResult(answer) {
            try await until { thread.live[id]?.stage == .reconnecting }
            var restored = try #require(thread.entries.first)
            restored.code = .agentServiceUnreachable
            #expect(restored.failure == said)
            life.asked = { _ in replyText }
            try await until { thread.entries.first?.phase == .answered }
            let keys = life.askedKeys.withLock { $0 }
            #expect(keys.count == 2 && keys.first == keys.last)
        } else {
            try await until { thread.entries.first?.phase == .failed }
            #expect(thread.entries.first?.failure == said)
        }
    }
}

/// A retry and a late send carry the screen he wrote on: the setup interview's words stay the interview's, and words
/// written offline name what was open then, whatever the screen says now; with when he wrote them.
@MainActor @Test func aRetriedOrLateAskKeepsTheScreenItWasWrittenOn() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"error","what":"It broke.","entry":4}"# }
    let thread = LifeThread(api: life)
    thread.ask("I run a dive shop", screen: MainSessionScreen(tab: Onboarding.setupInterviewTab))
    try await until { thread.entries.first?.phase == .failed }
    #expect(thread.entries[0].phase == .failed)
    life.asked = { _ in replyText }
    thread.askAgain(thread.entries[0].id, screen: MainSessionScreen(tab: "thread"))
    try await until { thread.entries.first?.phase == .answered }
    #expect(thread.entries[0].phase == .answered)
    #expect(life.askedRequests.withLock { $0.last?.screen?.tab } == Onboarding.setupInterviewTab)
    life.asked = { _ in throw MCPError.offline }
    thread.ask("And this one?", screen: MainSessionScreen(open: "matter:mat_a", tab: "messaging"))
    try await until { thread.entries.last?.phase == .waiting }
    life.asked = { _ in replyText }
    await thread.sendWaiting(screen: MainSessionScreen(tab: "thread"))
    let late = try #require(life.askedRequests.withLock { $0.last })
    #expect(late.screen == MainSessionScreen(open: "matter:mat_a", tab: "messaging"))
    #expect(late.wroteAt == thread.entries.last?.at.formatted(.iso8601))
}

/// What changes on his phone: one per key, the latest; a permission's first sight only remembered, the same state
/// again nothing, a note always; kept in the thread's saved file across a failed ask and a relaunch, sent with his next words, and cleared
/// only by the reply to the ask that carried them (one noted while it ran goes with the next).
@MainActor @Test func phoneChangesCollapseGoWithHisNextWordsAndClearOnlyOnTheirReply() async throws {
    let life = FakeLife()
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    life.asked = { _ in throw MCPError.offline }
    var thread = LifeThread(api: life, cache: cache)
    thread.noteState(.location, .allowed)
    thread.note(.bluetooth, .allowed)
    thread.noteState(.location, .off)
    thread.noteState(.location, .approximate)
    thread.noteState(.microphone, .allowed)
    thread.noteState(.microphone, .allowed)
    thread.note(.opened, .settings)
    thread.note(.opened, .diagnostics)
    thread.ask("Hello", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .waiting }
    func carried() -> [String] {
        life.askedRequests.withLock { $0.last?.phoneChanges ?? [] }.map { "\($0.key.rawValue) \($0.value.rawValue)" }
    }
    #expect(carried() == ["bluetooth allowed", "location approximate", "opened diagnostics"])
    // A failed send keeps them, in the saved file too.
    await thread.savesWritten()
    thread = LifeThread(api: life, cache: cache)
    let held = holdReply(life)
    defer { held.release() }
    let sending = Task { await thread.sendWaiting(screen: MainSessionScreen()) }
    try await until { held.hasStarted() }
    #expect(carried() == ["bluetooth allowed", "location approximate", "opened diagnostics"])
    thread.note(.opened, .pendant)
    held.release()
    await sending.value
    thread.ask("Next", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .answered }
    #expect(carried() == ["opened pendant"])
    thread.ask("Again", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .answered }
    #expect(life.askedRequests.withLock { $0.last?.phoneChanges } == nil)
}

/// A failed entry of Life's record asked again is a new ask with a new key, and the old one is no longer shown.
@MainActor @Test func aFailedEntryOfLifesRecordCanBeAskedAgain() async throws {
    let life = FakeLife()
    life.asked = { _ in replyText }
    let thread = LifeThread(api: life)
    thread.adopt([try wireEntry(9, words: "Hello", error: "It broke.")])
    #expect(thread.entries[0].phase == .failed)
    thread.askAgain(thread.entries[0].id, screen: MainSessionScreen())
    try await until { thread.entries.count == 1 && thread.entries.first?.phase == .answered }
    #expect(thread.entries.count == 1 && thread.entries[0].phase == .answered)
    #expect(life.askedKeys.withLock { $0.count } == 1)
}

@MainActor @Test func aTapOnAQuickEditIsAskedAsATap() async throws {
    let life = FakeLife()
    life.asked = { _ in replyText }
    let thread = LifeThread(api: life)
    thread.ask("Warmer", screen: MainSessionScreen(open: "dec_1", tab: "thread"), tap: true)
    thread.ask("Make it shorter", screen: MainSessionScreen(open: "dec_1", tab: "thread"))
    #expect(thread.entries.map(\.tap) == [true, nil])
    #expect(MainSessionRequest.ask("Warmer", screen: MainSessionScreen(), tap: true, wroteAt: Date()).tap == true)
}

/// A redraft's two answers on the wire (`MainSessionAsk`): a tapped chip carries `tap: true`, his typed change does not,
/// and both name the open ask in `screen.open`, so the server's `edit:tap` and `edit:words` tell them apart.
@Test func aRedraftsTapAndWordsEncodeAsTheWireExpects() throws {
    let screen = MainSessionScreen(open: "dec_1", tab: "thread")
    func wire(_ request: MainSessionRequest) throws -> [String: Any] {
        try #require(JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any])
    }
    let tapped = try wire(.ask("Warmer", screen: screen, tap: true, input: .dictated, wroteAt: Date()))
    let dictated = try wire(.ask("Call Bram", screen: screen, input: .dictated, wroteAt: Date()))
    let typed = try wire(
        .ask(
            "Make it shorter", screen: screen, input: .typed, wroteAt: Date(timeIntervalSince1970: 0),
            phoneChanges: [PhoneChange(at: Date(timeIntervalSince1970: 0), key: .location, value: .off)]))
    let untagged = try wire(.ask("Plain", screen: screen, wroteAt: Date()))
    #expect(tapped["tap"] as? Bool == true && tapped["words"] as? String == "Warmer" && tapped["input"] == nil)
    #expect(dictated["input"] as? String == "dictated" && dictated["tap"] == nil)
    #expect(
        typed["tap"] == nil && typed["input"] as? String == "typed" && typed["words"] as? String == "Make it shorter")
    #expect(untagged["input"] == nil)
    #expect((tapped["screen"] as? [String: Any])?["open"] as? String == "dec_1")
    #expect((typed["screen"] as? [String: Any])?["open"] as? String == "dec_1")
    // When he wrote, and what changed on his phone, as the server's `MainSessionAsk` reads them; none: no field.
    #expect(typed["wroteAt"] as? String == "1970-01-01T00:00:00Z" && tapped["phoneChanges"] == nil)
    #expect(
        typed["phoneChanges"] as? [[String: String]]
            == [["at": "1970-01-01T00:00:00Z", "key": "location", "value": "off"]])
}

@MainActor @Test func retryingAFailedAskPreservesInputProvenance() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"kind":"error","what":"Life gave no answer.","entry":10}"# }
    let thread = LifeThread(api: life)
    let failedID = try #require(thread.ask("Call Bram", screen: MainSessionScreen(), input: .dictated))
    try await until { thread.entries.last?.phase == .failed }
    life.asked = { _ in #"{"kind":"reply","entry":11,"text":"Done.","refs":[],"acts":[{"kind":"done"}]}"# }
    thread.askAgain(failedID, screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .answered }
    #expect(life.askedRequests.withLock { $0.map(\.input) } == [.dictated, .dictated])

    // Retrying a failed historical wire entry (adopted out of a waiting pending ask via askKey) also preserves dictated provenance.
    let life2 = FakeLife()
    life2.asked = { _ in throw URLError(.notConnectedToInternet) }
    let thread2 = LifeThread(api: life2)
    let id2 = try #require(thread2.ask("Call Bram", screen: MainSessionScreen(), input: .dictated))
    try await until { thread2.entries.first { $0.id == id2 }?.phase == .waiting }
    let key2 = try #require(thread2.entries.first { $0.id == id2 }?.key)
    thread2.adopt([try wireEntry(42, words: "Call Bram", error: "Failed once.", askKey: key2)])
    let historicalID = try #require(thread2.entries.first { $0.entry == 42 && $0.key.isEmpty }?.id)
    life2.asked = { _ in #"{"kind":"reply","entry":43,"text":"Done.","refs":[],"acts":[{"kind":"done"}]}"# }
    thread2.askAgain(historicalID, screen: MainSessionScreen())
    try await until { thread2.entries.last?.phase == .answered }
    #expect(life2.askedRequests.withLock { $0.map(\.input) } == [.dictated, .dictated])
}

/// A rating answer (`answer_request_for_owner`) carries `rate` with the mark's wire word and no option, for each of the app's three
/// marks (`RatingMark.of`: 👎 bad, 👍 okay, 🤩 good).
@Test func aRatingAnswerEncodesItsMarkOnTheWire() throws {
    for (mark, word) in [(RatingMark.bad, "bad"), (.okay, "okay"), (.good, "good")] {
        let body = try #require(
            JSONSerialization.jsonObject(with: JSONEncoder().encode(AnswerRequest.rating("dec_1", mark)))
                as? [String: Any])
        #expect(body["rate"] as? String == word && body["ref"] as? String == "dec_1")
        #expect((body["options"] as? [String])?.isEmpty ?? true)
    }
}

@MainActor @Test func aSettingLifeChangedIsAppliedOnceFromItsLiveAnswerAndNeverFromAnError() async throws {
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"reply","entry":4,"text":"Switched to dark.","refs":[],"acts":[{"kind":"setting","key":"appearance","value":"dark"},{"kind":"done"}]}"#
    }
    let thread = LifeThread(api: life)
    var completed = 0
    thread.completedReply = { completed += 1 }
    thread.ask("Switch to dark appearance", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .answered }
    #expect(completed == 1)
    life.asked = { _ in #"{"kind":"error","what":"Life gave no answer.","entry":5}"# }
    thread.ask("Dark mode please", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .failed }
    #expect(completed == 1)
}

/// Regression case `ask-life-items-life-prefix` (30 Nov 2026): the main session's `items` block names asks
/// `life:move:…` while the app looks an ask up by its bare ref (`ThreadRead.ask`), so no row was drawn. Both spellings
/// read bare.
@Test func aCardListNamesItsAsksByTheRefTheAppHolds() {
    let text = "```life:items\n[\"life:move:matter_0a1b2c3d4e5f/obs_0a1b2c3d4e5f\", \"dec_0a1b2c3d4e5f\"]\n```"
    let refs = ["move:matter_0a1b2c3d4e5f/obs_0a1b2c3d4e5f", "dec_0a1b2c3d4e5f"]
    #expect(AnswerPart.parts(of: text) == [.block(.items(refs))])
}

/// The indicator says where his ask stands, never "thinking" before anything thinks (4 Dec 2026).
@MainActor @Test func statusLinesSayWhereTheAskStands() async throws {
    let life = FakeLife()
    let (stream, hold) = AsyncStream<Void>.makeStream()
    defer { hold.finish() }
    life.asked = { progress in
        progress(Data(#"{"kind":"status","state":"received"}"#.utf8))
        progress(Data(#"{"kind":"status","state":"queued"}"#.utf8))
        for await _ in stream {}
        return replyText
    }
    let thread = LifeThread(api: life)
    thread.ask("Help", screen: MainSessionScreen())
    let id = try #require(thread.entries.first?.id)
    try await until { thread.live[id]?.stage == .queued }
    hold.finish()
    try await until { thread.entries.first?.phase == .answered }
}

@MainActor @Test func provisionalBlocksWaitForSettlement() async throws {
    let life = FakeLife()
    let (stream, hold) = AsyncStream<Void>.makeStream()
    let (again, holdAgain) = AsyncStream<Void>.makeStream()
    let (last, holdLast) = AsyncStream<Void>.makeStream()
    defer {
        hold.finish()
        holdAgain.finish()
        holdLast.finish()
    }
    life.asked = { progress in
        for line in [
            #"{"kind":"words","text":"Here are your choices."}"#,
            #"{"kind":"block","type":"place","block":{"name":"Made Up Clinic","address":"1 Made Up Road"}}"#,
            #"{"kind":"block","type":"items","block":["card/sample"]}"#,
        ] {
            progress(Data(line.utf8))
        }
        for await _ in stream {}
        // A later step separates the next words without removing what was read.
        progress(Data(#"{"kind":"step","verb":"Reading","what":"Again"}"#.utf8))
        for await _ in again {}
        progress(Data(#"{"kind":"words","text":"Fresh."}"#.utf8))
        for await _ in last {}
        return replyText
    }
    let thread = LifeThread(api: life)
    thread.ask("Help", screen: MainSessionScreen())
    let id = try #require(thread.entries.first?.id)
    try await until { thread.live[id]?.words.count == 3 }
    #expect(thread.live[id]?.words.filter { !$0.isEmpty } == ["Here are your choices."])
    // Regression thread-row-redraws-alone (#2354): words, blocks and steps change the ask's own live answer, never
    // `live` itself (one row redraws, not all).
    let answering = try #require(thread.live[id])
    hold.finish()
    try await until { thread.live[id]?.isPastStep == true }
    #expect(thread.live[id] === answering)
    #expect(thread.live[id]?.words.filter { !$0.isEmpty } == ["Here are your choices."])
    #expect(thread.live[id]?.step?.what == "Again")
    holdAgain.finish()
    try await until { thread.live[id]?.words.filter { !$0.isEmpty } == ["Here are your choices.", "Fresh."] }
    #expect(thread.live[id] === answering)
    holdLast.finish()
    try await until { thread.entries.first?.phase == .answered }
    #expect(thread.live[id] == nil)
    #expect(thread.entries.first?.answer == "Done.")
}

@MainActor @Test func delayedReplyFromPriorPairingAppliesZeroActsAndLeavesNewThreadCacheUntouched() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "thread-fence-\(UUID())")
    let cache = ReadCache(directory: dir)
    defer { cache.clear() }
    let generation = PairingGeneration()
    let life = FakeLife()
    let started = Mutex(false)
    let (stream, release) = AsyncStream<Void>.makeStream()
    defer { release.finish() }
    life.asked = { progress in
        started.withLock { $0 = true }
        for await _ in stream {}
        progress(Data(#"{"kind":"words","text":"Stale words from Mac A"}"#.utf8))
        return """
            {"kind":"reply","entry":99,"text":"From Mac A","refs":[],\
            "acts":[{"kind":"setting","setting":"voice","on":false}]}
            """
    }
    var completed = 0
    let thread = LifeThread(api: life, cache: cache, generation: generation)
    thread.completedReply = { completed += 1 }

    thread.ask("Question for Mac A", screen: MainSessionScreen())
    try await until { started.withLock { $0 } }

    // Re-pair to Mac B while Mac A's reply is still in flight.
    thread.startOver()
    generation.next()
    life.asked = { _ in #"{"kind":"reply","entry":1,"text":"From Mac B","refs":[],"acts":[]}"# }
    thread.ask("Question for Mac B", screen: MainSessionScreen())
    try await until { thread.entries.first?.answer == "From Mac B" }
    let landedB = thread.latestLandedAnswer

    // Now Mac A's delayed reply (carrying a setting act and streamed words) arrives.
    release.finish()
    try await Task.sleep(for: .milliseconds(30))

    #expect(completed == 1, "only the current pairing reply completes")
    #expect(thread.live.isEmpty)
    #expect(thread.latestLandedAnswer == landedB)
    #expect(thread.entries.map(\.words) == ["Question for Mac B"])
    #expect(thread.entries.map(\.answer) == ["From Mac B"])
    // Reload from disk cache to verify Mac A's reply did not overwrite Mac B's cache.
    await thread.savesWritten()
    let reloaded = LifeThread(api: life, cache: cache, generation: generation)
    #expect(reloaded.entries.map(\.words) == ["Question for Mac B"])
    #expect(reloaded.entries.map(\.answer) == ["From Mac B"])
}

@MainActor @Test func overlappingSendWaitingFlushesOfflineAsksStrictlyInOrder() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let thread = LifeThread(api: life)
    thread.ask("First offline", screen: MainSessionScreen())
    thread.ask("Second offline", screen: MainSessionScreen())
    try await until { thread.entries.count == 2 && thread.entries.allSatisfy { $0.phase == .waiting } }

    let (firstStarted, firstStartedCont) = AsyncStream<Void>.makeStream()
    let (releaseFirst, releaseFirstCont) = AsyncStream<Void>.makeStream()
    defer { releaseFirstCont.finish() }
    let inFlightCount = Mutex(0)
    let maxInFlight = Mutex(0)
    let order = Mutex<[String]>([])
    life.askedRequests.withLock { $0 = [] }
    life.asked = { _ in
        let active = inFlightCount.withLock {
            $0 += 1
            return $0
        }
        maxInFlight.withLock { $0 = max($0, active) }
        defer { inFlightCount.withLock { $0 -= 1 } }
        let n = order.withLock {
            $0.append("ask-\($0.count + 1)")
            return $0.count
        }
        if n == 1 {
            firstStartedCont.yield()
            firstStartedCont.finish()
            for await _ in releaseFirst {}
        }
        return #"{"kind":"reply","entry":\#(n),"text":"Reply \#(n)","refs":[],"acts":[]}"#
    }

    let flushA = Task { await thread.sendWaiting(screen: MainSessionScreen()) }
    for await _ in firstStarted { break }
    // A second overlapping reconnect flush must not send the second waiting ask in parallel with the first.
    let flushB = Task { await thread.sendWaiting(screen: MainSessionScreen()) }
    await flushB.value
    #expect(order.withLock { $0 } == ["ask-1"])

    releaseFirstCont.finish()
    await flushA.value
    #expect(maxInFlight.withLock { $0 } == 1)
    #expect(order.withLock { $0 } == ["ask-1", "ask-2"])
    #expect(thread.entries.map(\.answer) == ["Reply 1", "Reply 2"])
}

@Test func aPlaceOpensInEachMapsAppOnThePhoneElseInAppleMaps() throws {
    #expect(MapsApp.offered { _ in true } == [.apple, .google])
    #expect(MapsApp.offered { $0 == .google } == [.google])
    #expect(MapsApp.offered { _ in false } == [.apple], "Apple Maps' web page, in the browser")
    let place = LifeBlock.Place(address: "12 Rue Neuve, Lille", name: "Café Lune")
    #expect(
        MapsApp.google.url(for: place)?.absoluteString
            == "comgooglemaps://?q=Caf%C3%A9%20Lune,%2012%20Rue%20Neuve,%20Lille")
    #expect(MapsApp.apple.url(for: place)?.host() == "maps.apple.com")
}

@Test func contactBlockParsesOneOrSeveralAndBuildsSafeDialURLs() throws {
    #expect(LifeBlock.catalog == 8)

    // Single organization contact
    let singleText = """
        Here is the restaurant number.

        ```life:contact
        {"name":"Harbor Grill","number":"+33 1 42 68 50 00","kind":"organization","ref":"life:organization:harbor_grill"}
        ```
        """
    let singleParts = AnswerPart.parts(of: singleText)
    #expect(singleParts.count == 2)
    guard case .block(.contact(let single)) = singleParts[1] else {
        Issue.record("expected contact block")
        return
    }
    #expect(single.count == 1)
    #expect(single[0].name == "Harbor Grill")
    #expect(single[0].kind == .organization)
    #expect(single[0].ref == "organization:harbor_grill")
    #expect(single[0].profileURL?.absoluteString == "life:organization:harbor_grill")
    #expect(single[0].dialURL?.absoluteString == "tel:+33142685000")

    // Two contacts (organization + person) in one block
    let pairText = """
        Both options are below.

        ```life:contact
        {"contacts":[{"name":"Harbor Grill","number":"+33 1 42 68 50 01","kind":"organization"},{"name":"Claire Moreau","number":"06 12 34 56 78","ref":"person:claire_moreau"}]}
        ```
        """
    let pairParts = AnswerPart.parts(of: pairText)
    #expect(pairParts.count == 2)
    guard case .block(.contact(let pair)) = pairParts[1] else {
        Issue.record("expected two contacts")
        return
    }
    #expect(pair.count == 2)
    #expect(pair[0].kind == .organization)
    #expect(pair[0].dialURL?.absoluteString == "tel:+33142685001")
    #expect(pair[1].kind == .person)
    #expect(pair[1].ref == "person:claire_moreau")
    #expect(pair[1].dialURL?.absoluteString == "tel:0612345678")

    // Rejects non-dialable numbers, missing numbers, empty lists, and URL-injection characters
    for bad in [
        #"{"name":"No Number"}"#,
        #"{"name":"Bad","number":"unavailable"}"#,
        #"{"name":"Short","number":"12345"}"#,
        #"{"name":"Injected","number":"+33142685000;postd=99"}"#,
        #"{"contacts":[]}"#,
    ] {
        #expect(LifeBlock(kind: "contact", json: Data(bad.utf8)) == nil)
    }
    #expect(LifeBlock.Contact.dialURL(for: "") == nil)
    #expect(LifeBlock.Contact.dialURL(for: "123٤5678") == nil)
    #expect(LifeBlock.Contact.dialURL(for: "tel:+33142685000") == nil)
}

/// Regression case `settings-replayed-answer-applies`: replay receipts have no acts, but still reread settings.
@MainActor @Test func settingsReplayedAnswerApplies() async throws {
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"reply","entry":4,"text":"Switched to dark.","refs":[],"acts":[]}"#
    }
    let thread = LifeThread(api: life)
    var settingsReads = 0
    thread.completedReply = { settingsReads += 1 }
    thread.ask("Switch to dark appearance", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .answered }
    #expect(settingsReads == 1)
    life.asked = { _ in #"{"kind":"error","what":"Life gave no answer.","entry":5}"# }
    thread.ask("Try again", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .failed }
    #expect(settingsReads == 1)
}

/// Regression: a kept thread no build can decode (a changed shape, a cut-off write) counts as none, so an offline ask
/// is still saved and survives a relaunch.
@MainActor @Test func anUndecodableKeptThreadStillSavesTheNextAsk() async throws {
    let life = FakeLife()
    life.asked = { _ in throw MCPError.offline }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    cache.store(#"{"pending":"not a list"#, key: "thread")
    let first = LifeThread(api: life, cache: cache)
    #expect(first.entries.isEmpty)
    first.ask("Hello", screen: MainSessionScreen())
    try await until { first.entries.last?.phase == .waiting }
    await first.savesWritten()
    #expect(LifeThread(api: life, cache: cache).entries.map(\.words) == ["Hello"])
}

/// Regression: a save that trims nothing keeps the parsed timeline and answers.
@MainActor @Test func aSaveThatTrimsNothingKeepsTheParsedTimeline() async throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "thread-\(UUID())"))
    let thread = LifeThread(api: FakeLife(), cache: cache)
    thread.adopt([try wireEntry(4, words: "Hello", answer: "Done.")])
    let revision = thread.threadRevision
    thread.note(.opened, .settings)
    thread.keep(read: "{}", at: Date())
    #expect(thread.threadRevision == revision)
    await thread.savesWritten()
    #expect(LifeThread(api: FakeLife(), cache: cache).entries.count == 1)
}

/// Regression: historical failed local asks stay in `pending` and must not suppress a prompt suggestion for a newer
/// answered reply, while active/waiting asks or a latest failed ask still suppress it.
@MainActor @Test func promptSuggestionSurvivesOlderFailedPendingAsk() async throws {
    let life = FakeLife()
    let now = Mutex(Date(timeIntervalSince1970: 1_700_000_000))
    let thread = LifeThread(api: life, now: { now.withLock { $0 } })

    // 1. An older ask fails and stays in `pending`.
    life.asked = { _ in #"{"kind":"error","what":"Life gave no answer.","entry":1}"# }
    thread.ask("First try", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .failed }
    thread.setPromptSuggestion(.init(entry: 2, text: "Send the draft"))
    #expect(thread.offeredPromptSuggestion == nil)

    // 2. A newer answered entry arrives from Life and matches the suggestion.
    let answeredAt = Date(timeIntervalSince1970: 1_700_000_060)
    thread.adopt([try wireEntry(2, words: "Second try", answer: "Ready.", at: answeredAt)])
    #expect(thread.offeredPromptSuggestion == "Send the draft")

    // 3. A queued offline ask suppresses the suggestion even if an answered entry exists.
    now.withLock { $0 = Date(timeIntervalSince1970: 1_700_000_120) }
    life.asked = { _ in throw MCPError.offline }
    thread.ask("Offline follow-up", screen: MainSessionScreen())
    try await until { thread.entries.last?.phase == .waiting }
    #expect(thread.offeredPromptSuggestion == nil)
}

/// Regression: `LifeThread.timeline(calendar:hiding:)` hides the requested entries, reuses the cached timeline for
/// repeated calls with identical `hiddenIDs`, and recomputes when `hiddenIDs` or the thread entries change.
@MainActor @Test func timelineHidingCachesMatchingSetsAndRecomputesOnChange() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(secondsFromGMT: 0))
    let firstAt = Date(timeIntervalSince1970: 1_700_000_000)
    let secondAt = Date(timeIntervalSince1970: 1_700_000_060)
    let thread = LifeThread(api: FakeLife())
    thread.adopt([
        try wireEntry(1, words: "First", answer: "One.", at: firstAt),
        try wireEntry(2, words: "", error: "Unverified", at: secondAt),
    ])
    let firstID = try #require(thread.entries.first { $0.entry == 1 }?.id)
    let secondID = try #require(thread.entries.first { $0.entry == 2 }?.id)

    let unfiltered = thread.timeline(calendar: calendar)
    #expect(unfiltered.lines.map(\.turnID) == [firstID, secondID])
    #expect(unfiltered.latest == secondID)

    let hidden: Set<UUID> = [secondID]
    let filtered = thread.timeline(calendar: calendar, hiding: hidden)
    #expect(filtered.lines.map(\.turnID) == [firstID])
    #expect(filtered.latest == firstID)

    // Replace the cached value with an empty sentinel for the same key to prove an identical call hits the cache.
    let sentinel = ThreadTimeline(entries: [], lateReplies: { _ in [] }, calendar: calendar)
    thread.timelineCache = (calendar, hidden, [], sentinel)
    let cached = thread.timeline(calendar: calendar, hiding: hidden)
    #expect(cached.lines.isEmpty && cached.latest == nil)

    // Changing `hiddenIDs` misses the cache and rebuilds the filtered timeline.
    let swapped = thread.timeline(calendar: calendar, hiding: [firstID])
    #expect(swapped.lines.map(\.turnID) == [secondID])
    #expect(swapped.latest == secondID)

    // Default empty `hiddenIDs` rebuilds and restores every entry.
    let restored = thread.timeline(calendar: calendar)
    #expect(restored.lines.map(\.turnID) == [firstID, secondID])
    #expect(restored.latest == secondID)

    // Adopting a new entry invalidates the cache even for the same `hiddenIDs`.
    thread.timelineCache = (calendar, hidden, [], sentinel)
    let thirdAt = Date(timeIntervalSince1970: 1_700_000_120)
    thread.adopt([try wireEntry(3, words: "Third", answer: "Three.", at: thirdAt)])
    let thirdID = try #require(thread.entries.first { $0.entry == 3 }?.id)
    let afterAdopt = thread.timeline(calendar: calendar, hiding: hidden)
    #expect(afterAdopt.lines.map(\.turnID) == [firstID, thirdID])
    #expect(afterAdopt.latest == thirdID)
}

@MainActor @Test func progressiveVisualStreamPreservesOrderAndReplacesSlotInPlace() async throws {
    let life = FakeLife()
    let (stream1, hold1) = AsyncStream<Void>.makeStream()
    let (stream2, hold2) = AsyncStream<Void>.makeStream()
    let (stream3, hold3) = AsyncStream<Void>.makeStream()
    let (stream4, hold4) = AsyncStream<Void>.makeStream()
    let visualJSON = #"{"html":"<div class=\"card\">Chart</div>","fallback":"Chart"}"#
    let visualBJSON = #"{"html":"<div class=\"card\">Chart B</div>","fallback":"Chart B"}"#
    let (stream5, hold5) = AsyncStream<Void>.makeStream()
    defer {
        hold1.finish()
        hold2.finish()
        hold3.finish()
        hold4.finish()
        hold5.finish()
    }
    life.asked = { progress in
        progress(Data(#"{"kind":"words","text":"Intro."}"#.utf8))
        progress(Data(#"{"kind":"block_loading","type":"visual"}"#.utf8))
        // Blank line between `life:visual:loading` marker and opening fence must NOT clear `.visualLoading`.
        progress(Data(#"{"kind":"words","text":"\n"}"#.utf8))
        for await _ in stream1 {}
        progress(Data(#"{"kind":"block","type":"visual","block":\#(visualJSON)}"#.utf8))
        for await _ in stream2 {}
        progress(Data(#"{"kind":"words","text":"Outro."}"#.utf8))
        for await _ in stream3 {}
        // A second visual that fails validation (emits fallback words without a block) clears its loading slot.
        progress(Data(#"{"kind":"block_loading","type":"visual"}"#.utf8))
        progress(Data(#"{"kind":"words","text":"Fallback text."}"#.utf8))
        for await _ in stream4 {}
        // A new tool step starts a new answer generation: Visual B gets `"visual-0"`, matching settled identity.
        progress(Data(#"{"kind":"step","verb":"Reading","what":"Metrics"}"#.utf8))
        progress(Data(#"{"kind":"block_loading","type":"visual"}"#.utf8))
        progress(Data(#"{"kind":"block","type":"visual","block":\#(visualBJSON)}"#.utf8))
        for await _ in stream5 {}
        return replyText
    }
    let thread = LifeThread(api: life)
    thread.ask("Show chart", screen: MainSessionScreen())
    let id = try #require(thread.entries.first?.id)

    try await until { thread.live[id]?.parts == [.words("Intro."), .visualLoading("")] }
    #expect(thread.live[id]?.isVisualLoading == true)
    #expect(thread.live[id]?.hasStreamedContent == true)

    // When the visual block closes, it replaces `.visualLoading` in-place at index 1 while streaming continues.
    hold1.finish()
    try await until {
        if let parts = thread.live[id]?.parts, parts.count == 2, case .block(.visual(let v)) = parts[1] {
            return v.html == #"<div class="card">Chart</div>"#
        }
        return false
    }
    #expect(thread.live[id]?.isVisualLoading == false)

    // Trailing words append at index 2 (below the visual, never above it).
    hold2.finish()
    try await until { thread.live[id]?.parts.count == 3 }
    #expect(thread.live[id]?.parts[2] == .words("Outro."))

    // Fallback words arriving after a pending `.visualLoading` remove the loading slot and start a fresh `.words`
    // part instead of splicing into the prior `.words` part.
    hold3.finish()
    try await until {
        thread.live[id]?.isVisualLoading == false
            && thread.live[id]?.parts.count == 4
            && thread.live[id]?.parts[2] == .words("Outro.")
            && thread.live[id]?.parts[3] == .words("Fallback text.")
    }

    // Visual A → tool step → Visual B: current-generation scoping keeps Visual B at `"visual-0"` across settlement.
    hold4.finish()
    try await until { thread.live[id]?.parts.count == 5 }
    let liveAfterStep = try #require(thread.live[id])
    #expect(liveAfterStep.currentGenerationStart == 4)
    var ordinal = 0
    let ids = liveAfterStep.parts.enumerated().map { offset, part in
        let isVisual: Bool
        switch part {
        case .visualLoading, .block(.visual): isVisual = true
        case .words, .block: isVisual = false
        }
        return LiveAnswer.slotID(
            offset: offset,
            isVisual: isVisual,
            isCurrentGeneration: offset >= liveAfterStep.currentGenerationStart,
            currentVisualOrdinal: &ordinal
        )
    }
    #expect(ids == ["part-0", "prior-visual-1", "part-2", "part-3", "visual-0"])

    hold5.finish()
    try await until { thread.entries.first?.phase == .answered }
    #expect(thread.live[id] == nil)
}

/// Regression cases (#4922): an ask that may have left keeps its key across cut -> refused retries, cannot be withdrawn
/// as waiting after a cut -> offline, adopts Life's settled answer if a Stop was lost, and survives an app kill mid-try.
@MainActor @Test func cutOffAskTracksMayHaveGoneAcrossRetriesStopAndRelaunch() async throws {
    // 1. Cut then refused: manual `askAgain` reuses the original key instead of minting a new UUID.
    let life1 = FakeLife()
    let calls1 = Mutex(0)
    life1.asked = { _ in
        let n = calls1.withLock {
            $0 += 1
            return $0
        }
        switch n {
        case 1: throw MCPError.streamDropped
        case 2: throw MCPError.refused("Temporarily busy")
        default: return #"{"kind":"reply","entry":10,"text":"Sent once.","refs":[],"acts":[]}"#
        }
    }
    let thread1 = LifeThread(api: life1)
    let id1 = try #require(thread1.ask("Send person one hello", screen: MainSessionScreen()))
    try await until { thread1.entries.first(where: { $0.id == id1 })?.phase == .failed }
    let firstKey = try #require(life1.askedKeys.withLock { $0.first })
    #expect(thread1.entries.first(where: { $0.id == id1 })?.mayHaveGone == true)
    thread1.askAgain(id1, screen: MainSessionScreen())
    try await until { thread1.entries.first(where: { $0.id == id1 })?.phase == .answered }
    let keys1 = life1.askedKeys.withLock { $0 }
    #expect(keys1.count == 3 && Set(keys1) == [firstKey])

    // 2. Cut then offline: row stays `.sending` (never `.waiting`) and `drop(waiting:)` cannot withdraw it.
    let life2 = FakeLife()
    let calls2 = Mutex(0)
    life2.asked = { _ in
        let n = calls2.withLock {
            $0 += 1
            return $0
        }
        if n == 1 { throw MCPError.streamDropped }
        throw MCPError.offline
    }
    let thread2 = LifeThread(api: life2)
    let id2 = try #require(thread2.ask("Send person two hi", screen: MainSessionScreen()))
    try await until { calls2.withLock { $0 } >= 2 && thread2.live[id2]?.connection == .offline }
    #expect(thread2.entries.first(where: { $0.id == id2 })?.phase == .sending)
    thread2.drop(waiting: id2)
    #expect(thread2.entries.first(where: { $0.id == id2 })?.phase == .sending)

    // 3. An authoritative answer still appears if Life returns it after a local withdrawal.
    let life3 = FakeLife()
    life3.asked = { _ in throw MCPError.offline }
    let thread3 = LifeThread(api: life3)
    let id3 = try #require(thread3.ask("Check calendar", screen: MainSessionScreen()))
    try await until { thread3.entries.first(where: { $0.id == id3 })?.phase == .waiting }
    let key3 = try #require(thread3.entries.first(where: { $0.id == id3 })?.key)
    thread3.drop(waiting: id3)
    #expect(thread3.entries.isEmpty)
    let settled = try wireEntry(42, words: "Check calendar", answer: "Free at 3.", askKey: key3)
    thread3.adopt([settled])
    #expect(thread3.entries.first(where: { $0.entry == 42 })?.phase == .answered)
    #expect(thread3.entries.first(where: { $0.entry == 42 })?.answer == "Free at 3.")

    // 4. App killed mid-try: restored thread keeps `.sending` + `mayHaveGone == true` and reuses the same key.
    let dir = FileManager.default.temporaryDirectory.appending(path: "life-thread-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? FileManager.default.removeItem(at: dir) }
    let cache = ReadCache(directory: dir)
    let (holdStream, holdCont) = AsyncStream.makeStream(of: Void.self)
    let life4 = FakeLife()
    life4.asked = { _ in
        for await _ in holdStream {}
        throw MCPError.cancelled
    }
    let thread4 = LifeThread(api: life4, cache: cache)
    let id4 = try #require(thread4.ask("Book flight", screen: MainSessionScreen()))
    try await until { life4.askedKeys.withLock { $0.count } == 1 }
    let key4 = try #require(life4.askedKeys.withLock { $0.first })
    await thread4.savesWritten()

    // Relaunch against the same cache before the old call settled.
    let life4b = FakeLife()
    life4b.asked = { _ in #"{"kind":"reply","entry":55,"text":"Booked.","refs":[],"acts":[]}"# }
    let restored = LifeThread(api: life4b, cache: cache)
    holdCont.finish()
    let restoredRow = try #require(restored.entries.first(where: { $0.id == id4 }))
    #expect(restoredRow.phase == .sending && restoredRow.mayHaveGone == true)
    restored.drop(waiting: id4)
    #expect(restored.entries.first(where: { $0.id == id4 })?.phase == .sending)
    await restored.sendWaiting(screen: MainSessionScreen())
    #expect(restored.entries.first(where: { $0.id == id4 })?.phase == .answered)
    #expect(life4b.askedKeys.withLock { $0 } == [key4])
}

@MainActor @Test func stopHandedUpdatesSyncedWireEntryWithoutTouchingSiblingWork() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"done":true,"outcome":"Stopped"}"# }
    let thread = LifeThread(api: life)
    let synced = try wireEntry(
        103, words: "When is the dentist?", answer: "Thursday at 10:30.",
        handed: [
            ["kind": "other", "running": true, "doing": "Calling the repair shop"],
            ["kind": "lookup", "running": true],
        ]
    )
    thread.adopt([synced])
    let row = try #require(thread.entries.first(where: { $0.entry == 103 }))

    let error = await thread.stopHanded(row.id, kind: .other)
    #expect(error == nil)
    #expect(life.askedRequests.withLock { $0 } == [.stopHanded(entry: 103, kind: .other)])

    let updated = try #require(thread.entries.first(where: { $0.id == row.id })?.handed)
    let stopped = try #require(updated.first(where: { $0.kind == .other }))
    #expect(stopped.running == false && stopped.activity == "stopped" && stopped.outcome == "Stopped")
    #expect(stopped.presentation == .stopped("Stopped"))
    let sibling = try #require(updated.first(where: { $0.kind == .lookup }))
    #expect(sibling.running == true && sibling.presentation == .underWay)

    life.asked = { _ in #"{"done":false,"why":"Already finished."}"# }
    let refused = await thread.stopHanded(row.id, kind: .lookup)
    #expect(refused == "Already finished.")
    let stillRunning = try #require(
        thread.entries.first(where: { $0.id == row.id })?.handed?.first(where: { $0.kind == .lookup })
    )
    #expect(stillRunning.running == true)
}

@MainActor @Test func aConfirmedWakeIsSentWithItsEntryAndItsRequestIsAwaited() async throws {
    let life = FakeLife()
    life.asked = { _ in #"{"state":"added","reason":null}"# }
    let thread = LifeThread(api: life)
    let refused = try wireEntry(103, words: "", answer: "Not recognized.")
    thread.adopt([refused])
    let row = try #require(thread.entries.first(where: { $0.entry == 103 }))
    #expect(thread.rereadsEvery == nil)

    let reply = try await thread.confirmVoice(row.id, start: 1.5, end: 4)
    #expect(reply.state == .added)
    #expect(life.askedRequests.withLock { $0 } == [.confirmVoice(entry: 103, start: 1.5, end: 4)])
    #expect(thread.rereadsEvery == 2)

    let asked = try wireEntry(104, words: "Book the dentist", answer: "Booked.")
    thread.adopt([refused, asked])
    #expect(thread.rereadsEvery == nil)
}

@MainActor @Test func aRefusedAskNeverGoesByItselfTypedOrHeyLife() async throws {
    let dir = FileManager.default.temporaryDirectory.appending(path: "refused-ask-\(UUID())")
    let cache = ReadCache(directory: dir)
    let life = FakeLife()
    life.asked = { _ in throw MCPError.unknownPhone }
    let thread = LifeThread(api: life, cache: cache)

    let typedID = try #require(thread.ask("Send the invoice", screen: MainSessionScreen()))
    let spokenID = try #require(
        thread.ask(
            "Call the dentist", screen: MainSessionScreen(),
            wakeStart: Date(timeIntervalSince1970: 1_766_900_000)))
    try await until {
        thread.entries.first(where: { $0.id == typedID })?.phase == .failed
            && thread.entries.first(where: { $0.id == spokenID })?.phase == .failed
    }
    let typedRow = try #require(thread.entries.first(where: { $0.id == typedID }))
    let spokenRow = try #require(thread.entries.first(where: { $0.id == spokenID }))
    #expect(typedRow.words == "Send the invoice" && typedRow.why == MCPError.unknownPhone.reason)
    #expect(spokenRow.words == "Call the dentist" && spokenRow.why == MCPError.unknownPhone.reason)
    await thread.savesWritten()
    let callsBefore = life.askedKeys.withLock { $0.count }

    // Computer answers again: sendWaiting and a fresh model rebuilt from disk must make zero calls.
    life.asked = { _ in #"{"kind":"reply","entry":91,"text":"Done.","refs":[],"acts":[]}"# }
    await thread.sendWaiting(screen: MainSessionScreen())
    #expect(life.askedKeys.withLock { $0.count } == callsBefore)

    let life2 = FakeLife()
    life2.asked = { _ in #"{"kind":"reply","entry":92,"text":"Done.","refs":[],"acts":[]}"# }
    let restored = LifeThread(api: life2, cache: cache)
    await restored.sendWaiting(screen: MainSessionScreen())
    #expect(life2.askedKeys.withLock { $0 }.isEmpty)
    #expect(restored.entries.first(where: { $0.id == typedID })?.phase == .failed)
    #expect(restored.entries.first(where: { $0.id == spokenID })?.phase == .failed)

    // Only explicit "ask again" sends them.
    restored.askAgain(typedID, screen: MainSessionScreen())
    restored.askAgain(spokenID, screen: MainSessionScreen())
    try await until {
        restored.entries.first(where: { $0.id == typedID })?.phase == .answered
            && restored.entries.first(where: { $0.id == spokenID })?.phase == .answered
    }
    #expect(life2.askedKeys.withLock { $0.count } == 2)
}

/// Regression case `reply-header`: his bubble names what he replied to from his tap on, and still does once Life's record
/// takes it over and on a retry; Life hears the title before his words, the bubble never says it twice.
@MainActor @Test func aReplyShowsWhatItIsAboutBeforeAndAfterLifeRecordsIt() async throws {
    let abouts = try JSONDecoder().decode(
        [ThreadWireEntry.About].self, from: Data(wireText("life/reply_about.json").utf8))
    #expect(abouts.map(\.kind) == [.mail, .message, .request, .matter, .person])
    // The phone's own header, drawn at the tap, is the one Life's record brings.
    #expect(abouts.allSatisfy { $0 == .init($0.kind, ref: $0.ref, title: $0.title) })

    let life = FakeLife()
    life.asked = { _ in #"{"kind":"error","what":"Try again."}"# }
    let thread = LifeThread(api: life)
    let about = abouts[0]
    let id = try #require(thread.tell(about: about, "Send it to Sam"))
    try await until { thread.entries.first?.phase == .failed }
    #expect(thread.entries.first?.about == about)
    thread.askAgain(id, screen: MainSessionScreen())
    try await until { life.askedRequests.withLock { $0.count } == 2 }
    #expect(thread.entries.first?.about == about)
    #expect(life.askedRequests.withLock { $0.map(\.words) } == Array(repeating: about.told("Send it to Sam"), count: 2))
    #expect(about.own(about.told("Send it to Sam")) == "Send it to Sam")
    #expect(about.own(about.told("")).isEmpty && about.own("Send it") == "Send it")
}
