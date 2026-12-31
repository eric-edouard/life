@testable import LifeMessaging
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing

private let mira = ChatPageTarget.chat(ChatRef(source: "whatsapp", key: "mira"))
private let ben = ChatPageTarget.person("person:ben")
private typealias Store = ComposerStore<String>

/// Regression case `composer-words-per-owner` (Kit half, chat slots): two chats' words, bubbles, attachments and reply
/// targets stay apart across switches, a popped page and a sheet (each only reads its slot again); a slot is dropped
/// once empty, and every slot on a pairing change.
@MainActor @Test func eachChatKeepsItsOwnComposer() throws {
    let store = Store()
    let reply = try #require(MessageRef("msg:whatsapp|whatsapp:mira/1"))
    store[mira].text = "See you"
    store[mira].attachments = ["photo-1"]
    store[mira].target = .reply(reply)
    store[ben].bubbles = [.init(words: "Running late"), .init(words: "Sorry")]
    // Switching chats, popping and pushing a page, a sheet over it: each field reads its own slot again.
    #expect(store[mira].text == "See you" && store[mira].attachments == ["photo-1"])
    #expect(store[mira].target == .reply(reply) && store[mira].rows.isEmpty)
    // The field's own words are the last bubble; the ones before it are rows above it.
    #expect(store[ben].rows == ["Running late"] && store[ben].text == "Sorry")
    // A late upload ends after he left Mira's page: it lands in her slot only.
    store[mira].attachments.append("file-2")
    #expect(store[mira].attachments == ["photo-1", "file-2"] && store[ben].attachments.isEmpty)

    store[ben].bubbles = []
    store[ben].seenUpTo = reply
    #expect(store.chats == [mira])
    store.startOver()
    #expect(store.chats.isEmpty && store[mira].text.isEmpty)
}

/// Regression case `outgoing-translation-exact` (pure half): exactly what his review showed is what goes, with his words
/// as `translation`. Nothing goes before a message is translated, nor after his words changed since; each on its own.
@Test func whatGoesIsExactlyWhatIsShown() {
    typealias Row = ComposerBubble
    var slot = Store.Slot()
    slot.bubbles = [Row(words: "On my way"), Row(words: "  ")]
    #expect(slot.outgoing(isTranslated: false) == [.init(text: "On my way", translation: nil)])
    #expect(slot.outgoing(isTranslated: true) == nil)

    let done = Row(
        words: "On my way", translated: "Je suis en route", translatedFrom: "On my way",
        backTranslation: "I am on the way")
    slot.bubbles = [done, Row(words: "See you soon!", translated: "À bientôt", translatedFrom: "See you soon")]
    #expect(slot.outgoing(isTranslated: true) == nil)
    // Until then its draft shows what he wrote, never an older translation.
    #expect(slot.bubbles[1].shown(isTranslated: true) == .init(text: "See you soon!", translation: nil))

    slot.bubbles = [done]
    #expect(slot.outgoing(isTranslated: true) == [.init(text: "Je suis en route", translation: "On my way")])
}

/// Regression case `typed-in-chat-language-goes-as-typed`: French typed in a French chat goes as typed, with no
/// translation line; and an owner who speaks English and French is never asked to review a translation in a French chat.
@Test func wordsAlreadyInTheChatsLanguageGoAsTyped() {
    var slot = Store.Slot()
    slot.bubbles = [
        ComposerBubble(words: "Super, à vendredi", translated: "Super, à vendredi", translatedFrom: "Super, à vendredi")
    ]
    #expect(slot.outgoing(isTranslated: true) == [.init(text: "Super, à vendredi", translation: nil)])
    #expect(!ChatLanguage.isTranslated("fr", owner: ["en", "fr"]))
    #expect(ChatLanguage.isTranslated("fr", owner: ["en"]))
    #expect(ChatLanguage.isSame("fr-FR", "fr") && !ChatLanguage.isSame("en", "fr"))
}

