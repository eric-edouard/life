import Foundation
import LifeNavigation
import LifeWire
import Testing

@Test func globalSearchSectionOrderFollowsOriginTab() {
    let fromLife = GlobalSearch.sectionOrder(for: .life)
    #expect(fromLife.first == .people)
    #expect(fromLife.contains(.screen))
    #expect(fromLife.contains(.settings))

    let fromMessaging = GlobalSearch.sectionOrder(for: .messaging)
    #expect(fromMessaging.prefix(2) == [.chats, .messages])
    #expect(fromMessaging.contains(.screen))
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

    let screen = try PhoneSearchReply.parsed(
        #"{"tier":"fast","hits":[{"id":"screen-words:12","kind":"screen","title":"Safari · Kyoto train","snippet":"Kyoto station","at":"2026-12-10T10:00:00Z","appName":"Safari","screenRef":"screen-words:12"}]}"#
    )
    #expect(screen.tier == .fast)
    #expect(screen.hits.first?.kind == .screen)
    #expect(screen.hits.first?.appName == "Safari")
    #expect(screen.hits.first?.screenRef == "screen-words:12")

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

@Test func chatMessageSearchDecodesGroupPictureStack() throws {
    let reply = try ChatMessageSearchReply.parsed(
        """
        {
          "chats": [
            {
              "ref": "chat:whatsapp|group@g.us",
              "source": "whatsapp",
              "name": "Weekend trip",
              "picture": {"stack": ["a", "b"], "more": 4}
            }
          ],
          "hits": []
        }
        """
    )
    #expect(reply.chats.first?.picture == .stack(["a", "b"], more: 4))
    #expect(reply.chats.first?.picture?.ids == ["a", "b"])
}

@Test func globalSearchMergesScreenHitsDeduplicatingNearbyStints() {
    let fast = [
        PhoneSearchHit(
            id: "screen-words:10", kind: .screen, title: "Energy Journal", snippet: "Cathode",
            at: "2026-12-10T10:02:00.000Z", appName: "Arc", screenRef: "screen-words:10")
    ]
    let deep = [
        // Exact id duplicate
        PhoneSearchHit(
            id: "screen-words:10", kind: .screen, title: "Energy Journal", snippet: "dup id",
            at: "2026-12-10T10:02:00.000Z", appName: "Arc", screenRef: "screen-words:10"),
        // Different span ref & timestamp within 10 min for same (appName, title) -> deduped
        PhoneSearchHit(
            id: "screen-words:2026-12-10T10:00:00Z/2026-12-10T10:05:00Z/com.example.arc",
            kind: .screen, title: "Energy Journal", snippet: "nearby stint",
            at: "2026-12-10T10:05:00Z", appName: "Arc",
            screenRef: "screen-words:2026-12-10T10:00:00Z/2026-12-10T10:05:00Z/com.example.arc"),
        // Same (appName, title) two hours later -> distinct stint, kept
        PhoneSearchHit(
            id: "screen-words:40", kind: .screen, title: "Energy Journal", snippet: "later stint",
            at: "2026-12-10T12:05:00Z", appName: "Arc", screenRef: "screen-words:40"),
        // Different app at same time -> kept
        PhoneSearchHit(
            id: "screen-words:41", kind: .screen, title: "Energy Journal", snippet: "safari",
            at: "2026-12-10T10:03:00Z", appName: "Safari", screenRef: "screen-words:41"),
    ]
    let merged = GlobalSearch.mergeScreenHits(fast: fast, deep: deep)
    #expect(merged.map(\.id) == ["screen-words:10", "screen-words:40", "screen-words:41"])
}
