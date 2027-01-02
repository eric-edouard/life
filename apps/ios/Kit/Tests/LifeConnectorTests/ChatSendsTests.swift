@testable import LifeActions
@testable import LifeMessaging
@testable import LifeReadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

// A chat page's Sends (§5.1 "Several in a row", §10.5) and the one Messaging answer entry (`MessagingStore.answerSend`,
// §10.3), with a fake Life and a fake clock.

private let ben = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")
private let page = ChatPageTarget.chat(ben)

private func msg(_ n: Int) -> MessageRef { MessageRef("msg:whatsapp|whatsapp:\(ben.key)/\(n)")! }

private let photo = ThreadFile(id: "up_1", name: "Photo.jpg", type: "image/jpeg")

private func card(_ words: String..., files: [ThreadFile] = [], seenUpTo: MessageRef? = msg(3)) -> OwnerComposedMessage
{
    OwnerComposedMessage(
        chat: ben, bubbles: words.map { .init(text: $0, translation: nil) }, composed: words.map { .init(words: $0) },
        files: files, seenUpTo: seenUpTo)
}

private func result(_ fixture: String) throws -> AnswerResult {
    try JSONDecoder.wire.decode(AnswerResult.self, from: Data(wireText("life/\(fixture).json").utf8))
}

private func sent() throws -> ActionState<ActionProof> {
    .succeeded(.answered(try result("answer_request_for_owner_sent")), steps: [])
}

private func notSent(_ why: String = "Not sent: WhatsApp is down", wrote: String? = nil, steps: [ActionStep] = [])
    -> ActionState<ActionProof>
{
    var failure = ActionFailure(reason: why, retry: .allowed)
    failure.wrote = wrote.map { ActionFailure.Wrote(at: nil, by: $0, text: nil) }
    return .failed(failure, steps: steps)
}

/// What each answer through the fake entry asked, and the ends a test hands back one by one.
@MainActor private final class Entry {
    var asked: [ChatAnswer] = []
    /// Each give-back, in order.
    var returned: [[ReturnedSend]] = []
    /// Each give-back's words, in order.
    var back: [[String]] { returned.map { $0.flatMap(\.bubbles).map(\.words) } }
    private var waiting: [CheckedContinuation<ChatAnswerEnd, Never>] = []
    private var refs = 0

    func answer(_ answer: ChatAnswer, _ told: @MainActor (String, String) -> Void) async -> ChatAnswerEnd {
        asked.append(answer)
        if case .typed = answer {
            refs += 1
            told("dec_\(refs)", "0000000000000000")
        }
        return await withCheckedContinuation { waiting.append($0) }
    }

    /// Ends the oldest answer waiting, once one is.
    func end(_ end: ChatAnswerEnd) async {
        while waiting.isEmpty { await Task.yield() }
        waiting.removeFirst().resume(returning: end)
        for _ in 0..<20 { await Task.yield() }
    }

    var typed: [OwnerComposedMessage] { asked.compactMap { if case .typed(let card) = $0 { card } else { nil } } }
    var cards: [AnswerRequest] { asked.compactMap { if case .card(let request) = $0 { request } else { nil } } }
}

/// A value a test changes, read from any closure.
private final class Box<T>: @unchecked Sendable {
    var value: T
    init(_ value: T) { self.value = value }
}

private typealias Flag = Box<Bool>

@MainActor private func sends(
    _ entry: Entry, now: @escaping @Sendable () -> Date = { Date(timeIntervalSince1970: 0) },
    rise: @escaping @Sendable () async -> Void = {}, rest: @escaping @Sendable () async -> Void = {}
) -> ChatSends {
    let answer: ChatSends.AnswerSend = { answer, _, asked in await entry.answer(answer, asked) }
    let sends = ChatSends(now: now, newest: { _ in msg(9) }, rise: rise, rest: rest, answerSend: answer)
    sends.giveBack = { entry.returned.append($0) }
    return sends
}

/// Regression case `composer-queue-holds-to-final-outcome`: a Send made while one goes is held, never asked, until the
/// one going is sent whole (its last bubble confirmed, not its `handed` nor its first of three); any other end gives
/// every held Send back to the composer in order, and nothing is asked when reach returns.
@Test @MainActor func aHeldSendGoesOnlyOnceTheOneGoingIsSentWhole() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One", "Two", "Three")) }
    while entry.asked.isEmpty { await Task.yield() }
    await sends.send(card("Four"))
    #expect(entry.asked.count == 1)
    #expect(sends.outgoing.map(\.phase) == [.going, .held])
    await entry.end(.answered(ref: "dec_1", try sent()))
    #expect(entry.typed.map(\.words) == [["One", "Two", "Three"], ["Four"]])
    #expect(sends.outgoing.first?.phase == .sent)
    await entry.end(.answered(ref: "dec_2", try sent()))
    await first.value
    #expect(entry.back.isEmpty)
    // Its messages on the page stand in for it, each as it lands: a Send leaves once all of them show.
    sends.shown(byCards: ["dec_1": 2, "dec_2": 1])
    #expect(sends.outgoing.map(\.ref) == ["dec_1"])
    #expect(sends.landed("dec_1") == 2)
    sends.shown(byCards: ["dec_1": 3, "dec_2": 1])
    #expect(sends.outgoing.isEmpty)
}

/// Regression case `own-message-over-draft`: a draft his own message takes the place of is out from his tap, held or
/// going, and after it went until a page read begun since; one that came after his tap never was.
@Test @MainActor func aDraftIsOutFromTheTapOnHisOwnMessage() async throws {
    let entry = Entry()
    let clock = Box(Date(timeIntervalSince1970: 100))
    let sends = sends(entry, now: { clock.value })
    let first = Task { await sends.send(card("On my way"), over: ["dec_draft"]) }
    while entry.asked.isEmpty { await Task.yield() }
    #expect(sends.takesPlace(of: "dec_draft"))
    #expect(!sends.takesPlace(of: "dec_later"))
    await sends.send(card("Five minutes"), over: ["dec_later"])
    #expect(sends.takesPlace(of: "dec_later"), "held behind the one going")
    // A read that lands while it goes still lists the draft: it changes nothing.
    sends.readPage(asked: Date(timeIntervalSince1970: 101))
    #expect(sends.takesPlace(of: "dec_draft"))
    clock.value = Date(timeIntervalSince1970: 110)
    await entry.end(.answered(ref: "dec_1", try sent()))
    sends.shown(byCards: ["dec_1": 1])
    sends.readPage(asked: Date(timeIntervalSince1970: 109))
    #expect(sends.takesPlace(of: "dec_draft"), "asked before Life answered")
    sends.readPage(asked: Date(timeIntervalSince1970: 111))
    #expect(!sends.takesPlace(of: "dec_draft"), "Life's own list is the truth from here")
    // Life's thread and the draft's card have not heard yet: between the two reads the draft never comes back there.
    sends.readThread(asked: Date(timeIntervalSince1970: 109))
    #expect(sends.replaced["dec_draft"] == ["On my way"])
    sends.readThread(asked: Date(timeIntervalSince1970: 112))
    #expect(sends.replaced["dec_draft"] == nil)
    #expect(sends.takesPlace(of: "dec_later"))
    await entry.end(.outOfReach)
    await first.value
    #expect(!sends.takesPlace(of: "dec_later"), "its words are back in the field")
}

