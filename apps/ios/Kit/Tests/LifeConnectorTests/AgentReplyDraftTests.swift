import LifeActions
@testable import LifeMessaging
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

// One agent request across Home and Messaging, including copy-only and legacy drafts.

private let kBen: ChatRef = .init(source: "whatsapp", key: "33600000001@s.whatsapp.net")
private let kBenPage: ChatPageTarget = .chat(kBen)

@Test internal func handEditSubmissionIgnoresWhitespaceOnlyDifference() {
    let edit: DraftEdit = .init(
        ref: "dec_1", title: "Ben", matter: nil, kind: .byHand(original: ["See you at 8"]),
        cardVersion: "0123456789abcdef")
    let whitespaceOnly: DraftEditSubmission = .init(session: UUID(), edit: edit, words: ["  See you at 8  "])
    #expect(whitespaceOnly.isComplete)
    #expect(!whitespaceOnly.hasHandEditChanges)

    let realChange: DraftEditSubmission = .init(session: UUID(), edit: edit, words: ["See you at 9"])
    #expect(realChange.isComplete)
    #expect(realChange.hasHandEditChanges)

    let multiEdit: DraftEdit = .init(
        ref: "dec_2", title: "Ben", matter: nil, kind: .byHand(original: ["Hi", "See you at 8"]),
        cardVersion: "0123456789abcdef")
    let emptied: DraftEditSubmission = .init(
        session: UUID(), edit: multiEdit, words: ["   ", "See you at 8"])
    #expect(!emptied.isComplete)
}

@Test internal func draftReplyAskShowsWhenNoDraftWhoeverWroteLast() throws {
    let page: ChatPage = try JSONDecoder.wire.decode(
        ChatPage.self, from: Data(wireText("life/read_messaging_chat_page.json").utf8))
    let theirs: ChatMessage = try #require(page.messages.first { !$0.fromMe })
    let mineCandidate: ChatMessage? = page.messages.first(where: \.fromMe)
    let mine: ChatMessage = try #require(mineCandidate)

    #expect(
        DraftReplyAsk.chatRef(target: kBenPage, newest: theirs, hasLater: false, hasDraft: false, hasOutgoing: false)
            == kBen)
    #expect(
        DraftReplyAsk.chatRef(
            target: .person("person:ben"), newest: theirs, hasLater: false, hasDraft: false, hasOutgoing: false)
            == theirs.chat)
    #expect(
        DraftReplyAsk.chatRef(target: kBenPage, newest: mine, hasLater: false, hasDraft: false, hasOutgoing: false)
            == kBen)
    #expect(
        DraftReplyAsk.chatRef(target: kBenPage, newest: nil, hasLater: false, hasDraft: false, hasOutgoing: false)
            == nil)
    #expect(
        DraftReplyAsk.chatRef(target: kBenPage, newest: theirs, hasLater: false, hasDraft: true, hasOutgoing: false)
            == nil)
    #expect(
        DraftReplyAsk.chatRef(target: kBenPage, newest: theirs, hasLater: true, hasDraft: false, hasOutgoing: false)
            == nil)
    #expect(
        DraftReplyAsk.chatRef(target: kBenPage, newest: theirs, hasLater: false, hasDraft: false, hasOutgoing: true)
            == nil)
}

@Test @MainActor internal func draftReplyAskSendsOrdinaryAskLifeWithMessagingScreenAndChatRef() async throws {
    let life: FakeLife = .init()
    let thread: LifeThread = .init(api: life)
    let id: UUID = try #require(thread.ask(DraftReplyAsk.words, screen: DraftReplyAsk.screen(for: kBen)))
    try await until { !life.askedRequests.withLock { $0 }.isEmpty }
    let sent: MainSessionRequest = try #require(life.askedRequests.withLock { $0.first })
    #expect(sent.words == "Draft a reply")
    #expect(sent.screen == MainSessionScreen(open: kBen.description, tab: "messaging"))
    #expect(sent.tap == nil)
    #expect(sent.matter == nil)
    #expect(thread.entries.contains { $0.id == id && $0.words == "Draft a reply" })
}

@Test @MainActor internal func answerDraftFencesDoubleTap() async throws {
    let calls: Mutex<Int> = .init(0)
    let gate: Held<ChatAnswerEnd> = .init()
    let sends: ChatSends = .init(
        now: { Date(timeIntervalSince1970: 0) }, newest: { _ in nil },
        answerSend: { _, _, _ in
            calls.withLock { $0 += 1 }
            return (try? await gate.wait()) ?? .outOfReach
        })
    let skipReq: AnswerRequest = .init(ref: "dec_a", options: ["skip"], cardVersion: "0123456789abcdef")
    let first: Task<ChatAnswerEnd, Never> = Task { await sends.answerDraft(.sendsNothing(skipReq), ref: "dec_a") }
    try await until { gate.waiting == 1 }
    #expect(sends.answeringDrafts == ["dec_a"])
    #expect(sends.hasUnfinishedWork)

    let second: ChatAnswerEnd = await sends.answerDraft(.sendsNothing(skipReq), ref: "dec_a")
    #expect(second == .answered(ref: "dec_a", .anotherAnswerRunning))
    #expect(calls.withLock { $0 } == 1)

    gate.give(.success(.answered(ref: "dec_a", .idle)))
    _ = await first.value
    #expect(sends.answeringDrafts.isEmpty)
    #expect(!sends.hasUnfinishedWork)

}

