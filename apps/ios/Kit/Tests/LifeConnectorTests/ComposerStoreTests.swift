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

/// Regression case `outgoing-translation-exact` (pure half): exactly what is shown is what goes. Send is muted while a
/// bubble translates or after his words changed since its translation; an edited translation goes exactly, with its
/// back-translation as `translation`; each bubble on its own.
@Test func whatGoesIsExactlyWhatIsShown() {
    typealias Row = ComposerBubble
    var slot = Store.Slot()
    slot.bubbles = [Row(words: "On my way"), Row(words: "  ")]
    #expect(slot.outgoing(isTranslated: false) == [.init(text: "On my way", translation: nil)])

    let done = Row(words: "On my way", translated: "Je suis en route", translatedFrom: "On my way")
    slot.bubbles = [done, Row(words: "See you soon", isTranslating: true)]
    #expect(slot.outgoing(isTranslated: true) == nil)

    // His words changed since: muted until translated again.
    slot.bubbles = [done, Row(words: "See you soon!", translated: "À bientôt", translatedFrom: "See you soon")]
    #expect(slot.outgoing(isTranslated: true) == nil)

    // He edited a translation: muted until its back-translation is made; then it goes exactly, with it as
    // `translation`, the other bubble untouched.
    var reworded = Row(words: "See you soon", translated: "À tout à l'heure", translatedFrom: "See you soon")
    reworded.isReworded = true
    slot.bubbles = [done, reworded]
    #expect(slot.outgoing(isTranslated: true) == nil)
    let edited = Row(
        words: "See you soon", translated: "À tout à l'heure", translatedFrom: "See you soon",
        backTranslation: "See you in a bit")
    slot.bubbles = [done, edited]
    #expect(
        slot.outgoing(isTranslated: true) == [
            .init(text: "Je suis en route", translation: "On my way"),
            .init(text: "À tout à l'heure", translation: "See you in a bit"),
        ])
}

/// Regression case `typed-in-chat-language-goes-as-typed`: French typed in a French chat goes as typed, with no
/// translation line; and an owner who speaks English and French gets no translation row in a French chat.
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

/// Superseded work and a pairing reset cannot restore an old translation or overwrite newly typed words.
@Test @MainActor func composerTranslationAndRewordingRespectTheirSlotGeneration() async throws {
    let store = Store(sleep: { _ in })
    let old = Held<String>()
    store[mira].text = "Please send the note"
    let first = Task { await store.translate(in: mira, into: "de", his: "en") { _, _, _ in try await old.wait() } }
    try await until { old.waiting == 1 }
    store[mira].text = "The newer note is ready"
    _ = await store.translate(in: mira, into: "de", his: "en") { _, _, _ in "Neue Nachricht" }
    old.give(.success("Old translation"))
    _ = await first.value
    #expect(store[mira].bubbles.first?.translated == "Neue Nachricht")
    let held = Held<Result<String, MCPError>>()
    let wording = Task { await store.betterWording(in: mira) { _ in (try? await held.wait()) ?? .failure(.cancelled) } }
    try await until { held.waiting == 1 }
    store.startOver()
    store[mira].text = "Another pairing’s words"
    held.give(.success(.success("Old wording")))
    _ = await wording.value
    #expect(store[mira].text == "Another pairing’s words")
    #expect(store[mira].bubbles.first?.translated == nil && store.rewording.isEmpty)
}

/// Regression: a failed "Better wording" call preserves the existing translated bubble so Send still uses it,
/// while an unavailable translation sends the owner's typed words when `isTranslated` is false.
@Test @MainActor internal func failedBetterWordingKeepsExistingTranslationAndUnavailableFallsBackToTyped() async throws
{
    let store = Store { _ in () }
    let chat = ChatRef(source: "whatsapp", key: "mira")
    store[mira].text = "See you at 10"
    let issue: Store.TranslationIssue? = await store.translate(in: mira, into: "th", his: "en") { _, _, _ in
        "เจอกันสิบโมง"
    }
    #expect(issue == nil)
    let wordingError: MCPError? = await store.betterWording(in: mira) { _ in .failure(.unreachable) }
    #expect(wordingError != nil)
    #expect(store[mira].bubbles.first?.translated == "เจอกันสิบโมง")
    let translatedCard: OwnerComposedMessage = try #require(
        store[mira].ownerComposedMessage(into: chat, isTranslated: true, files: [], newest: nil))
    #expect(translatedCard.words == ["เจอกันสิบโมง"])

    // When on-device translation is unavailable (`isTranslated: false`), Send falls back to typed words.
    let typedCard: OwnerComposedMessage = try #require(
        store[mira].ownerComposedMessage(into: chat, isTranslated: false, files: [], newest: nil))
    #expect(typedCard.words == ["See you at 10"])
}

/// Better wording on a draft's message rewords that one alone, never the others he did not open.
@Test @MainActor func betterWordingTouchesOnlyTheMessageInTheField() async {
    let store = Store { _ in () }
    store[mira].bubbles = [.init(drafted: "Bien reçu"), .init(drafted: "Je signe")]
    #expect(await store.betterWording(in: mira, only: 1) { _ in .success("Je signe ce soir") } == nil)
    #expect(store[mira].bubbles.map(\.translated) == ["Bien reçu", "Je signe ce soir"])
    #expect(store[mira].bubbles.map(\.isReworded) == [false, true])
}

/// Regression: two bubbles with the same words both translate, so Send is not muted for good.
@Test @MainActor func twoBubblesWithTheSameWordsBothTranslate() async throws {
    let store = Store { _ in () }
    let chat = ChatRef(source: "whatsapp", key: "mira")
    store[mira].bubbles = [.init(words: "See you at 10"), .init(words: "See you at 10")]
    let issue: Store.TranslationIssue? = await store.translate(in: mira, into: "th", his: "en") { _, _, _ in
        "เจอกันสิบโมง"
    }
    #expect(issue == nil)
    #expect(store[mira].bubbles.map(\.translatedFrom) == ["See you at 10", "See you at 10"])
    let card: OwnerComposedMessage = try #require(
        store[mira].ownerComposedMessage(into: chat, isTranslated: true, files: [], newest: nil))
    #expect(card.words == ["เจอกันสิบโมง", "เจอกันสิบโมง"])
}