/// Regression case `own-message-moves-nothing`: the foot keeps the room of the draft he sent his own over, and the line
/// under his last message its own, until someone else writes or he leaves; another send over a draft takes its room.
@Test @MainActor func aDraftHeSendsOverLeavesItsRoom() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let page = try JSONDecoder.wire.decode(
        ChatPage.self, from: Data(wireText("life/read_messaging_chat_page_draft_full_own_message.json").utf8))
    let others = page.messages.filter { !$0.fromMe }
    let (theirs, later) = (try #require(others.first), try #require(others.last))
    let mine = try landed(by: nil)
    sends.shown(messages: [theirs, mine])
    #expect(sends.captioned(in: [theirs, mine]) == mine.id)
    let plain = Task { await sends.send(card("Hi")) }
    #expect(!sends.keepsDraftRoom && !sends.keepsCaption(of: mine.id))
    await entry.end(.answered(ref: "dec_0", try sent()))
    await plain.value
    let over = Task { await sends.send(card("On my way"), over: ["dec_draft"]) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(sends.keepsDraftRoom && sends.draftRoom == 1 && sends.keepsCaption(of: mine.id))
    sends.shown(messages: [theirs, mine])
    #expect(sends.keepsDraftRoom, "nothing new")
    await entry.end(.answered(ref: "dec_1", try sent()))
    await over.value
    sends.shown(messages: [theirs, mine, later])
    #expect(!sends.keepsDraftRoom && sends.draftRoomsEnded == 1 && !sends.keepsCaption(of: mine.id))
    sends.endDraftRoom()
    #expect(sends.draftRoomsEnded == 1)
}

/// The same: nothing went, so the draft is back at once, and out again on Try again.
@Test @MainActor func aDraftIsBackWhenHisOwnMessageDidNotGo() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let going = Task { await sends.send(card("On my way"), over: ["dec_draft"]) }
    await entry.end(.answered(ref: "dec_1", notSent()))
    await going.value
    #expect(!sends.takesPlace(of: "dec_draft"))
    let id = try #require(sends.outgoing.first?.id)
    let again = Task { await sends.tryAgain(id, over: ["dec_draft"]) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(sends.takesPlace(of: "dec_draft"))
    await entry.end(.answered(ref: "dec_1", notSent()))
    await again.value
    #expect(!sends.takesPlace(of: "dec_draft"))
    sends.delete(id)
    #expect(!sends.takesPlace(of: "dec_draft"))
}

/// The same: some of it went, or may have, so Life withdrew the draft and its Send never comes back.
@Test(arguments: [true, false]) @MainActor func aDraftStaysOutWhenHisOwnMessageMayHaveGone(isPartly: Bool) async throws
{
    let entry = Entry()
    let sends = sends(entry)
    let going = Task { await sends.send(card("On my way", "Five minutes"), over: ["dec_draft"]) }
    var failure = ActionFailure(
        reason: "It wasn’t confirmed", retry: isPartly ? .allowed : .no, mayHaveHappened: !isPartly)
    if isPartly { failure.stopped = try result("answer_request_for_owner_stopped").stopped }
    let end: ActionState<ActionProof> = .failed(failure, steps: [])
    await entry.end(.answered(ref: "dec_1", end))
    await going.value
    #expect(sends.takesPlace(of: "dec_draft"))
}

@Test @MainActor func aSendThatDoesNotGoGivesEveryHeldOneBackInOrder() async {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One", "Two", "Three")) }
    while entry.asked.isEmpty { await Task.yield() }
    await sends.send(card("Four"))
    await sends.send(card("Five"))
    // Its first bubble of three confirmed, then it stopped: not sent, so nothing more is asked.
    let partly = ActionStep(id: "confirmed", passedAt: Date(), detail: ["part": "1", "of": "3"])
    await entry.end(.answered(ref: "dec_1", notSent(steps: [partly])))
    await first.value
    #expect(entry.asked.count == 1)
    #expect(entry.back == [["Four", "Five"]])
    guard case .ended(let failure) = sends.outgoing.first?.phase else {
        Issue.record("\(sends.outgoing)")
        return
    }
    #expect(failure.reason == "Not sent: WhatsApp is down")
}

@Test @MainActor func reachLostWhileHeldGivesThemBackAndAsksNothingAfter() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One")) }
    while entry.asked.isEmpty { await Task.yield() }
    await sends.send(card("Two"))
    await sends.send(card("Three"))
    sends.stopHolding()  // the app: Life asleep, the network down, or he left the page
    #expect(entry.back == [["Two", "Three"]])
    await entry.end(.answered(ref: "dec_1", try sent()))
    await first.value
    #expect(entry.asked.count == 1)
}

/// Regression case `offline-send-never-queued` (the Sends' half): out of reach, the Send and every one held behind it
/// are back in the composer, and nothing is kept to go later.
@Test @MainActor func outOfReachGivesTheWordsBack() async {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One")) }
    while entry.asked.isEmpty { await Task.yield() }
    await sends.send(card("Two"))
    await entry.end(.outOfReach)
    await first.value
    #expect(entry.back == [["One", "Two"]])
    #expect(sends.outgoing.isEmpty)
}

/// Regression case `owner-words-never-blocked` (27 Dec 2026): a Send of his that did not go stays in its bubble, never
/// back in the field, even from an older computer that still says someone wrote; Try again answers the same card in the
/// version it was asked with, else Life refuses it (`card_moved`).
@Test @MainActor func aSendThatDidNotGoStaysAndTriesAgainOnItsOwnVersion() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("On my way")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", notSent("Not sent: Mai wrote since", wrote: "Mai")))
    await first.value
    #expect(entry.back.isEmpty && sends.outgoing.count == 1)
    let id = try #require(sends.outgoing.first?.id)
    let again = Task { await sends.tryAgain(id) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(entry.cards == [AnswerRequest(ref: "dec_1", options: ["send"], cardVersion: "0000000000000000")])
    await entry.end(.answered(ref: "dec_1", try sent()))
    await again.value
    #expect(entry.typed.count == 1 && sends.outgoing.first?.phase == .sent)
}