/// `AskField` clears his words and attachments on an owner change unless it is a loading overlay resolving on the same
/// presentation, and drops a late upload on the same rule; Send stays muted until the overlay resolves.
@Test func aLoadingOverlayOwnerKeepsWordsOnlyWhenItResolves() {
    let one = UUID()
    let two = UUID()
    // A loading .ask clears on change to another presentation, keeps words when resolving on its own.
    #expect(ComposerOwner.ask(one, ref: nil).resolvedInto(.ask(one, ref: "obs_1")))
    #expect(!ComposerOwner.ask(one, ref: nil).resolvedInto(.ask(two, ref: "obs_1")))
    #expect(!ComposerOwner.ask(one, ref: "obs_1").resolvedInto(.ask(one, ref: "obs_2")))
    #expect(!ComposerOwner.ask(one, ref: nil).resolvedInto(.thread))
    #expect(ComposerOwner.matter(one, resolved: false).resolvedInto(.matter(one, resolved: true)))
    #expect(!ComposerOwner.matter(one, resolved: true).resolvedInto(.matter(one, resolved: false)))
    #expect(ComposerOwner.profile(one, resolved: false).resolvedInto(.profile(one, resolved: true)))
    #expect(!ComposerOwner.profile(one, resolved: false).resolvedInto(.profile(two, resolved: true)))
    #expect(!ComposerOwner.matter(one, resolved: false).resolvedInto(.profile(one, resolved: true)))
    // A chat never resolves into or out of anything.
    #expect(!ComposerOwner.chat(mira).resolvedInto(.chat(mira)))
    #expect(!ComposerOwner.chat(mira).resolvedInto(.chat(ben)))
    #expect(!ComposerOwner.ask(one, ref: nil).resolvedInto(.chat(mira)))
    #expect(!ComposerOwner.chat(mira).resolvedInto(.ask(one, ref: "obs_1")))

    // Send: muted while an overlay loads; a chat can always send.
    #expect(!ComposerOwner.ask(one, ref: nil).canSend)
    #expect(!ComposerOwner.matter(one, resolved: false).canSend)
    #expect(!ComposerOwner.profile(one, resolved: false).canSend)
    #expect(ComposerOwner.ask(one, ref: "obs_1").canSend)
    #expect(ComposerOwner.voices(one).canSend)
    #expect(ComposerOwner.matter(one, resolved: true).canSend && ComposerOwner.profile(one, resolved: true).canSend)
    #expect(ComposerOwner.chat(mira).canSend && ComposerOwner.chat(ben).canSend && ComposerOwner.thread.canSend)
}

/// R3: Navigating Matter -> main carries words and active dictation forward while disarming any pending auto-send;
/// reverse navigation (main -> Matter), other overlays and recipient-specific chats never carry across.
@Test func matterToMainContinuesComposerAndDisarmsSendWhileReverseAndChatsIsolate() {
    let one = UUID()
    let two = UUID()

    // Matter -> main continues composer and disarms pending auto-send.
    #expect(ComposerOwner.matter(one, resolved: true).continuesComposer(into: .thread))
    #expect(ComposerOwner.matter(one, resolved: false).continuesComposer(into: .thread))
    #expect(ComposerOwner.matter(one, resolved: true).disarmsPendingSend(into: .thread))
    #expect(ComposerOwner.matter(one, resolved: false).disarmsPendingSend(into: .thread))

    // Loading -> resolved on same presentation continues without disarming send.
    #expect(ComposerOwner.matter(one, resolved: false).continuesComposer(into: .matter(one, resolved: true)))
    #expect(!ComposerOwner.matter(one, resolved: false).disarmsPendingSend(into: .matter(one, resolved: true)))
    #expect(ComposerOwner.ask(one, ref: nil).continuesComposer(into: .ask(one, ref: "obs_1")))
    #expect(!ComposerOwner.ask(one, ref: nil).disarmsPendingSend(into: .ask(one, ref: "obs_1")))
    #expect(ComposerOwner.thread.continuesComposer(into: .thread))
    #expect(!ComposerOwner.thread.disarmsPendingSend(into: .thread))

    // Reverse navigation (main -> Matter) and Matter -> other Matter reset.
    #expect(!ComposerOwner.thread.continuesComposer(into: .matter(one, resolved: false)))
    #expect(!ComposerOwner.thread.continuesComposer(into: .matter(one, resolved: true)))
    #expect(!ComposerOwner.matter(one, resolved: true).continuesComposer(into: .matter(two, resolved: true)))

    // Other overlays and recipient-specific chats stay isolated.
    #expect(!ComposerOwner.ask(one, ref: "obs_1").continuesComposer(into: .thread))
    #expect(!ComposerOwner.profile(one, resolved: true).continuesComposer(into: .thread))
    #expect(!ComposerOwner.naming("n1").continuesComposer(into: .thread))
    #expect(!ComposerOwner.chat(mira).continuesComposer(into: .thread))
    #expect(!ComposerOwner.thread.continuesComposer(into: .chat(mira)))
    #expect(!ComposerOwner.chat(mira).continuesComposer(into: .chat(ben)))
    #expect(!ComposerOwner.chat(mira).continuesComposer(into: .matter(one, resolved: true)))
}

