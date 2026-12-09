import Foundation
import Testing

@testable import LifeConnector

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
    store[ben].bubbles = [.init(words: "Running late")]
    // Switching chats, popping and pushing a page, a sheet over it: each field reads its own slot again.
    #expect(store[mira].text == "See you" && store[mira].attachments == ["photo-1"])
    #expect(store[mira].target == .reply(reply) && store[mira].bubbles.isEmpty)
    #expect(store[ben].bubbles.map(\.words) == ["Running late"] && store[ben].text.isEmpty)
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
    typealias Row = Store.BubbleRow
    var slot = Store.Slot()
    slot.bubbles = [Row(words: "On my way"), Row(words: "  ")]
    #expect(slot.outgoing(isTranslated: false) == [.init(text: "On my way", translation: nil)])

    let done = Row(words: "On my way", translated: "Je suis en route", translatedFrom: "On my way")
    slot.bubbles = [done, Row(words: "See you soon", isTranslating: true)]
    #expect(slot.outgoing(isTranslated: true) == nil)

    // His words changed since: muted until translated again.
    slot.bubbles = [done, Row(words: "See you soon!", translated: "À bientôt", translatedFrom: "See you soon")]
    #expect(slot.outgoing(isTranslated: true) == nil)

    // He edited a translation: it goes exactly, its back-translation as `translation`, the other bubble untouched.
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