/// Past the card's 1 h lapse the same words are asked anew, seen up to the newest.
@Test @MainActor func pastItsLapseTryAgainAsksTheSameWordsAnew() async throws {
    let entry = Entry()
    let clock = Box(Date(timeIntervalSince1970: 0))
    let sends = sends(entry, now: { clock.value })
    let first = Task { await sends.send(card("On my way")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", notSent()))
    await first.value
    clock.value.addTimeInterval(ChatSendRules.lapse)
    let id = try #require(sends.outgoing.first?.id)
    let again = Task { await sends.tryAgain(id) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(entry.cards.isEmpty && entry.typed.map(\.seenUpTo) == [msg(3), msg(9)])
    await entry.end(.answered(ref: "dec_2", try sent()))
    await again.value
}

/// Delete takes away a Send that did not go, whether or not it could be tried again; one that may have gone stays.
@Test @MainActor func deleteDropsASendThatDidNotGoNeverOneThatMayHave() async throws {
    for (state, isLeft) in [
        (notSent(), false),
        (.failed(ActionFailure(reason: "This draft changed.", retry: .no), steps: []), false),
        (.failed(ActionFailure(reason: "Dropped", retry: .no, mayHaveHappened: true), steps: []), true),
    ] {
        let entry = Entry()
        let sends = sends(entry)
        let first = Task { await sends.send(card("One")) }
        while entry.asked.isEmpty { await Task.yield() }
        let id = try #require(sends.outgoing.first?.id)
        sends.delete(id)
        #expect(sends.outgoing.count == 1)  // still going
        await entry.end(.answered(ref: "dec_1", state))
        await first.value
        sends.delete(id)
        #expect(sends.outgoing.isEmpty != isLeft && entry.back.isEmpty)
    }
}

/// A sent Send whose message the page showed before its answer ended stands in for it no more once sent.
@Test @MainActor func aMessageShownBeforeItsAnswerEndsDropsItsSendOnceSent() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One")) }
    while entry.asked.isEmpty { await Task.yield() }
    sends.shown(byCards: ["dec_1": 1])  // the bridge's echo, before `answer` returns
    #expect(sends.outgoing.count == 1)
    await entry.end(.answered(ref: "dec_1", try sent()))
    await first.value
    #expect(sends.outgoing.isEmpty)
}

/// Regression: iMessage shows his message about 0.4 s after his tap, while its bubble still rises. The bubble goes on to
/// its place, solid once it went, then the message takes it in one step.
@Test @MainActor func aMessageThatComesWhileItsBubbleRisesWaitsForIt() async throws {
    let entry = Entry()
    let (lands, land) = AsyncStream<Void>.makeStream()
    let sends = sends(entry, rise: { for await _ in lands { return } })
    var rebuilds = 0
    sends.rose = { rebuilds += 1 }
    let first = Task { await sends.send(card("One")) }
    while entry.asked.isEmpty || sends.outgoing.first?.ref == nil { await Task.yield() }
    sends.shown(byCards: ["dec_1": 1])
    #expect(sends.standing.count == 1)
    #expect(sends.landed("dec_1") == 0 && sends.arrived("dec_1") == 1)
    land.yield()
    while rebuilds == 0 { await Task.yield() }
    // Shown whole though Life still confirms it: nothing of it stays at the foot, and a later Send is still held.
    #expect(sends.landed("dec_1") == 1 && sends.standing.isEmpty)
    #expect(sends.outgoing.map(\.phase) == [.going])
    await entry.end(.answered(ref: "dec_1", try sent()))
    await first.value
    #expect(sends.outgoing.isEmpty)
}

/// Regression: a photo, a file or a quote came only with its message, and moved the chat. A Send stands as each message
/// it goes as, and each leaves as its own lands, whatever the order.
@Test @MainActor func aSendStandsAsEachMessageItGoesAs() async throws {
    let paper = ThreadFile(id: "up_2", name: "Plan.pdf", type: "application/pdf", size: 9)
    let captioned = card("Look", "And this", files: [photo, paper])
    #expect(captioned.parts.map(\.words) == ["Look", "", "And this"])
    #expect(captioned.parts.map { $0.file?.upload } == ["up_1", "up_2", nil])
    #expect(captioned.parts.map(\.bubble) == [0, 0, 1])
    #expect(card(files: [photo, paper]).parts.map { $0.file?.upload } == ["up_1", "up_2"])
    #expect(card("One", "Two").parts.map(\.words) == ["One", "Two"])
    // Messages.app sends each file as its own message, then the words.
    let apart = OwnerComposedMessage(
        chat: ChatRef(source: "imessage", key: "a"), bubbles: [.init(text: "Look", translation: nil)],
        composed: [], files: [photo, paper], seenUpTo: nil)
    #expect(apart.parts.map(\.words) == ["", "", "Look"])
    #expect(try !JSONEncoder().encode(captioned).contains("size".utf8))

    let entry = Entry()
    let sends = sends(entry)
    let going = Task { await sends.send(captioned) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", try sent()))
    await going.value
    let one = try #require(sends.outgoing.first)
    #expect(sends.left(of: one).map(\.id) == [0, 1, 2])
    sends.shown(byCards: ["dec_1": 1], files: ["dec_1": ["up_1"]])
    #expect(sends.left(of: one).map(\.id) == [1, 2])
    sends.shown(byCards: ["dec_1": 2], files: ["dec_1": ["up_1"]])
    #expect(sends.left(of: one).map(\.id) == [1] && sends.outgoing.count == 1)
    sends.shown(byCards: ["dec_1": 2], files: ["dec_1": ["up_1", "up_2"]])
    #expect(sends.outgoing.isEmpty)
}

/// Regression: the second photo landing first took the first one's place, and its picture.
@Test @MainActor func aFileThatLandsFirstTakesItsOwnBubblesPlace() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let photos = [("up_1", 5), ("up_2", 9)].map {
        ThreadFile(id: $0.0, name: "Photo.jpg", type: "image/jpeg", size: $0.1)
    }
    let going = Task { await sends.send(card(files: photos)) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", try sent()))
    await going.value
    let page = try edited("read_messaging_chat_page_person") { json in
        var second = try #require((json["messages"] as? [[String: Any]])?.first)
        (second["text"], second["sentByCard"], second["fromMe"]) = ("", "dec_1", true)
        second["files"] = [
            ["kind": "photo", "mime": "image/jpeg", "present": true, "size": 9, "token": "t2", "name": "Photo.jpg"]
        ]
        json["messages"] = [second]
    }
    sends.shown(messages: try JSONDecoder.wire.decode(ChatPage.self, from: Data(page.utf8)).messages)
    #expect(sends.left(of: try #require(sends.outgoing.first)).map { $0.file?.upload } == ["up_1"])
    #expect(sends.upload(of: "t2") == "up_2")
}

/// Regression: the same photo attached twice, its copy without the words landing first: both bubbles stayed, beside it.
@Test @MainActor func theSamePhotoTwiceLeavesOneBubbleAsEachLands() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let going = Task { await sends.send(card("Look", files: [photo, photo])) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", try sent()))
    await going.value
    let one = try #require(sends.outgoing.first)
    sends.shown(byCards: [:], files: ["dec_1": ["up_1"]])
    #expect(sends.left(of: one).map(\.words) == ["Look"])
    sends.shown(byCards: ["dec_1": 1], files: ["dec_1": ["up_1"]])
    #expect(sends.left(of: one).map(\.words) == [""])
}

/// Regression: a failed Send left at the foot hid the date line of the one after it.
@Test @MainActor func aFailedSendNeverComesBetweenTheChatAndTheNext() async throws {
    let entry = Entry()
    let clock = Box(Date(timeIntervalSince1970: 0))
    let sends = sends(entry, now: { clock.value })
    let first = Task { await sends.send(card("One")) }
    await entry.end(.answered(ref: "dec_1", notSent()))
    await first.value
    clock.value = Date(timeIntervalSince1970: 7200)
    let second = Task { await sends.send(card("Two")) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(sends.sentBefore(sends.outgoing[1].id) == nil)
    #expect(sends.sentBefore(nil) == clock.value)
    await entry.end(.answered(ref: "dec_2", try sent()))
    await second.value
}

/// Regression: a Send Life could not confirm whose message shows in the chat went: it is never drawn twice.
@Test(arguments: [
    ActionFailure(reason: "It wasn’t confirmed", retry: .no, mayHaveHappened: true), .noAnswer,
])
@MainActor func anUnconfirmedSendLeavesOnceTheChatShowsIt(failure: ActionFailure) async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", .failed(failure, steps: [])))
    await first.value
    #expect(sends.outgoing.count == 1)
    sends.shown(byCards: ["dec_1": 1])
    #expect(sends.outgoing.isEmpty)
}

/// His edit saved to a draft sends nothing: no bubble of his stands in for it. Its Send stands in, until it ends.
@Test @MainActor func aSavedEditStandsInForNothing() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let submission = DraftEditSubmission(
        session: UUID(),
        edit: .init(ref: "dec_a", title: "To Ben", matter: nil, kind: .byHand(original: ["Hi", "15h"])),
        words: ["Hi", "15h30"])
    let saving = Task { await sends.answerDraft(.edit(submission), ref: "dec_a") }
    while entry.asked.isEmpty { await Task.yield() }
    #expect(entry.asked == [.edit(submission)] && sends.activeDraft("dec_a") == nil)
    await entry.end(.answered(ref: "dec_a", .idle))
    _ = await saving.value

    let shown = try agentDraft(["Hi", "15h30"], isHandEdited: true)
    let send = Task {
        await sends.answerDraft(
            .card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a", shown: shown)
    }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(sends.activeDraft("dec_a")?.words == ["Hi", "15h30"])
    await entry.end(.answered(ref: "dec_a", notSent()))
    _ = await send.value
    #expect(sends.activeDraft("dec_a") == nil && entry.returned.isEmpty)
}

/// Life's draft of `bubbles` for Ben's chat, as a chat page reads it (`drafts[]`, whole).
private func agentDraft(
    _ bubbles: [String], ref: String = "dec_a", isHandEdited: Bool = false, remainderOf: String? = nil
) throws -> ChatPage.DraftCard {
    let text: String = try wireText("life/read_messaging_chat_page_draft.json")
    var page: [String: Any] = try #require(try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any])
    var drafts: [[String: Any]] = try #require(page["drafts"] as? [[String: Any]])
    var card: [String: Any] = try #require(drafts.first)
    var draft: [String: Any] = try #require(card["draft"] as? [String: Any])
    (draft["bubbles"], draft["text"]) = (bubbles, nil)
    (card["draft"], card["requestForOwner"]) = (draft, ref)
    if isHandEdited { card["handEditedAt"] = "2026-11-18T10:00:00Z" }
    if let remainderOf { card["remainderOf"] = remainderOf }
    drafts[0] = card
    page["drafts"] = drafts
    let decoded: ChatPage = try JSONDecoder.wire.decode(
        ChatPage.self, from: JSONSerialization.data(withJSONObject: page))
    return try #require(decoded.drafts.first)
}

/// Regression case `draft-send-in-place`: a multi-bubble draft he sends stands in at the foot from his tap, as he saw
/// it, until every one of its messages shows (each tagged as it is confirmed); a page read that drops the answered
/// draft, a newer draft and a Send of his own never take it away while it runs or waits for its messages.
@Test @MainActor func aSentDraftStandsInUntilEveryMessageLands() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let shown = try agentDraft(["On my way", "Ten minutes", "Save me a seat"])
    let request = AnswerRequest(ref: "dec_a", options: ["send"], cardVersion: shown.cardVersion)
    let answer = Task { await sends.answerDraft(.card(request), ref: "dec_a", shown: shown) }
    while entry.asked.isEmpty { await Task.yield() }
    // What is sent is the card's own answer, unchanged.
    #expect(entry.cards == [request])
    #expect(
        sends.activeDraft("dec_a")
            == .init(
                originalRef: "dec_a", activeRef: "dec_a", draft: shown, words: shown.draft?.bubbleWords ?? [],
                sentAt: Date(timeIntervalSince1970: 0)))
    // The page read after his tap no longer has the draft, and his own Send goes meanwhile.
    sends.stopHolding()
    let typed = Task { await sends.send(card("Also")) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(sends.activeDraft("dec_a")?.originalRef == "dec_a")
    sends.shown(byCards: ["dec_a": 1])
    #expect(sends.landed("dec_a") == 1 && sends.activeDraft("dec_a") != nil)
    await entry.end(.answered(ref: "dec_a", try sent()))
    _ = await answer.value
    sends.shown(byCards: ["dec_a": 2])
    #expect(sends.activeDraft("dec_a") != nil)
    sends.shown(byCards: ["dec_a": 3])
    // Its row stands a beat longer, then closes.
    #expect(sends.activeDraft("dec_a").map(sends.isAllLanded) == true)
    while sends.activeDraft("dec_a") != nil { await Task.yield() }
    #expect(sends.settledDrafts == ["dec_a"])
    await entry.end(.answered(ref: "dec_1", try sent()))
    await typed.value
}

/// A sent draft whose messages never all show is let go when he leaves the page; one that did not go, at its end.
@Test @MainActor func aSentDraftIsLetGoOnFailureOrWhenHeLeaves() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let shown = try agentDraft(["One", "Two"])
    let first = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a", shown: shown)
    }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_a", notSent()))
    _ = await first.value
    #expect(sends.activeDraft("dec_a") == nil)
    let second = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_b", options: ["send"])), ref: "dec_b", shown: shown)
    }
    while entry.asked.count < 2 { await Task.yield() }
    await entry.end(.answered(ref: "dec_b", try sent()))
    _ = await second.value
    sends.shown(byCards: ["dec_b": 1])
    #expect(sends.activeDraft("dec_b") != nil)
    sends.stopHolding()
    #expect(sends.activeDraft("dec_b") == nil)
}

