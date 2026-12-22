@testable import LifeMessaging
@testable import LifeWire
import Foundation
import Testing
import Wire

private let telegram = ChatRef(source: "telegram", key: "4400000001")
private let whatsapp = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")

/// Ben's merged page (Telegram newest, both networks open), with `swaps` made in its JSON first.
private func benPage(_ swaps: [String: String] = [:]) throws -> ChatPageChat {
    let text = swaps.reduce(try wireText("life/read_messaging_chat_page_person.json")) {
        $0.replacingOccurrences(of: $1.key, with: $1.value)
    }
    return try JSONDecoder.wire.decode(ChatPage.self, from: Data(text.utf8)).chat
}

private func drafts(isRevisable: Bool = true) throws -> [ChatPage.DraftCard] {
    let text = try wireText("life/read_messaging_chat_page_draft_quick_edits.json")
        .replacingOccurrences(of: #""isRevisable": true"#, with: #""isRevisable": \#(isRevisable)"#)
    return try JSONDecoder.wire.decode(ChatPage.self, from: Data(text.utf8)).drafts
}

@Test func theNetworkShowsOnlyWhereHeCanPickOne() throws {
    #expect(try benPage().sendChoices == [telegram, whatsapp])
    let single = try JSONDecoder.wire.decode(
        ChatPage.self, from: Data(wireText("life/read_messaging_chat_page.json").utf8)
    ).chat
    #expect(single.sendChoices.isEmpty)
    #expect(single.sendsThrough(begun: nil) == nil)
}

@Test func aNewSendGoesWhereTheirLatestMessageCame() throws {
    #expect(try benPage().sendsThrough(begun: nil) == telegram)
    // Telegram stays first (the newest chat), but Ben's own latest is on WhatsApp.
    let laterOnWhatsApp = try benPage(["2026-12-09T09:13:00.000Z": "2026-12-09T10:00:00.000Z"])
    #expect(laterOnWhatsApp.sendVia?.first == telegram)
    #expect(laterOnWhatsApp.sendsThrough(begun: nil) == whatsapp)
}

/// Words begun on one network never leave through another because a message arrived there meanwhile.
@Test func wordsBegunKeepTheirNetwork() throws {
    let chat = try benPage()
    let seen = try #require(MessageRef("msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3"))
    #expect(chat.sendsThrough(begun: seen) == whatsapp)
    // A message of a chat he can't send through decides nothing.
    let elsewhere = try #require(MessageRef("msg:whatsapp|whatsapp:33600000002@s.whatsapp.net/3"))
    #expect(chat.sendsThrough(begun: elsewhere) == telegram)
}

@Test func theSparkleDraftsThenChangesTheOpenDraft() throws {
    func sparkle(
        canDraft: Bool = false, isDrafting: Bool = false, drafts: [ChatPage.DraftCard] = [], isAnswering: Bool = false,
        isOutOfReach: Bool = false
    ) -> ChatSparkle? {
        ChatSparkle.of(
            canDraft: canDraft, isDrafting: isDrafting, drafts: drafts, isAnswering: { _ in isAnswering },
            isOutOfReach: isOutOfReach)
    }
    let open = try drafts()
    let draft = try #require(open.first)
    #expect(sparkle(canDraft: true) == .draft)
    #expect(sparkle(drafts: open) == .change(draft))
    // Dim: nothing to draft, already drafting, out of reach, an answer on its way, or a draft Life can't change.
    #expect(sparkle() == nil)
    #expect(sparkle(canDraft: true, isDrafting: true) == nil)
    #expect(sparkle(canDraft: true, isOutOfReach: true) == nil)
    #expect(sparkle(drafts: open, isOutOfReach: true) == nil)
    #expect(sparkle(drafts: open, isAnswering: true) == nil)
    #expect(try sparkle(drafts: drafts(isRevisable: false)) == nil)
}

/// The list's row and the page answer alike, so the network in the field stays put when the page is read.
@Test func theListsRowNamesTheSameNetworkAsThePage() throws {
    let rows = try JSONDecoder.wire.decode(
        ChatList.self, from: Data(wireText("life/read_chat_list_merged.json").utf8)
    ).chats
    let ben = try #require(rows.first { $0.merged != nil })
    let page = try benPage()
    #expect(ben.sendVia?.choices == page.sendChoices)
    #expect(ben.sendVia?.into == page.sendsThrough(begun: nil))
    #expect(rows.filter { $0.merged == nil }.allSatisfy { $0.sendVia == nil })
}