/// Superseded work and a pairing reset cannot restore an old translation or write over newly typed words.
@Test @MainActor func aTranslationNeverLandsOnNewerWordsOrAnotherPairing() async throws {
    let store = Store()
    let old = Held<TranslatedText>()
    let held: @MainActor (String) async -> Result<TranslatedText, MCPError> = { _ in
        do { return .success(try await old.wait()) } catch { return .failure(.cancelled) }
    }
    store[mira].text = "Please send the note"
    let first = Task { await store.translate(in: mira, into: "de", using: held) }
    try await until { old.waiting == 1 }
    store[mira].text = "The newer note is ready"
    #expect(await store.translate(in: mira, into: "de") { _ in says("Die neue Notiz ist fertig") } == nil)
    old.give(.success(TranslatedText(text: "Alte Notiz", back: "Old note")))
    #expect(await first.value == nil)
    #expect(store[mira].bubbles.first?.translated == "Die neue Notiz ist fertig")

    store[mira].text = "One more thing about the note"
    let second = Task { await store.translate(in: mira, into: "de", using: held) }
    try await until { old.waiting == 1 }
    store.startOver()
    store[mira].text = "Another pairing’s words"
    old.give(.success(TranslatedText(text: "Alte Notiz", back: "Old note")))
    _ = await second.value
    #expect(store[mira].bubbles.map(\.words) == ["Another pairing’s words"])
    #expect(store[mira].bubbles.first?.translated == nil)
}

/// A translation is asked for once: a second look opens on the kept one. A failure says why, keeps his words, and with
/// the switch off they go as typed.
@Test @MainActor func aReviewKeepsItsTranslationAndAFailureKeepsHisWords() async throws {
    let store = Store()
    let chat = ChatRef(source: "whatsapp", key: "mira")
    store[mira].text = "See you at 10"
    #expect(await store.translate(in: mira, into: "th") { _ in .failure(.unreachable) } == .unreachable)
    #expect(store[mira].bubbles.map(\.translated) == [nil])
    let typed = try #require(
        store[mira].ownerComposedMessage(into: chat, isTranslated: false, files: [], newest: nil))
    #expect(typed.words == ["See you at 10"])

    var asked = 0
    for _ in 1...2 {
        _ = await store.translate(in: mira, into: "th") { _ in
            asked += 1
            return says("เจอกันสิบโมง", back: "See you at ten", differs: "Thai doesn’t say morning or evening.")
        }
    }
    #expect(asked == 1)
    let bubble = try #require(store[mira].bubbles.first)
    #expect(bubble.backTranslation == "See you at ten" && bubble.differs == "Thai doesn’t say morning or evening.")
}

/// Regression case `typed-in-chat-language-goes-as-typed`: nothing to translate never waits on a model nor a review.
@Test @MainActor func wordsWithNothingToTranslateNeverAskForOne() async {
    #expect(ChatLanguage.isWritten("👍", in: "th") && ChatLanguage.isWritten("10:30", in: "th"))
    #expect(ChatLanguage.isWritten("พรุ่งนี้เจอกันสิบโมงนะ", in: "th"))
    #expect(!ChatLanguage.isWritten("See you tomorrow at ten", in: "th"))
    let store = Store()
    store[mira].text = "👍"
    #expect(await store.translate(in: mira, into: "th") { _ in .failure(.unreachable) } == nil)
    #expect(store[mira].outgoing(isTranslated: true) == [.init(text: "👍", translation: nil)])
}

private func says(_ text: String, back: String = "", differs: String? = nil) -> Result<TranslatedText, MCPError> {
    .success(TranslatedText(text: text, back: back, differs: differs))
}

/// Regression: two bubbles with the same words both translate, so Send is not muted for good.
@Test @MainActor func twoBubblesWithTheSameWordsBothTranslate() async throws {
    let store = Store()
    let chat = ChatRef(source: "whatsapp", key: "mira")
    store[mira].bubbles = [.init(words: "See you at 10"), .init(words: "See you at 10")]
    #expect(await store.translate(in: mira, into: "th") { _ in says("เจอกันสิบโมง") } == nil)
    #expect(store[mira].bubbles.map(\.translatedFrom) == ["See you at 10", "See you at 10"])
    let card: OwnerComposedMessage = try #require(
        store[mira].ownerComposedMessage(into: chat, isTranslated: true, files: [], newest: nil))
    #expect(card.words == ["เจอกันสิบโมง", "เจอกันสิบโมง"])
}

/// Regression case `dictated-send-same-message`: Send pressed on a dictation stands for what he saw then. A Send given
/// back meanwhile, another network, reply or file, and the words wait for his next Send.
@MainActor @Test func aDictatedSendStandsForWhatHeSawOnly() throws {
    let (whatsapp, iMessage) = (ChatRef(source: "whatsapp", key: "mira"), ChatRef(source: "imessage", key: "mira"))
    let slot = Store.Slot()
    let stake = slot.sendStake(into: whatsapp, files: [])
    #expect(slot.sendStake(into: whatsapp, files: []) == stake)
    #expect(slot.sendStake(into: iMessage, files: []) != stake)
    #expect(slot.sendStake(into: whatsapp, files: ["photo-1"]) != stake)
    var givenBack = slot
    givenBack.bubbles = [ComposerBubble(words: "The one before")]
    #expect(givenBack.sendStake(into: whatsapp, files: []) != stake)
    var reply = slot
    reply.target = .reply(try #require(MessageRef("msg:whatsapp|whatsapp:mira/1")))
    #expect(reply.sendStake(into: whatsapp, files: []) != stake)
}
