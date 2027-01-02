@testable import LifeWire
import Foundation
import Testing
import Wire

@Test("translation-by-owner-rule") func translationUsesOwnerRuleWithOneConfidentDetector() throws {
    let owner = try JSONDecoder.wire.decode(
        ChatList.Owner.self, from: Data(#"{"languages":["en","fr"],"translateInto":"de","sendsFromHere":true}"#.utf8))
    #expect(owner.translateInto == "de")
    #expect(!ChatLanguage.isTranslated("fr-FR", owner: owner.languages))
    #expect(!ChatLanguage.isTranslated("en-US", owner: owner.languages))
    #expect(ChatLanguage.isTranslated("th", owner: owner.languages))
    #expect(!ChatLanguage.isTranslated("th", owner: nil))
    #expect(ChatLanguage.detect("สวัสดีครับ วันนี้เป็นอย่างไรบ้าง") == "th")
    #expect(ChatLanguage.detect("") == nil)
    // Asked again (every draw asks), a text answers the same, the one it could not say too.
    #expect(ChatLanguage.detect("สวัสดีครับ วันนี้เป็นอย่างไรบ้าง") == "th")
    #expect(ChatLanguage.detect("") == nil)
    #expect(ChatLanguage.of(theirs: ["ok", "👍"], languages: ["fr"]) == "fr")
}

/// Regression case `link-not-translated`: a message that is only a link was told as some language and "translated" into itself.
@Test("link-not-translated") func aLinkIsInNoLanguage() {
    let link = "https://www.example.com/fr/reservation/12345"
    #expect(ChatLanguage.detect(link) == nil)
    #expect(ChatLanguage.isWritten(link, in: "fr"))
    // The words beside one are still told.
    #expect(ChatLanguage.detect("สวัสดีครับ วันนี้เป็นอย่างไรบ้าง \(link)") == "th")
    #expect(!ChatLanguage.isWritten("สวัสดีครับ วันนี้เป็นอย่างไรบ้าง \(link)", in: "fr"))
}

@Test("translation-toggle-shares-auto-state") func menuAndCaptionToggleTheSameAutomaticTranslation() {
    var visibility = MessageTranslationVisibility.automatic
    #expect(visibility.isShown(automatically: true))
    visibility.toggle(automatically: true)
    #expect(visibility == .original)
    #expect(!visibility.isShown(automatically: true))
    visibility.toggle(automatically: true)
    #expect(visibility == .translated)
    #expect(visibility.isShown(automatically: true))
    #expect(!MessageTranslationVisibility.automatic.isShown(automatically: false))
}
