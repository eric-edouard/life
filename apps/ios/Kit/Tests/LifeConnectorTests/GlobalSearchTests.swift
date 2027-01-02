import LifeThreadState
import Foundation
import LifeNavigation
import LifeWire
import Testing

@Test func globalSearchMatchesFromAWordsBeginning() {
    #expect(GlobalSearch.matches("The lease, signed", tokens: GlobalSearch.tokens(of: "lea")))
    #expect(!GlobalSearch.matches("please", tokens: ["lease"]))
    #expect(GlobalSearch.matches("我们明天去北京", tokens: GlobalSearch.tokens(of: "北京")))
    #expect(GlobalSearch.matches("ไปกรุงเทพพรุ่งนี้", tokens: GlobalSearch.tokens(of: "กรุงเทพ")))
    let text = "Please sign the lease"
    #expect(GlobalSearch.matchRanges(in: text, tokens: ["lease"]).map { String(text[$0]) } == ["lease"])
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
    // A whole answer is never laid out for a row's two lines.
    #expect(GlobalSearch.excerpt(of: String(repeating: "Kyoto ", count: 900), tokens: ["kyoto"]).count == 240)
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
