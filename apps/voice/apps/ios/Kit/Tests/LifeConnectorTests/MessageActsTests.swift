import Foundation
import Synchronization
import Testing

@testable import LifeConnector

// A long-pressed message's acts (§10.5, §5.5): which the menu offers, and what each asks, with a fake Life.

private let ben = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")
private let cleo = ChatRef(source: "telegram", key: "4400000002")
private let sentAt = Date(timeIntervalSince1970: 1_796_000_000)

/// The fixture's page: Ben's sticker (3), his photo with words (2), his own "Dinner on friday?" (1), his voice note (0).
private func fixturePage() throws -> ChatPage { try ChatPage.parsed(wireText("life/read_chat_page.json")) }

private func message(_ n: Int) throws -> ChatMessage {
    try #require(try fixturePage().messages.first { $0.id.description.hasSuffix("/\(n)") })
}

private func takes(edit: ChatTakes.Window? = nil, unsend: ChatTakes.Window? = nil, reply: Bool = true) -> ChatTakes {
    ChatTakes(file: true, mentions: false, reaction: .any, reply: reply, typing: false, edit: edit, unsend: unsend)
}

/// A value a test changes, read from any closure.
private final class Box<T>: @unchecked Sendable {
    var value: T
    init(_ value: T) { self.value = value }
}

@MainActor private func messaging(_ life: FakeLife, outOfReach: Box<Bool> = Box(false)) async -> MessagingStore {
    let store = MessagingStore(api: life, generation: PairingGeneration(), now: { Date(timeIntervalSince1970: 0) })
    store.isOutOfReach = { outOfReach.value }
    await store.page(.chat(ben)).open()
    return store
}

/// Which menu items show, by `takes`, `fromMe` and age: Reply where the chat takes replies; Edit and Unsend only on
/// his own message inside each window (Edit also within its count); Forward when its words or files are all here;
/// Translate on theirs, in a language he reads translated.
@Test func theMenuOffersWhatTheChatTakesNow() throws {
    let mine = try message(1)
    let theirs = try message(2)
    let window = takes(edit: .init(maxAgeS: 900, maxCount: 5), unsend: .init(maxAgeS: 120))
    let now = mine.at.addingTimeInterval(60)
    #expect(mine.acts(takes: window, isTranslated: false, now: now) == [.reply, .edit, .unsend(window: 120), .forward])
    // Past Unsend's two minutes, inside Edit's fifteen.
    #expect(mine.acts(takes: window, isTranslated: false, now: now.addingTimeInterval(120)) == [.reply, .edit, .forward])
    // Past both; a chat that takes no replies; a merged page (no takes).
    #expect(mine.acts(takes: takes(reply: false), isTranslated: false, now: now) == [.forward])
    #expect(mine.acts(takes: nil, isTranslated: true, now: now) == [.forward])
    // Theirs: never Edit or Unsend; Translate only when translated for him.
    #expect(theirs.acts(takes: window, isTranslated: true, now: now) == [.reply, .forward, .translate])
    #expect(theirs.acts(takes: window, isTranslated: false, now: now) == [.reply, .forward])
    // Unsend with no limit.
    #expect(mine.acts(takes: takes(unsend: .init(maxAgeS: nil)), isTranslated: false, now: .distantFuture).contains(.unsend(window: nil)))
}

/// Regression case `reaction-card-silent-two-calls`: a pick asks one typed card (a `reaction` on the message, in the
/// message's own chat, even on a merged page sending through another network), then answers it once, never through
/// the page's held Sends; a tap on his own reaction takes it back with `act_in_chat {unreact, key}`.
@Test @MainActor func aReactionIsOneTypedCardAnsweredAtOnce() async throws {
    let life = FakeLife()
    let store = await messaging(life)
    let answered = Box<[AnswerRequest]>([])
    store.answer = { request in
        answered.value.append(request)
        return .idle
    }
    let photo = try message(2)
    await store.page(.person("person:ben")).open()
    let end = await store.react("❤️", on: photo, in: .person("person:ben"))
    let card = try #require(life.typedAsks.withLock { $0 }.only)
    #expect(card.draft.reaction == "❤️")
    #expect(card.draft.onMessage == photo.id.description)
    #expect(card.chat == ben)
    #expect(card.draft.text == nil && card.draft.bubbles == nil && card.seenUpTo == nil)
    #expect(answered.value == [AnswerRequest(ref: "dec_000000000001", options: [TypedCard.send])])
    guard case .answered(let ref, _) = end else {
        Issue.record("\(end)")
        return
    }
    #expect(ref == "dec_000000000001")
    #expect(store.sends(.chat(ben)).outgoing.isEmpty)

    #expect(await store.act(.unreact("❤️", on: photo)) == .done)
    let act = try #require(life.chatActs.withLock { $0 }.only)
    #expect(act == ChatAct(chat: ben, act: .unreact, message: photo.id, key: "❤️"))
}

