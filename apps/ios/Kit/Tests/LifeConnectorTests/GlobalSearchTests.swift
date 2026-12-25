import Foundation
import LifeNavigation
import LifeWire
import Testing

@Test func globalSearchSectionOrderFollowsOriginTab() {
    let fromLife = GlobalSearch.sectionOrder(for: .life)
    #expect(fromLife.first == .people)
    #expect(fromLife.contains(.settings))

    let fromMessaging = GlobalSearch.sectionOrder(for: .messaging)
    #expect(fromMessaging.prefix(2) == [.chats, .messages])
    #expect(!fromMessaging.contains(.settings))
}

@Test func globalSearchMatchingFoldsCaseAndDiacritics() {
    let tokens = GlobalSearch.tokens(of: "  Café Kyoto  ")
    #expect(tokens == ["cafe", "kyoto"])
    #expect(GlobalSearch.matches("Best cafe in KYOTO station", tokens: tokens))
    #expect(!GlobalSearch.matches("Best tea in Osaka", tokens: tokens))
    #expect(!GlobalSearch.matches("Kyoto", tokens: []))
}

@Test func globalSearchStripsSnippetMarkers() {
    #expect(GlobalSearch.plainSnippet("Meet at \u{0002}Kyoto\u{0003} station") == "Meet at Kyoto station")
}

@Test func phoneSearchDecodesServerFixtureAndUnknownValues() throws {
    let reply = try PhoneSearchReply.parsed(wireText("life/search_phone.json"))
    #expect(reply.tier == .deep)
    #expect(reply.hits.first?.kind == .transcript)

    let future = try PhoneSearchReply.parsed(
        #"{"tier":"quantum","hits":[{"id":"x","kind":"future_kind","title":"T","snippet":"S","at":""}]}"#
    )
    #expect(future.tier == .unknown)
    #expect(future.hits.first?.kind == .unknown)
}

@Test func chatMessageSearchDecodesServerFixture() throws {
    let reply = try ChatMessageSearchReply.parsed(wireText("life/search_chat_messages.json"))
    #expect(!reply.hits.isEmpty)
}
