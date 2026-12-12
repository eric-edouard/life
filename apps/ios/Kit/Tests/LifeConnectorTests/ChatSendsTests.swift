@testable import LifeActions
@testable import LifeMessaging
@testable import LifeReadState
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
    handBack: @escaping @MainActor (String) async -> Void = { _ in }
) -> ChatSends {
    let answer: ChatSends.AnswerSend = { await entry.answer($0, $1) }
    let sends = ChatSends(now: now, newest: { _ in msg(9) }, handBackMatter: handBack, answerSend: answer)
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
    // Its message on the page stands in for it.
    sends.shown(byCards: ["dec_1", "dec_2"])
    #expect(sends.outgoing.isEmpty)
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

/// Regression case `try-again-after-block-sends`: after "Mai wrote since", his words are back in the field with the
/// banner; Send with them unchanged answers the same card again (it counts from the block), edited ones ask a new card;
/// past the card's 1 h lapse the same words are asked anew, seen up to the newest.
@Test @MainActor func afterABlockTheSameWordsAnswerTheSameCard() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("On my way")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", notSent("Not sent: Mai wrote since you started typing", wrote: "Mai")))
    await first.value
    #expect(sends.movedBy == "Mai")
    #expect(entry.back == [["On my way"]])
    let again = Task { await sends.send(card("On my way", seenUpTo: msg(9))) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(entry.cards.map(\.ref) == ["dec_1"])
    #expect(sends.movedBy == nil)
    await entry.end(.answered(ref: "dec_1", try sent()))
    await again.value
    #expect(entry.typed.count == 1)
}

/// Case `try-again-after-block-sends`: the blocked card's words sent unchanged while another Send goes are held behind
/// it like any Send, then answered on the blocked card once it is sent.
@Test @MainActor func theBlockedCardSentAgainWhileAnotherGoesIsHeldThenAnswered() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", notSent()))
    await first.value
    let second = Task { await sends.send(card("Two")) }
    while entry.asked.count < 2 { await Task.yield() }
    await entry.end(.answered(ref: "dec_2", notSent("Not sent: Mai wrote since", wrote: "Mai")))
    await second.value
    let retry = Task { await sends.tryAgain(try #require(sends.outgoing.first?.id)) }
    while entry.asked.count < 3 { await Task.yield() }
    await sends.send(card("Two", seenUpTo: msg(9)))
    #expect(sends.outgoing.map(\.phase) == [.going, .held])
    await entry.end(.answered(ref: "dec_1", try sent()))
    while entry.asked.count < 4 { await Task.yield() }
    #expect(entry.cards.map(\.ref) == ["dec_1", "dec_2"])
    #expect(entry.typed.count == 2)
    await entry.end(.answered(ref: "dec_2", try sent()))
    try await retry.value
}

/// Case `try-again-after-block-sends` (a card with files): a stopped Send comes back with its photo, and only its
/// whole draft unchanged answers the blocked card; another photo (or none) asks a new card with exactly what is shown.
@Test @MainActor func onlyTheWholeDraftUnchangedAnswersTheBlockedCard() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("Here", files: [photo])) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", notSent("Not sent: Mai wrote since", wrote: "Mai")))
    await first.value
    #expect(entry.returned == [[ReturnedSend(bubbles: [.init(words: "Here")], files: [photo])]])
    let other = ThreadFile(id: "up_2", name: "Photo.jpg", type: "image/jpeg")
    let again = Task { await sends.send(card("Here", files: [photo, other], seenUpTo: msg(9))) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(entry.cards.isEmpty)
    #expect(entry.typed.last?.draft.files?.map(\.upload) == ["up_1", "up_2"])
    await entry.end(.answered(ref: "dec_2", try sent()))
    await again.value
}

/// A sent Send whose message the page showed before its answer ended stands in for it no more once sent.
@Test @MainActor func aMessageShownBeforeItsAnswerEndsDropsItsSendOnceSent() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("One")) }
    while entry.asked.isEmpty { await Task.yield() }
    sends.shown(byCards: ["dec_1"])  // the bridge's echo, before `answer` returns
    #expect(sends.outgoing.count == 1)
    await entry.end(.answered(ref: "dec_1", try sent()))
    await first.value
    #expect(sends.outgoing.isEmpty)
}