/// Regression case `failed-message-keeps-a-landing-draft`: his own message that did not go took away the bubbles of a
/// draft still landing.
@Test @MainActor func aMessageThatDoesNotGoLeavesALandingDraftAlone() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let shown = try agentDraft(["One", "Two"])
    let draft = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a", shown: shown)
    }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_a", try sent()))
    _ = await draft.value
    sends.shown(byCards: ["dec_a": 1])
    let typed = Task { await sends.send(card("Also")) }
    while entry.asked.count < 2 { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", notSent()))
    await typed.value
    #expect(sends.activeDraft("dec_a") != nil)
}

/// Case `bubble-run-stop-retries-remainder` (the Sends' half): Try again on a run that stopped answers its remainder.
@Test @MainActor func tryAgainOnAStoppedRunAnswersItsRemainder() async throws {
    let entry = Entry()
    let clock = Box(Date(timeIntervalSince1970: 0))
    let sends = sends(entry, now: { clock.value })
    let first = Task { await sends.send(card("One", "Two", "Three")) }
    while entry.asked.isEmpty { await Task.yield() }
    var failure = ActionFailure(reason: "1 of 3 sent. Not sent: Mai wrote since", retry: .allowed)
    failure.stopped = try result("answer_request_for_owner_stopped").stopped
    let remainder = try #require(failure.stopped?.remainder)
    await entry.end(.answered(ref: "dec_1", .failed(failure, steps: [])))
    await first.value
    let id = try #require(sends.outgoing.first?.id)
    let again = Task { await sends.tryAgain(id) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(
        entry.cards == [
            AnswerRequest(ref: remainder, options: ["send"], cardVersion: failure.stopped?.remainderCardVersion)
        ])
    // Failed again and past its lapse, only the words that never went are asked anew: no bubble goes twice.
    await entry.end(.answered(ref: remainder, notSent()))
    await again.value
    #expect(sends.outgoing.first?.card.words == ["Two", "Three"])
    clock.value.addTimeInterval(ChatSendRules.lapse)
    let anew = Task { await sends.tryAgain(id) }
    while entry.asked.count < 3 { await Task.yield() }
    #expect(entry.typed.last?.draft.bubbles == ["Two", "Three"])
    await entry.end(.answered(ref: "dec_2", try sent()))
    await anew.value
}

/// Case `edit-updates-bubble-in-place`: his edit of a sent message is drawn on that message's bubble, pending, never as
/// a new Send at the foot nor held behind one; sent, its words stay until the page shows them (a bridged edit's
/// `sentByCard` names the edit's event, never the message, so words decide); not sent, they go back to the composer.
@Test @MainActor func anEditChangesItsOwnBubbleNeverANewOne() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let edit = OwnerComposedMessage.edit(
        msg(2), in: ben, to: "Hello", translation: nil, composed: [.init(words: "Hello")])
    let going = Task { await sends.send(edit) }
    while entry.asked.isEmpty { await Task.yield() }
    #expect(sends.outgoing.isEmpty)
    #expect(sends.edits == [msg(2): .init(words: "Hello", isSent: false)])
    // A Send made meanwhile goes at once: an edit holds nothing.
    let next = Task { await sends.send(card("Four")) }
    while entry.asked.count < 2 { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", try sent()))
    await going.value
    #expect(sends.edits[msg(2)]?.isSent == true)
    sends.shown(byCards: ["dec_1": 1])
    #expect(sends.edits.count == 1)
    sends.shown(texts: [msg(2): "Hello"])
    #expect(sends.edits.isEmpty)
    await entry.end(.answered(ref: "dec_2", try sent()))
    await next.value

    // Refused: the bubble shows its old words again, his edit back in the composer with Life's reason.
    let refused = Task { await sends.send(edit) }
    await entry.end(.answered(ref: "dec_3", notSent("Not sent: too late to edit")))
    await refused.value
    #expect(sends.edits.isEmpty)
    #expect(sends.refusal == "Not sent: too late to edit")
    #expect(entry.returned.last == [edit.returned])
}

/// A Send whose answer ends with no failure and no `sent` (unconfirmed) ends in place, May have gone: it never stays
/// going, so the page's next Send is asked at once.
@Test @MainActor func aSendEndedUnconfirmedNeverBlocksTheNext() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", .idle))
    await first.value
    guard case .ended(let failure) = sends.outgoing.first?.phase else {
        Issue.record("\(sends.outgoing)")
        return
    }
    #expect(failure.mayHaveHappened && !failure.canTryAgain)
    let next = Task { await sends.send(card("Two")) }
    while entry.asked.count < 2 { await Task.yield() }
    await entry.end(.answered(ref: "dec_2", try sent()))
    await next.value
    #expect(sends.outgoing.last?.phase == .sent)
}

// MARK: The one Messaging answer entry

@MainActor private func messaging(_ life: FakeLife, outOfReach: Flag) async -> MessagingStore {
    let store = MessagingStore(api: life, generation: PairingGeneration()) { Date(timeIntervalSince1970: 0) }
    store.pairedLife = { PairedLife(origin: lifeA, generation: 0) }
    store.isOutOfReach = { outOfReach.value }
    await store.page(page).open()
    return store
}