/// Regression case `unsend-needs-confirmation` (Kit's half; the app asks `act` only after the `.confirm` naming the
/// window): the act always says `confirmed: true`, Life's refusal comes back in its words, and out of reach nothing
/// is asked.
@Test @MainActor func anUnsendSaysItWasConfirmedAndShowsLifesRefusal() async throws {
    let life = FakeLife()
    let outOfReach = Box(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let mine = try message(1)
    life.actAnswer = { _ in try wireText("life/act_in_chat_refused.json") }
    #expect(
        await store.act(.unsend(mine))
            == .notDone("Not deleted: this chat allows unsending for 2 minutes after it was sent."))
    #expect(life.chatActs.withLock { $0 }.only == ChatAct(chat: ben, act: .unsend, message: mine.id, confirmed: true))
    life.actAnswer = { _ in try wireText("life/act_in_chat_unsure.json") }
    if case .unsure = await store.act(.unsend(mine)) {} else { Issue.record("not unsure") }
    outOfReach.value = true
    #expect(await store.act(.unsend(mine)) == .outOfReach)
    #expect(life.chatActs.withLock { $0 }.count == 2)
}

/// Regression case `edit-own-message-typed`: Edit fills his composer with the message's words; Send asks a typed card
/// with `replacesMessage` and `text` alone, into the message's own chat (on a merged page too); an edit takes one
/// bubble and no files; a Send given back returns to editing the same message.
@Test func editingHisMessageAsksOneReplacingCard() throws {
    var slot = ComposerStore<String>.Slot()
    slot.target = .editMessage(MessageRef("msg:telegram|telegram:4400000002/7")!, cleo)
    slot.text = "Dinner on Saturday?"
    let card = try #require(slot.typedCard(into: ben, isTranslated: false, files: [], newest: nil))
    #expect(card.draft.replacesMessage == "msg:telegram|telegram:4400000002/7")
    #expect(card.draft.text == "Dinner on Saturday?")
    #expect(card.chat == cleo)
    #expect(card.draft.onMessage == nil && card.draft.bubbles == nil && card.draft.files == nil)
    #expect(card.returned.target == slot.target)
    #expect(card.returned.bubbles.map(\.words) == ["Dinner on Saturday?"])
    #expect(slot.typedCard(into: ben, isTranslated: false, files: [ThreadFile(id: "up_1", name: "a", type: "b")], newest: nil) == nil)
    slot.bubbles.insert(ComposerBubble(words: "Hi"), at: 0)
    #expect(slot.typedCard(into: ben, isTranslated: false, files: [], newest: nil) == nil)
}

/// Regression case `forward-sent-as-previewed` (Kit's half): the digest is the Mac's `forwardDigestOf` over the words
/// and each file's bytes (the same value, checked against the server's function); Send asks a typed card with
/// `forwards: {message, digest}` into the picked chat, seen up to the newest the preview read there, and answers it;
/// Life's refusal ("changed since you previewed it") asks nothing more; out of reach, nothing is read or asked.
@Test @MainActor func aForwardGoesAsPreviewed() async throws {
    // `forwardDigestOf("Boat \"leaves\" at 7\n/ à bientôt 🙂\u0001", [sha256("photo bytes")])` on the Mac.
    #expect(
        ForwardDigest.of(text: "Boat \"leaves\" at 7\n/ à bientôt 🙂\u{01}", files: [Data("photo bytes".utf8)])
            == "fd2d66433354b7a3ea85aaa4b238e41de7b2b0bd408e729862335be6d9f822e6")
    #expect(ForwardDigest.of(text: "\u{FFFC} ", files: []) == "055539df4a0b804c58caf46c0cd2941af10d64c1395ddd8e50b5f55d945841e6")

    let life = FakeLife()
    let outOfReach = Box(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let answered = Box<[AnswerRequest]>([])
    store.answer = { request in
        answered.value.append(request)
        return .idle
    }
    let photo = try message(2)
    let read = try #require(await store.newestMessage(in: ben))
    let newest = try #require(try read.get())
    let end = await store.forward(photo, into: ben, seenUpTo: newest.id)
    let card = try #require(life.typedAsks.withLock { $0 }.only)
    #expect(card.draft.forwards == .init(message: photo.id.description, digest: ForwardDigest.of(text: photo.text, files: [Data()])))
    #expect(card.chat == ben && card.seenUpTo == newest.id)
    #expect(card.draft.text == nil && card.draft.files == nil)
    #expect(answered.value.map(\.ref) == ["dec_000000000001"])
    guard case .answered = end else {
        Issue.record("\(end)")
        return
    }

    life.typedAnswer = { _ in throw MCPError.refused("Not asked: that message changed since you previewed it.") }
    #expect(
        await store.forward(photo, into: ben, seenUpTo: newest.id)
            == .notAsked("Not asked: that message changed since you previewed it."))
    #expect(answered.value.count == 1)

    outOfReach.value = true
    let reads = life.chatFileReads.withLock { $0 }
    #expect(await store.forward(photo, into: ben, seenUpTo: newest.id) == .outOfReach)
    #expect(life.chatFileReads.withLock { $0 } == reads)
    #expect(life.typedAsks.withLock { $0 }.count == 2)
}

/// A voice note's timings come from `read_voice_note_words`; none out of reach.
@Test @MainActor func aVoiceNotesWordsAreReadOnPlay() async throws {
    let life = FakeLife()
    let outOfReach = Box(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let note = try message(0)
    #expect(note.voice?.transcript == "On arrive dans 10 minutes")
    #expect(await store.voiceNoteWords(of: note.id) == [[0, 420, 7], [430, 910, 4]])
    outOfReach.value = true
    #expect(await store.voiceNoteWords(of: note.id) == nil)
}

extension Array {
    fileprivate var only: Element? { count == 1 ? first : nil }
}