@Test @MainActor func afterABlockEditedWordsAskANewCard() async throws {
    let entry = Entry()
    let sends = sends(entry)
    let first = Task { await sends.send(card("On my way")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", notSent("Not sent: Mai wrote since", wrote: "Mai")))
    await first.value
    let again = Task { await sends.send(card("Almost there", seenUpTo: msg(9))) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(entry.typed.map(\.seenUpTo) == [msg(3), msg(9)])
    await entry.end(.answered(ref: "dec_2", try sent()))
    await again.value
}

@Test @MainActor func pastItsLapseTheBlockedWordsAreAskedAnewSeenUpToTheNewest() async throws {
    let entry = Entry()
    let clock = Box(Date(timeIntervalSince1970: 0))
    let now: @Sendable () -> Date = { clock.value }
    let sends = sends(entry, now: now)
    let first = Task { await sends.send(card("On my way")) }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_1", notSent("Not sent: Mai wrote since", wrote: "Mai")))
    await first.value
    clock.value.addTimeInterval(ChatSends.lapse)
    let again = Task { await sends.send(card("On my way")) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(entry.cards.isEmpty)
    #expect(entry.typed.map(\.seenUpTo) == [msg(3), msg(9)])
    await entry.end(.answered(ref: "dec_2", try sent()))
    await again.value
}

/// An agent's draft blocked by a new message: the banner names who wrote and Life is redrafting until a newer draft or
/// a suggestion lands; his next Send ends it too.
@Test @MainActor func aBlockedAgentDraftIsRedraftedUntilANewOneLands() async {
    let entry = Entry()
    let sends = sends(entry)
    let answer = Task {
        await sends.answerDraft(.card(AnswerRequest(ref: "dec_a", options: ["send"])), ref: "dec_a")
    }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_a", notSent("Not sent: Mai wrote since", wrote: "Mai")))
    _ = await answer.value
    #expect(sends.movedBy == "Mai" && sends.redrafting == "dec_a")
    #expect(entry.returned.isEmpty)
    sends.redrafted()
    #expect(sends.redrafting == nil)
}

/// Case `try-again-after-block-sends` (an agent draft he changed): blocked, his changed words become his own draft
/// before what he had typed, the matter goes back to Life once, and Send asks a new typed card seen up to the newest,
/// never an answer on the edit's copy.
@Test @MainActor func aChangedAgentDraftBlockedBecomesHisDraftAndReleasesItsMatter() async throws {
    let entry = Entry()
    let handedBack = Box<[String]>([])
    let handBack: @MainActor (String) async -> Void = { handedBack.value.append($0) }
    let sends = sends(entry, handBack: handBack)
    let slot = Box(ComposerStore<String>.Slot())
    slot.value.text = "hey"
    (slot.value.seenUpTo, slot.value.fromSuggestion) = (msg(3), "sug_1")
    sends.giveBack = { slot.value.giveBack($0, file: \.id) }
    let submission = DraftEditSubmission(
        session: UUID(), edit: .init(ref: "dec_a", title: "To Ben", matter: "mat_1", kind: .byHand(original: ["Hi"])),
        words: ["Hello Ben"])
    let answer = Task { await sends.answerDraft(.editThenSend(submission, option: "send"), ref: "dec_a") }
    while entry.asked.isEmpty { await Task.yield() }
    await entry.end(.answered(ref: "dec_b", notSent("Not sent: Mai wrote since", wrote: "Mai")))
    _ = await answer.value
    #expect(sends.redrafting == "dec_a")
    #expect(handedBack.value == ["mat_1"])
    #expect(slot.value.bubbles.map(\.words) == ["Hello Ben", "hey"])
    let mine = try #require(slot.value.ownerComposedMessage(into: ben, isTranslated: false, files: [], newest: msg(9)))
    #expect(mine.seenUpTo == msg(9))
    #expect(mine.fromSuggestion == nil)
    let again = Task { await sends.send(mine) }
    while entry.asked.count < 2 { await Task.yield() }
    #expect(entry.typed.map(\.words) == [["Hello Ben", "hey"]])
    #expect(entry.cards.isEmpty)
    await entry.end(.answered(ref: "dec_1", try sent()))
    await again.value
}

/// Case `bubble-run-stop-retries-remainder` (the Sends' half): Try again on a run that stopped answers its remainder.
@Test @MainActor func tryAgainOnAStoppedRunAnswersItsRemainder() async throws {
    let entry = Entry()
    let sends = sends(entry)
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
    #expect(entry.cards.map(\.ref) == [remainder])
    await entry.end(.answered(ref: remainder, try sent()))
    await again.value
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
    sends.shown(byCards: ["dec_1"])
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
    store.answer = { _ in
        answers.value += 1
        return .idle
    }
    store.commitDraftEdit = { _ in
        edits.value += 1
        return AnswerResult.EditedCard(ref: "dec_2", cardVersion: "0000000000000000")
    }
    outOfReach.value = true
    #expect(await store.answerSend(.typed(card("Hi")), in: page) == .outOfReach)
    #expect(life.typedAsks.withLock { $0 }.isEmpty)
    let submission = DraftEditSubmission(
        session: UUID(), edit: .init(ref: "dec_1", title: "To Ben", matter: nil, kind: .byHand(original: ["Hi"])),
        words: ["Hello"])
    #expect(await store.answerSend(.editThenSend(submission, option: "send"), in: page) == .outOfReach)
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

/// Pick P6: the chat's network down mutes only what touches it. "Don't send" and "Later" still answer while Life is in
/// reach; Send waits; Life out of reach mutes both.
@Test @MainActor func aNetworkDownMutesOnlyTheAnswersThatSend() async throws {
    let life = FakeLife()
    let down = try wireText("life/read_messaging_chat_page.json").replacingOccurrences(
        of: #""state": "ok""#, with: #""state": "down""#)
    life.paged = { _ in down }
    let outOfReach = Flag(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let answered = Box<[AnswerRequest]>([])
    store.answer = { request in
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
    store.answer = { request in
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

/// Case `edit-as-is-answers-returned-ref` (the entry's half): an agent draft he changed is edited once, then Send
/// answers the copy the edit returned.
@Test @MainActor func aChangedAgentDraftAnswersTheCopy() async {
    let life = FakeLife()
    let store = await messaging(life, outOfReach: Flag(false))
    let answered = Box<[AnswerRequest]>([])
    store.answer = { request in
        answered.value.append(request)
        return .idle
    }
    store.commitDraftEdit = { _ in AnswerResult.EditedCard(ref: "dec_2", cardVersion: "0000000000000000") }
    let submission = DraftEditSubmission(
        session: UUID(), edit: .init(ref: "dec_1", title: "To Ben", matter: nil, kind: .byHand(original: ["Hi"])),
        words: ["Hello"])
    _ = await store.answerSend(.editThenSend(submission, option: "send"), in: page)
    #expect(answered.value.map(\.ref) == ["dec_2"])
}

// MARK: The composer's words

/// Regression case `outgoing-translation-exact` (the card's half): in a translated chat the card's `text` is the
/// translation and `translation` his words; one bubble goes as `text`, 2 to 6 as `bubbles`; a picked suggestion names
/// its `sug_…` id; a given-back Send returns his own words before what he typed since.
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
    #expect(one.fromSuggestion == nil)

    var picked = ComposerStore<String>.Slot()
    picked.bubbles = [.init(words: "Parfait"), .init(words: "à 8h alors")]
    (picked.seenUpTo, picked.fromSuggestion) = (msg(2), "sug_1")
    let two = try #require(picked.ownerComposedMessage(into: ben, isTranslated: false, files: [], newest: msg(3)))
    #expect(two.draft.bubbles == ["Parfait", "à 8h alors"])
    #expect(two.draft.text == nil)
    #expect(two.seenUpTo == msg(2))
    #expect(two.fromSuggestion == "sug_1")
    let json = String(decoding: try JSONEncoder().encode(two), as: UTF8.self)
    #expect(json.contains(#""fromSuggestion":"sug_1""#))

    // Editing his words mutes Send until translated again.
    slot.text = "On my way now"
    #expect(slot.ownerComposedMessage(into: ben, isTranslated: true, files: [], newest: nil) == nil)

    var later = ComposerStore<String>.Slot()
    later.text = "Also"
    later.giveBack([one.returned, two.returned], file: \.id)
    #expect(later.bubbles.map(\.words) == ["On my way", "Parfait", "à 8h alors", "Also"])
}

/// Regression case `outgoing-translation-exact` (a Send given back): his own words come back with the translation he
/// reworded and its back-translation, his photo and his reply, so the same Send makes the same draft; a photo alone
/// brings back no empty row.
@Test @MainActor func aGivenBackSendComesBackAsComposed() throws {
    var slot = ComposerStore<String>.Slot()
    slot.bubbles = [
        ComposerBubble(
            words: "On my way", translated: "ไปแล้วนะ", translatedFrom: "On my way", backTranslation: "Going now")
    ]
    slot.bubbles[0].isReworded = true
    slot.target = .reply(msg(2))
    let sent = try #require(slot.ownerComposedMessage(into: ben, isTranslated: true, files: [photo], newest: msg(3)))
    #expect(sent.draft.translation == "Going now")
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
    #expect(state.acts.isEmpty)  // a suggestion loaded is not typing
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

// MARK: The chat's language

@Test func theChatsLanguageIsTheMostCommonOfTheirsElseLifes() {
    let thai = ["สวัสดีครับ วันนี้เป็นอย่างไรบ้าง", "ขอบคุณมากครับ เจอกันพรุ่งนี้"]
    #expect(ChatLanguage.of(theirs: thai + ["Bonjour, comment vas-tu ce matin ?"], languages: ["fr"]) == "th")
    #expect(ChatLanguage.of(theirs: ["ok", "👍"], languages: ["fr"]) == "fr")
    #expect(ChatLanguage.of(theirs: [], languages: nil) == nil)
}

/// Case `language-rule-one-table`: the phone's rule reads the server's table (`memory/languages.ts` reads the same).
@Test func whatIsTranslatedIsTheServersOneTable() throws {
    struct Table: Decodable {
        let ownerLanguages: [String]?
        let cases: [[Case]]
        enum Case: Decodable {
            case language(String), translated(Bool)
            init(from decoder: any Decoder) throws {
                let c = try decoder.singleValueContainer()
                self =
                    if let b = try? c.decode(Bool.self) { .translated(b) } else { .language(try c.decode(String.self)) }
            }
        }
    }
    let tables = try JSONDecoder().decode([Table].self, from: Data(wireText("life/language-rule.json").utf8))
    for table in tables {
        for one in table.cases {
            guard case .language(let language) = one[0], case .translated(let expected) = one[1] else { continue }
            #expect(ChatLanguage.isTranslated(language, owner: table.ownerLanguages) == expected, "\(language)")
        }
    }
}

@Test func suggestionsStepAsideOnceAnythingNewerIsInTheChat() throws {
    let ready = try JSONDecoder.wire.decode(
        QuickSuggestions.self, from: Data(wireText("life/read_quick_suggestions_ready.json").utf8))
    let answered = try #require(ready.forMessage)
    let newer = try #require(MessageRef("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/4"))
    #expect(ready.isShown(newest: answered, isMine: false))
    // His draft went, or he wrote from another device: the chip would repeat it.
    #expect(!ready.isShown(newest: newer, isMine: true))
    // Ben wrote again: they answer an older message.
    #expect(!ready.isShown(newest: newer, isMine: false))
}

// MARK: New answers, from B's fixtures

@Test func everyNewAnswerDecodes() throws {
    func decoded<V: Decodable>(_ type: V.Type, _ name: String) throws -> V {
        try JSONDecoder.wire.decode(type, from: Data(wireText("life/\(name).json").utf8))
    }
    let ready = try decoded(QuickSuggestions.self, "read_quick_suggestions_ready")
    #expect(ready.state == .ready)
    #expect(ready.suggestions.first?.id == "sug_c27e8d7c817597e2a06d92ace7754775_0")
    #expect(ready.suggestions.first?.bubbles == ["Parfait", "à 8h alors"])
    #expect(ready.forMessage == MessageRef("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3"))
    #expect(try decoded(QuickSuggestions.self, "read_quick_suggestions_none").why == "No reply needed")
    #expect(try decoded(QuickSuggestions.self, "read_quick_suggestions_gone").state == .gone)
    #expect(try decoded(TranslatedText.self, "adapt_message_to_chat_language").text == "ส่งให้แล้วนะครับ")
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