/// Regression case `offline-send-never-queued`: out of reach (Life, or the chat's network), nothing is asked; Life gone
/// right after `submit_request_for_owner` answered, the `answer` closure (and with it `LifeActions`' tries) is never called; an
/// agent draft he changed: out of reach, its edit is never committed.
@Test @MainActor func outOfReachAsksNothingAndNeverAnswers() async throws {
    let life = FakeLife()
    let outOfReach = Flag(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let answers = Box(0)
    let edits = Box(0)
    store.answer = { _, _ in
        answers.value += 1
        return .idle
    }
    store.commitDraftEdit = { _, _ in
        edits.value += 1
        return AnswerResult.EditedCard(ref: "dec_2", cardVersion: "0000000000000000")
    }
    outOfReach.value = true
    #expect(await store.answerSend(.typed(card("Hi")), in: page) == .outOfReach)
    #expect(life.typedAsks.withLock { $0 }.isEmpty)
    let submission = DraftEditSubmission(
        session: UUID(), edit: .init(ref: "dec_1", title: "To Ben", matter: nil, kind: .byHand(original: ["Hi"])),
        words: ["Hello"])
    #expect(await store.answerSend(.edit(submission), in: page) == .outOfReach)
    #expect(edits.value == 0)
    // Gone just after the ask: the card stays asked (it lapses silently), nothing answers it.
    outOfReach.value = false
    life.typedAnswer = { _ in
        outOfReach.value = true
        return try wireText("life/submit_request_for_owner_typed.json")
    }
    #expect(await store.answerSend(.typed(card("Hi")), in: page) == .outOfReach)
    #expect(answers.value == 0)
}

/// Regression case `own-message-over-draft`: a chat let go of before its page was read again hides its draft no longer.
@Test @MainActor func aChatLetGoOfHidesNoDraft() async throws {
    let life = FakeLife()
    life.typedAnswer = { _ in try wireText("life/submit_request_for_owner_typed.json") }
    let store = await messaging(life, outOfReach: Flag(false))
    let end = try sent()
    store.answer = { _, _ in end }
    await store.sends(page).send(card("On my way"), over: ["dec_draft"])
    #expect(store.replacedDrafts == ["dec_draft": ["On my way"]])
    store.closePages(notIn: [])
    for n in 0...MessagingStore.maxClosedChats {
        let other = try #require(ChatRef("chat:whatsapp|idle-\(n)"))
        _ = store.page(.chat(other))
    }
    for _ in 0..<1000 where !store.replacedDrafts.isEmpty { await Task.yield() }
    #expect(store.replacedDrafts.isEmpty, "nothing is left to show it again")
}

/// Pick P6: the chat's network down mutes only what touches it. "Don't send" and "Later" still answer while Life is in
/// reach; Send waits; Life out of reach mutes both.
@Test @MainActor func aNetworkDownMutesOnlyTheAnswersThatSend() async throws {
    let life = FakeLife()
    let down = try wireText("life/read_messaging_chat_page.json").replacingOccurrences(
        of: #""state": "unknown""#, with: #""state": "down""#)
    life.paged = { _ in down }
    let outOfReach = Flag(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let answered = Box<[AnswerRequest]>([])
    store.answer = { request, _ in
        answered.value.append(request)
        return .idle
    }
    let later = AnswerRequest(ref: "dec_1", options: ["later"])
    #expect(await store.answerSend(.card(AnswerRequest(ref: "dec_1", options: ["send"])), in: page) == .outOfReach)
    #expect(await store.answerSend(.sendsNothing(later), in: page) == .answered(ref: "dec_1", .idle))
    outOfReach.value = true
    #expect(await store.answerSend(.sendsNothing(later), in: page) == .outOfReach)
    #expect(answered.value == [later])
}

/// The typed card asked through the entry: its `typed` part, seen up to the page's message with the others of that
/// second the page showed; then Send answered on the ref it returned (never `ask` or `tell`).
@Test @MainActor func aTypedSendAsksItsCardThenAnswersTheRefItReturned() async throws {
    let life = FakeLife()
    let store = await messaging(life, outOfReach: Flag(false))
    let answered = Box<[AnswerRequest]>([])
    store.answer = { request, _ in
        answered.value.append(request)
        return (try? sent()) ?? .idle
    }
    var told: String?
    let end = await store.answerSend(.typed(card("Hi")), in: page) { ref, _ in told = ref }
    #expect(told == "dec_000000000001")
    let askedCard = try JSONDecoder.wire.decode(
        OwnerMessageSubmission.self, from: Data(wireText("life/submit_request_for_owner_typed.json").utf8))
    #expect(
        answered.value == [
            AnswerRequest(ref: "dec_000000000001", options: ["send"], cardVersion: askedCard.cardVersion)
        ])
    guard case .answered(let ref, _) = end else {
        Issue.record("\(end)")
        return
    }
    #expect(ref == "dec_000000000001")
    #expect(life.askedRequests.withLock { $0 }.isEmpty)
    #expect(life.typedAsks.withLock { $0 }.first?.sameSecond == nil)  // msg 3 is alone in its second
}

/// Case `edit-saves-and-sends-nothing` (the entry's half): a draft he changed is saved once, and nothing is answered:
/// its Send is his next tap.
@Test @MainActor func aChangedAgentDraftIsSavedAndSendsNothing() async {
    let life = FakeLife()
    let store = await messaging(life, outOfReach: Flag(false))
    let (answered, saved) = (Box(0), Box(0))
    store.answer = { _, _ in
        answered.value += 1
        return .idle
    }
    store.commitDraftEdit = { _, _ in
        saved.value += 1
        return AnswerResult.EditedCard(ref: "dec_1", cardVersion: "0000000000000000")
    }
    let submission = DraftEditSubmission(
        session: UUID(), edit: .init(ref: "dec_1", title: "To Ben", matter: nil, kind: .byHand(original: ["Hi"])),
        words: ["Hello"])
    #expect(await store.answerSend(.edit(submission), in: page) == .answered(ref: "dec_1", .idle))
    #expect(saved.value == 1 && answered.value == 0)
}

/// Regression: re-pairing between submit and answer threads the originally captured `PairedLife` through to `answer`, so `AnswerRoute.of` refuses as `.notPaired` instead of sending to the new Life.
@Test @MainActor internal func answerSendThreadsCapturedPairedLifeAcrossRePair() async throws {
    let life: FakeLife = .init()
    let store: MessagingStore = await messaging(life, outOfReach: Flag(false))
    let lifeB: URL = try #require(URL(string: "https://life-b.example"))
    let generation: Mutex<Int> = .init(0)
    let activePaired: Mutex<PairedLife> = .init(PairedLife(origin: lifeA, generation: 0))
    store.pairedLife = { activePaired.withLock { $0 } }

    let answerLives: Box<[PairedLife]> = .init([])
    store.answer = { request, captured in
        answerLives.value.append(captured)
        let currentGen: Int = generation.withLock { $0 }
        let route: AnswerRoute = .of(
            request, for: captured, pairing: currentGen, isRunning: false, running: nil, delivery: .sendNow,
            isOutOfReach: false)
        guard case .sendNow = route else { return .failed(ActionFailure(.notPaired), steps: []) }
        return .succeeded(.recorded, steps: [])
    }

    // Re-pair mid-flight between submitOwnerComposedMessage and answer.
    life.typedAnswer = { _ in
        let nextGen: Int = generation.withLock { value in
            value += 1
            return value
        }
        activePaired.withLock { $0 = PairedLife(origin: lifeB, generation: nextGen) }
        return try wireText("life/submit_request_for_owner_typed.json")
    }
    let typedEnd: ChatAnswerEnd = await store.answerSend(.typed(card("Hi")), in: page)
    #expect(typedEnd == .answered(ref: "dec_000000000001", .failed(ActionFailure(.notPaired), steps: [])))
    #expect(answerLives.value == [PairedLife(origin: lifeA, generation: 0)])
}

/// The chat page changes its draft through the draft's own card (plan 2026-12-18-unified-draft, decision 8): a quick edit
/// chip and "Change something…" sent from the chat's composer each answer that card with `revise` and their words
/// (`answer_request_for_owner`), never Ask Life, never a hand edit; while one is on its way the card shows it redoing.
@Test @MainActor func aChatPageQuickEditAndChangeSomethingReviseTheCardNeverAskLife() async {
    let life = FakeLife()
    let store = await messaging(life, outOfReach: Flag(false))
    let sends = store.sends(page)
    let answered = Box<[AnswerRequest]>([])
    let revisingWhileAsked = Box<[String?]>([])
    store.answer = { request, _ in
        answered.value.append(request)
        revisingWhileAsked.value.append(sends.revising[request.ref])
        return .idle
    }
    let edits = Box(0)
    store.commitDraftEdit = { _, _ in
        edits.value += 1
        return nil
    }
    _ = await sends.reviseDraft("dec_000000000001", words: "Shorter", cardVersion: "0104321d383d0c65")
    let change = DraftEditSubmission(
        session: UUID(),
        edit: .init(
            ref: "dec_000000000001", title: "Ben", matter: "mat_000000000001", kind: .byWords,
            cardVersion: "0104321d383d0c65"),
        words: ["Mention Friday"])
    #expect(await sends.change(change) == .answered(ref: "dec_000000000001", .idle))
    #expect(
        answered.value == [
            .revising("dec_000000000001", "Shorter", cardVersion: "0104321d383d0c65"),
            .revising("dec_000000000001", "Mention Friday", cardVersion: "0104321d383d0c65"),
        ])
    // Each names the version he saw: Life refuses a change to words edited since.
    #expect(answered.value.allSatisfy { $0.cardVersion == "0104321d383d0c65" })
    #expect(revisingWhileAsked.value == ["Shorter", "Mention Friday"])
    #expect(sends.revising.isEmpty)
    #expect(life.askedRequests.withLock { $0 }.isEmpty)
    #expect(edits.value == 0)
    // A hand edit is Send's, never a change.
    let byHand = DraftEditSubmission(
        session: UUID(),
        edit: .init(ref: "dec_000000000001", title: "Ben", matter: nil, kind: .byHand(original: ["Hi"])),
        words: ["Hello"])
    #expect(await sends.change(byHand) == nil)
    #expect(answered.value.count == 2)
}

/// Review of #3578: a change Life refuses (the card edited since he saw it, `card_moved`) says why over the field
/// (`refusal`) and is not taken, so its chip stays; out of reach nothing is asked and it is not taken either; only a
/// change Life took is.
@Test @MainActor func aRefusedOrUnreachedChangeIsSaidAndNotTaken() async throws {
    let life = FakeLife()
    let outOfReach = Flag(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let sends = store.sends(page)
    let moved = "Not done: this card changed since you saw it."
    store.answer = { _, _ in .failed(ActionFailure(reason: moved, retry: .allowed), steps: []) }
    let refused = await sends.reviseDraft("dec_000000000001", words: "Shorter", cardVersion: "0000000000000000")
    #expect(!refused.isTaken)
    #expect(sends.refusal == moved)
    outOfReach.value = true
    let unreached = await sends.reviseDraft("dec_000000000001", words: "Shorter", cardVersion: "0104321d383d0c65")
    #expect(unreached == .outOfReach && !unreached.isTaken)
    outOfReach.value = false
    store.answer = { _, _ in (try? sent()) ?? .idle }
    let taken = await sends.reviseDraft("dec_000000000001", words: "Shorter", cardVersion: "0104321d383d0c65")
    #expect(taken.isTaken)
    #expect(sends.refusal == nil)
}

/// The chat page's draft carries its quick edits and his change's state (`edits`, `revision`), tolerant of a shape this
/// build doesn't know.
@Test func aChatPageDraftDecodesItsEditsAndRevision() throws {
    func draft(_ edits: String, _ revision: String) throws -> ChatPage.DraftCard {
        try JSONDecoder.wire.decode(
            ChatPage.DraftCard.self,
            from: Data(
                #"{"requestForOwner":"dec_1","cardVersion":"v1","options":[],"draft":{"channel":"whatsapp","chat":"c","text":"Hi","to":"Ben"},"edits":\#(edits),"revision":\#(revision)}"#
                    .utf8))
    }
    let redoing = try draft(
        #"["Shorter","Warmer"]"#, #"{"at":"2026-12-18T10:00:00Z","state":"redoing","words":"Shorter"}"#)
    #expect(redoing.edits == ["Shorter", "Warmer"])
    #expect(redoing.change(sent: nil) == RequestForOwner.DraftChange(words: "Shorter", state: .redoing))
    #expect(!redoing.canRevise)
    let odd = try draft("7", "\"later\"")
    #expect(odd.edits.isEmpty && odd.revision == nil)
    // Revisable only where Life says so (an agent's draft): Life's or his own app's draft offers no change.
    #expect(!odd.canRevise)
    let agents = try JSONDecoder.wire.decode(
        ChatPage.self, from: Data(wireText("life/read_messaging_chat_page_draft_quick_edits.json").utf8))
    #expect(agents.drafts.first?.canRevise == true)
    let lifes = try JSONDecoder.wire.decode(
        ChatPage.self,
        from: Data(
            wireText("life/read_messaging_chat_page_draft_quick_edits.json").replacingOccurrences(
                of: #""isRevisable": true"#, with: #""isRevisable": false"#
            ).utf8))
    #expect(lifes.drafts.first?.canRevise == false)
}

/// A chat page's draft to someone Life only guesses carries the guess (`isRecipientGuessed`), so the page draws the same
/// "~ " as the card and matter pages; absent or unreadable is no guess.
@Test func aChatPageDraftCarriesAGuessedRecipient() throws {
    func draft(_ guessed: String) throws -> ChatPage.DraftCard {
        try JSONDecoder.wire.decode(
            ChatPage.DraftCard.self,
            from: Data(
                #"{"requestForOwner":"dec_1","cardVersion":"v1","options":[],"draft":{"channel":"whatsapp","chat":"c","text":"Hi","to":"Kit"}\#(guessed)}"#
                    .utf8))
    }
    let guessed = try draft(#","isRecipientGuessed":true"#)
    #expect(guessed.isRecipientGuessed)
    #expect(try !draft("").isRecipientGuessed)
    #expect(try !draft(#","isRecipientGuessed":"yes""#).isRecipientGuessed)
    let words = try #require(guessed.draft)
    let destination = DraftDestination(
        draft: words, name: "Kit", network: "WhatsApp", isGuessed: guessed.isRecipientGuessed)
    #expect(destination.sendLabel == "Send to ~ Kit")
}

// MARK: The composer's words

/// Regression case `outgoing-translation-exact` (the card's half): in a translated chat the card's `text` is the
/// translation and `translation` his words; one bubble goes as `text`, 2 to 6 as `bubbles`; a given-back Send returns
/// his own words before what he typed since.
@Test @MainActor func theCardCarriesExactlyWhatIsShown() throws {
    var slot = ComposerStore<String>.Slot()
    slot.text = "On my way"
    slot.bubbles[0].translated = "กำลังไป"
    slot.bubbles[0].translatedFrom = "On my way"
    let one = try #require(slot.ownerComposedMessage(into: ben, isTranslated: true, files: [], newest: msg(3)))
    #expect(one.draft.text == "กำลังไป")
    #expect(one.draft.translation == "On my way")
    #expect(one.draft.bubbles == nil)
    #expect(one.seenUpTo == msg(3))

    var multi = ComposerStore<String>.Slot()
    multi.bubbles = [.init(words: "Parfait"), .init(words: "à 8h alors")]
    multi.seenUpTo = msg(2)
    let two = try #require(multi.ownerComposedMessage(into: ben, isTranslated: false, files: [], newest: msg(3)))
    #expect(two.draft.bubbles == ["Parfait", "à 8h alors"])
    #expect(two.draft.text == nil)
    #expect(two.seenUpTo == msg(2))

    // Editing his words mutes Send until translated again.
    slot.text = "On my way now"
    #expect(slot.ownerComposedMessage(into: ben, isTranslated: true, files: [], newest: nil) == nil)

    var later = ComposerStore<String>.Slot()
    later.text = "Also"
    later.giveBack([one.returned, two.returned], file: \.id)
    #expect(later.bubbles.map(\.words) == ["On my way", "Parfait", "à 8h alors", "Also"])
}

/// Regression case `outgoing-translation-exact` (a Send given back): his own words come back with their translation
/// and what it says back, his photo and his reply, so the same Send makes the same draft; a photo alone
/// brings back no empty row.
@Test @MainActor func aGivenBackSendComesBackAsComposed() throws {
    var slot = ComposerStore<String>.Slot()
    slot.bubbles = [
        ComposerBubble(
            words: "On my way", translated: "ไปแล้วนะ", translatedFrom: "On my way", backTranslation: "Going now")
    ]
    slot.target = .reply(msg(2))
    let sent = try #require(slot.ownerComposedMessage(into: ben, isTranslated: true, files: [photo], newest: msg(3)))
    #expect(sent.draft.translation == "On my way")
    var back = ComposerStore<String>.Slot()
    back.giveBack([sent.returned], file: \.id)
    #expect(back.bubbles == slot.bubbles)
    #expect(back.attachments == ["up_1"])
    #expect(back.target == .reply(msg(2)))
    let again = try #require(back.ownerComposedMessage(into: ben, isTranslated: true, files: [photo], newest: msg(9)))
    #expect(again.draft == sent.draft)

    var photoOnly = ComposerStore<String>.Slot()
    photoOnly.attachments = ["up_1"]
    let alone = try #require(
        photoOnly.ownerComposedMessage(into: ben, isTranslated: false, files: [photo], newest: msg(3)))
    var given = ComposerStore<String>.Slot()
    given.giveBack([alone.returned], file: \.id)
    #expect(given.bubbles.isEmpty)
    #expect(given.attachments == ["up_1"])
}

// MARK: His typing

@MainActor private final class Typing {
    var acts: [Bool] = []
    var at = Date(timeIntervalSince1970: 0)
    var sleeps: [CheckedContinuation<Void, any Error>] = []
}

/// Regression case `composer-typing-renews-and-clears`: off unless both switches are on; his first keystroke says on,
/// steady typing renews it at 10 s and not before, 10 s idle says off, as do Send and an emptied field; words put in
/// the field for him are not typing.
@Test @MainActor func typingRenewsEveryTenSecondsAndClears() async throws {
    let state = Typing()
    let clock = Box(Date(timeIntervalSince1970: 0))
    let idle = Box(0)
    let typing = ComposerTyping(
        now: { clock.value },
        sleep: { _ in
            idle.value += 1
            let mine = idle.value
            // Only the newest idle wait ends, once the test says so.
            while idle.value == mine, clock.value < Date(timeIntervalSince1970: 1000) {
                try await Task.sleep(for: .milliseconds(1))
            }
            if idle.value != mine { throw CancellationError() }
        }
    ) { state.acts.append($0) }

    typing.changed(to: "H")
    #expect(state.acts.isEmpty)  // not allowed: nothing leaves
    typing.isAllowed = true
    typing.load("Parfait")
    typing.changed(to: "Parfait")
    #expect(state.acts.isEmpty)  // a draft loaded is not typing
    typing.changed(to: "Parfait!")
    #expect(state.acts == [true])
    clock.value.addTimeInterval(9)
    typing.changed(to: "Parfait!!")
    #expect(state.acts == [true])
    clock.value.addTimeInterval(1)
    typing.changed(to: "Parfait!!!")
    #expect(state.acts == [true, true])
    typing.changed(to: "")
    #expect(state.acts == [true, true, false])
    typing.changed(to: "A")
    typing.stop()  // Send, leaving the page, the app going away
    #expect(state.acts == [true, true, false, true, false])
    // 10 s with no keystroke.
    typing.changed(to: "B")
    clock.value = Date(timeIntervalSince1970: 1000)
    while state.acts.count < 7 { await Task.yield() }
    #expect(state.acts == [true, true, false, true, false, true, false])
}

// MARK: New answers, from B's fixtures

@Test func everyNewAnswerDecodes() throws {
    func decoded<V: Decodable>(_ type: V.Type, _ name: String) throws -> V {
        try JSONDecoder.wire.decode(type, from: Data(wireText("life/\(name).json").utf8))
    }
    #expect(
        try decoded(TranslatedText.self, "adapt_message_to_chat_language")
            == TranslatedText(
                text: "ส่งให้แล้วนะครับ", back: "I have sent it to you",
                differs: "Thai makes you sound a little more polite here."))
    #expect(try decoded(OwnerMessageSubmission.self, "submit_request_for_owner_typed").ref == "dec_000000000001")
    #expect(try decoded(ChatActAnswer.self, "act_in_chat_done").done == true)
    #expect(try decoded(ChatActAnswer.self, "act_in_chat_skipped").skipped != nil)
    #expect(try decoded(ChatActAnswer.self, "act_in_chat_unsure").unsure != nil)
    #expect(try decoded(ChatActAnswer.self, "act_in_chat_refused").refused != nil)
}

/// Regression case `typed-card-bare-message-ids`: a reply names its message by the bare read id Life matches
/// (`e.id === draft.onMessage`), never the `msg:` ref, and a Send given back replies to the same message again.
@Test func aReplyNamesItsMessageByItsReadId() throws {
    var slot = ComposerStore<String>.Slot()
    slot.target = .reply(msg(2))
    slot.text = "Yes"
    let card = try #require(slot.ownerComposedMessage(into: ben, isTranslated: false, files: [], newest: msg(3)))
    let json = String(decoding: try JSONEncoder().encode(card), as: UTF8.self)
    #expect(json.contains(#""onMessage":"whatsapp:33600000001@s.whatsapp.net\/2""#))
    #expect(card.returned.target == .reply(msg(2)))
}

/// Regression case `typed-card-files-only-no-text`: a Send of files alone carries no `text`, which Life refuses empty.
@Test func aFilesOnlySendCarriesNoText() throws {
    let slot = ComposerStore<String>.Slot()
    let card = try #require(slot.ownerComposedMessage(into: ben, isTranslated: false, files: [photo], newest: msg(3)))
    let draft =
        try #require(
            try JSONSerialization.jsonObject(with: JSONEncoder().encode(card)) as? [String: Any])["draft"]
        as? [String: Any]
    #expect(draft?["text"] == nil && draft?["bubbles"] == nil)
    #expect((draft?["files"] as? [Any])?.count == 1)
}

/// Review of PR B: a file-only or reaction-only draft he sends never stands in as bubbles (it had none to draw, so the
/// page went blank); it stays its draft, which says where its send stands.
@Test @MainActor func aFileOrReactionDraftStaysItsDraftWhileItSends() async throws {
    let entry = Entry()
    let sends = sends(entry)
    for (i, draft) in [
        #"{"to":"Ben","channel":"whatsapp","files":[{"name":"a.jpg","size":3,"mime":"image/jpeg"}]}"#,
        #"{"to":"Ben","channel":"whatsapp","reaction":"👍"}"#,
    ].enumerated() {
        let ref = "dec_f\(i)"
        let shown = try JSONDecoder.wire.decode(
            ChatPage.DraftCard.self,
            from: Data(#"{"requestForOwner":"\#(ref)","cardVersion":"v","options":[],"draft":\#(draft)}"#.utf8))
        let answer = Task {
            await sends.answerDraft(.card(AnswerRequest(ref: ref, options: ["send"])), ref: ref, shown: shown)
        }
        while entry.asked.count <= i { await Task.yield() }
        #expect(sends.activeDraft(ref) == nil)
        await entry.end(.answered(ref: ref, try sent()))
        _ = await answer.value
        #expect(sends.activeDraft(ref) == nil)
    }
}

@Test @MainActor func aSendFromTheCardOrMatterPageLeavesNoStandInOnTheChat() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let ref = "dec_c1"
    let shown = try JSONDecoder.wire.decode(
        ChatPage.DraftCard.self,
        from: Data(
            #"{"requestForOwner":"dec_c1","cardVersion":"v","options":[],"draft":{"to":"Ben","channel":"whatsapp","bubbles":["On my way"]}}"#
                .utf8))
    // From the card or matter page: no stand-in for a chat page that isn't open.
    #expect(ChatSends.standIn(shown, isOnChatPage: false) == nil)
    let answer = Task {
        await sends.answerDraft(
            .card(AnswerRequest(ref: ref, options: ["send"])), ref: ref,
            shown: ChatSends.standIn(shown, isOnChatPage: false))
    }
    while entry.asked.isEmpty { await Task.yield() }
    #expect(sends.activeDraft(ref) == nil)
    await entry.end(.answered(ref: ref, try sent()))
    _ = await answer.value
    #expect(sends.activeDraft(ref) == nil)
    // From the chat page itself: its words stand in as his sent bubbles.
    #expect(ChatSends.standIn(shown, isOnChatPage: true) == shown)
}

@Test @MainActor func humanizeRefusalMapsSchemaJargonAndClearsCleanly() async {
    let seen = ChatSendRules.humanizeRefusal(
        "Not asked: no `seenUpTo`: a new message names the newest one his phone showed.", recipient: "Ben")
    #expect(seen.title == "Couldn’t send to Ben")
    #expect(seen.subtitle == "Chat wasn’t synced yet. Your text is kept.")

    let moved = ChatSendRules.humanizeRefusal(
        "Not asked: that message changed since you previewed it.", recipient: "Ben")
    #expect(moved.title == "Draft updated")

    let deleted = ChatSendRules.humanizeRefusal("Not asked: that message was deleted.", recipient: nil)
    #expect(deleted.title == "Message was deleted")

    let generic = ChatSendRules.humanizeRefusal("Not asked: `typed` comes alone.", recipient: "Ben")
    #expect(generic.title == "Couldn’t send to Ben")
    #expect(!generic.title.contains("`"))

    let clean = ChatSendRules.humanizeRefusal("Your change wasn’t kept. Nothing was sent.", recipient: "Ben")
    #expect(clean.title == "Your change wasn’t kept. Nothing was sent.")
    #expect(clean.subtitle == nil)

    let entry = Entry()
    let sends = sends(entry)
    let pending = Task { await sends.send(card("Hello")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.notAsked("Not asked: no `seenUpTo`"))
    await pending.value
    #expect(sends.refusal != nil)
    sends.clearRefusal()
    #expect(sends.refusal == nil)
}

/// The Mac reads a card's files whole before it answers: only that call waits longer.
@Test func askingACardWithFilesWaitsLongerThanOneWithWordsAlone() async throws {
    let host = newHost()
    let waits = Mutex<[TimeInterval]>([])
    let session = Stub.session(host: host) { request in
        waits.withLock { $0.append(request.timeout) }
        return .json(resultMessage(#"{"ref":"dec_1","cardVersion":"v1"}"#))
    }
    let life = LifeSession(
        store: MemoryStore(credentials(host: host)), oauth: LifeOAuth(session: session) { epoch }
    ) { epoch }
    let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
    let target = PairedLife(origin: testURL("https://\(host)"), generation: 0).target
    _ = try await api.submitOwnerComposedMessage(card("hi"), for: target)
    _ = try await api.submitOwnerComposedMessage(card("hi", files: [photo]), for: target)
    #expect(waits.withLock { $0 } == [MCPClient.readTimeoutSeconds, MCPClient.askWithFilesTimeoutSeconds])
}

/// The message `ref` sent, as the page shows it once landed.
private func landed(by ref: String?, as id: String? = nil) throws -> ChatMessage {
    let sent = #""dec_000000000001""#
    var page = try wireText("life/read_messaging_chat_page_draft_sent.json")
    let was = try #require(
        JSONDecoder.wire.decode(ChatPage.self, from: Data(page.utf8)).messages.first { $0.sentByCard != nil })
    page = page.replacingOccurrences(of: sent, with: ref.map { "\"\($0)\"" } ?? "null")
    if let id { page = page.replacingOccurrences(of: was.id.description, with: id) }
    let decoded = try JSONDecoder.wire.decode(ChatPage.self, from: Data(page.utf8))
    return try #require(decoded.messages.first { $0.id.description == id ?? was.id.description })
}

/// Regression case `set-says-sent-once`: each message of a set that landed wore "Sent" while its siblings still stood
/// under it, and pushed them apart as it moved down.
@Test @MainActor func aSetSaysHowFarItWentOnlyUnderItsLast() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let shown = try agentDraft(["One", "Two", "Three", "Four"])
    let answer = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a", shown: shown)
    }
    while entry.asked.isEmpty { await Task.yield() }
    let mine = try landed(by: "dec_a")
    for count in 1...3 {
        sends.shown(byCards: ["dec_a": count])
        #expect(sends.captioned(in: [mine]) == nil, "\(count) of 4 landed")
        #expect(sends.holdsLine(over: mine), "no date line opens over it either")
    }
    // Someone else's, or an older one of his, arriving mid-set keeps its own.
    let other = try landed(by: "dec_z")
    #expect(sends.captioned(in: [other]) == other.id)
    // The message before the set keeps its own: closing its room would move the chat.
    #expect(sends.captioned(in: [other, mine]) == other.id)
    // All there, but Life still confirms: the row stands, and nothing comes under it yet.
    sends.shown(byCards: ["dec_a": 4])
    #expect(sends.captioned(in: [mine]) == nil)
    await entry.end(.answered(ref: "dec_a", try sent()))
    _ = await answer.value
    while sends.activeDraft("dec_a") != nil { await Task.yield() }
    #expect(sends.captioned(in: [mine]) == mine.id && !sends.holdsLine(over: mine))

    // One bubble: said once its row closed.
    let one = try agentDraft(["One"], ref: "dec_b")
    let single = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_b", options: ["send"])), ref: "dec_b", shown: one)
    }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(sends.captioned(in: [mine]) == mine.id)
    sends.shown(byCards: ["dec_b": 1])
    let only = try landed(by: "dec_b")
    #expect(sends.captioned(in: [only]) == nil)
    await entry.end(.answered(ref: "dec_b", try sent()))
    _ = await single.value
    while sends.activeDraft("dec_b") != nil { await Task.yield() }
    #expect(sends.captioned(in: [only]) == only.id)
}

/// Regression case `draft-send-moves-nothing-in-a-long-chat`: a sent draft's row closed as its last message landed, and
/// the whole chat dropped by it. It rests until something comes after it.
@Test @MainActor func aSentDraftRestsUntilSomethingComesAfterIt() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let mine = try landed(by: "dec_a")
    // The same words he sent before are no part of this draft.
    let before = try landed(by: "none", as: "msg:whatsapp|before")
    sends.shown(messages: [before])
    let shown = try agentDraft([mine.text])
    let answer = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a", shown: shown)
    }
    while entry.asked.isEmpty { await Task.yield() }
    sends.shown(messages: [before])
    #expect(sends.landed("dec_a") == 0)
    sends.shown(messages: [before, mine])
    #expect(sends.landed("dec_a") == 1 && sends.holdsLine(over: mine))
    await entry.end(.answered(ref: "dec_a", try sent()))
    _ = await answer.value
    while sends.activeDraft("dec_a") != nil { await Task.yield() }
    sends.shown(messages: [before, mine])
    #expect(sends.rested != nil && sends.holdsLine(over: mine) && sends.captioned(in: [before, mine]) == before.id)
    // At rest it sends nothing any more, and an app out of reach moves nothing.
    #expect(sends.activeDrafts.isEmpty)
    sends.stopHolding()
    #expect(sends.rested?.stage == .rested && sends.holdsLine(over: mine))
    // Nor does another answer to its card, from another page.
    let again = Task { await sends.answerDraft(.card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a") }
    while entry.asked.count < 2 { await Task.yield() }
    await entry.end(.outOfReach)
    _ = await again.value
    #expect(sends.rested?.activeRef == "dec_a")
    let after = try landed(by: "dec_z", as: "msg:whatsapp|after")
    sends.shown(messages: [before, mine, after])
    #expect(sends.rested == nil && !sends.holdsLine(over: mine) && sends.captioned(in: [mine, after]) == after.id)
}

/// A second draft sent while the first one goes takes nothing the first already has, and the first, done late, never ends
/// the second's rest.
@Test @MainActor func twoDraftsGoingKeepTheirOwnMessages() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let mine = try landed(by: "dec_a")
    let first = try agentDraft([mine.text])
    let second = try agentDraft(["Two"], ref: "dec_b")
    let one = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a", shown: first)
    }
    while entry.asked.isEmpty { await Task.yield() }
    sends.shown(messages: [mine])
    #expect(sends.landed("dec_a") == 1)
    let two = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_b", options: ["send"])), ref: "dec_b", shown: second)
    }
    while entry.asked.count < 2 { await Task.yield() }
    sends.shown(messages: [mine])
    #expect(sends.landed("dec_a") == 1 && sends.landed("dec_b") == 0)
    await entry.end(.answered(ref: "dec_a", try sent()))
    await entry.end(.answered(ref: "dec_b", try sent()))
    _ = await (one.value, two.value)
}

/// Stopped midway, what went says so under its last; its rest sent again, the set is going once more.
@Test @MainActor func aStoppedSetSaysWhatWentAndItsRestIsTheSameSet() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let shown = try agentDraft(["One", "Two", "Three"])
    let first = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a", shown: shown)
    }
    while entry.asked.isEmpty { await Task.yield() }
    let mine = try landed(by: "dec_a")
    sends.shown(byCards: ["dec_a": 1])
    var failure = ActionFailure(reason: "1 of 3 sent. Not sent: Mai wrote since", retry: .allowed)
    failure.stopped = try result("answer_request_for_owner_stopped").stopped
    await entry.end(.answered(ref: "dec_a", .failed(failure, steps: [])))
    _ = await first.value
    #expect(sends.captioned(in: [mine]) == mine.id)
    let rest = try agentDraft(["Two", "Three"], ref: "dec_r", remainderOf: "dec_a")
    let second = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_r", options: ["send"])), ref: "dec_r", shown: rest)
    }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(sends.captioned(in: [mine]) == nil)
    await entry.end(.answered(ref: "dec_r", try sent()))
    _ = await second.value
}
