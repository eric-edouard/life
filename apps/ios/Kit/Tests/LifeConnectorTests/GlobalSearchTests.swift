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

@Test func globalSearchFindsWhatToEmphasize() {
    let text = "Café in Kyoto, kyoto again"
    let found = GlobalSearch.matchRanges(in: text, tokens: ["kyoto", "cafe", "kyo"]).map { String(text[$0]) }
    #expect(found == ["Café", "Kyoto", "kyoto"])
    #expect(GlobalSearch.matchRanges(in: text, tokens: ["osaka"]).isEmpty)
}

@Test func globalSearchExcerptStartsNearADeepMatch() {
    let long = "We talked about the trains, the hotel, the weather and what to pack before Kyoto came up."
    let excerpt = GlobalSearch.excerpt(of: long, tokens: ["kyoto"])
    #expect(excerpt.hasPrefix("…") && excerpt.hasSuffix("before Kyoto came up."))
    #expect(excerpt.count < long.count)
    #expect(GlobalSearch.excerpt(of: "Kyoto\nis next", tokens: ["kyoto"]) == "Kyoto is next")
}

@Test func phoneSearchDecodesServerFixtureAndUnknownValues() throws {
    let reply = try PhoneSearchReply.parsed(wireText("life/search_phone.json"))
    #expect(reply.tier == .deep)
    #expect(reply.hits.first?.kind == .transcript)
    let screen = try #require(reply.hits(of: .screen).first)
    #expect(screen.appName == "Safari")
    #expect(screen.screenRef == "screen-words:42")

    let future = try PhoneSearchReply.parsed(
        #"{"tier":"quantum","hits":[{"id":"x","kind":"future_kind","title":"T","snippet":"S","at":""}]}"#
    )
    #expect(future.tier == .unknown)
    #expect(future.hits.first?.kind == .unknown)
}

@Test func globalSearchMergesDeepScreenHitsUnderTheFastOnes() {
    func hit(_ id: String, _ snippet: String) -> PhoneSearchHit {
        PhoneSearchHit(id: id, kind: .screen, title: "Safari", snippet: snippet, at: "", screenRef: id)
    }
    let merged = GlobalSearch.merged(
        [hit("screen-words:2", "fast"), hit("screen-words:1", "fast")],
        with: [hit("screen-words:1", "deep"), hit("screen-words:3", "deep")])
    #expect(merged.map(\.id) == ["screen-words:2", "screen-words:1", "screen-words:3"])
    #expect(merged.map(\.snippet) == ["fast", "fast", "deep"])
}

@Test func chatMessageSearchDecodesServerFixture() throws {
    let reply = try ChatMessageSearchReply.parsed(wireText("life/search_chat_messages.json"))
    #expect(!reply.hits.isEmpty)
}