@Test @MainActor internal func refreshAfterDraftAnswer() async throws {
    let life: FakeLife = .init()
    let hasDraft: Mutex<Bool> = .init(true)
    let downWithDraft: String = try wireText("life/read_messaging_chat_page_draft.json").replacingOccurrences(
        of: #""state": "unknown""#, with: #""state": "down""#)
    let downWithoutDraft: String = try wireText("life/read_messaging_chat_page.json").replacingOccurrences(
        of: #""state": "unknown""#, with: #""state": "down""#)
    life.paged = { _ in hasDraft.withLock { $0 } ? downWithDraft : downWithoutDraft }

    let store: MessagingStore = messaging(life)
    let isOut: Mutex<Bool> = .init(false)
    store.isOutOfReach = { isOut.withLock { $0 } }
    let answered: Mutex<[AnswerRequest]> = .init([])
    store.answer = { request, _ in
        answered.withLock { $0.append(request) }
        hasDraft.withLock { $0 = false }
        return .idle
    }
    let edited: Mutex<[DraftEditSubmission]> = .init([])
    store.commitDraftEdit = { submission, _ in
        edited.withLock { $0.append(submission) }
        return AnswerResult.EditedCard(ref: "dec_copy_2", cardVersion: "fedcba9876543210")
    }

    let page: ChatPageStore = store.page(kBenPage)
    await page.open()
    let delivered: ChatPage.DraftCard = try #require(page.drafts.first)

    let skip: AnswerRequest = .init(
        ref: delivered.requestForOwner, options: ["skip"], cardVersion: delivered.cardVersion)
    let skipEnd: ChatAnswerEnd = await store.answerSend(.sendsNothing(skip), in: kBenPage)
    #expect(skipEnd == .answered(ref: delivered.requestForOwner, .idle))
    #expect(page.drafts.isEmpty)
    #expect(life.listAsks.withLock { $0.count } == 1)

    hasDraft.withLock { $0 = true }
    await page.open()
    let later: AnswerRequest = .later(delivered.requestForOwner)
    let laterEnd: ChatAnswerEnd = await store.answerSend(.sendsNothing(later), in: kBenPage)
    #expect(laterEnd == .answered(ref: delivered.requestForOwner, .idle))
    #expect(later.cardVersion == nil)
    #expect(page.drafts.isEmpty)

    let submission: DraftEditSubmission = .init(
        session: UUID(),
        edit: .init(
            ref: delivered.requestForOwner, title: "Ben", matter: delivered.matter,
            kind: .byHand(original: delivered.draft?.bubbleWords ?? []), cardVersion: delivered.cardVersion),
        words: ["Updated wording"])
    let editEnd: ChatAnswerEnd = await store.answerSend(.editOnly(submission), in: kBenPage)
    #expect(editEnd == .answered(ref: "dec_copy_2", .idle))
    #expect(edited.withLock { $0.count } == 1)
    #expect(answered.withLock { $0 } == [skip, later])

    isOut.withLock { $0 = true }
    #expect(await store.answerSend(.editOnly(submission), in: kBenPage) == .outOfReach)
}

@Test(arguments: [
    #"{"ref":"dec_1","kind":"agent question","changed":{"answer":"later","until":"2026-12-18"}}"#,
    #"{"ref":"dec_1","kind":"agent question","changed":{"answer":"later"}}"#,
    #"{"ref":"dec_1","kind":"later","changed":{"answer":"later","state":"open"}}"#,
    #"{"ref":"dec_1","kind":"agent question","changed":{"state":"open"}}"#,
])
internal func reopenedDraftAfterLaterOrUndo(_ json: String) throws {
    let result: AnswerResult = try JSONDecoder.wire.decode(AnswerResult.self, from: Data(json.utf8))
    var book: ActionBook<String> = .init()
    let began: Bool = book.begin(result.ref)
    let applied: Bool = book.apply(.succeeded(.answered(result)), to: result.ref, begunIn: 0)
    #expect(began && applied)
    let retained: ActionState<ActionProof> = try #require(book[result.ref])
    #expect(DraftBarState.of(action: retained, tapped: nil, send: "send", isRedrafting: false) == .open(failure: nil))
}
