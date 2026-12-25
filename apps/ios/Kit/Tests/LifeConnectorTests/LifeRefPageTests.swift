import Foundation
@testable import LifeNavigation
@testable import LifeWire
import Testing
#if canImport(WebKit)
    import WebKit
#endif

/// Case `chat-ref-in-answer-opens-page`: a `chat:` ref opens its chat page whatever its kind or a held ask, and from an
/// answer it opens full screen, never unfolding inline through `fetch`.
@Test func chatRefInAnswerOpensPage() {
    let ref = "chat:whatsapp|x"
    #expect(LifeRefPage(ref) == .chat)
    for kind in ["conversation", "message", "chat"] { #expect(LifeRefPage(ref, kind: kind) == .chat) }
    #expect(LifeRefPage(ref, hasHeldAsk: true) == .chat)
    #expect(LifeRefPage.opensFullScreenFromAnswer(ref, hasHeldAsk: false))
}

/// Case `msg-ref-keeps-evidence`: a `msg:` ref reads as evidence, inline from an answer, what it stays where no chat page
/// shows its message (`MessagingStore.chatHolding`); a person keeps a profile.
@Test func msgRefKeepsEvidence() {
    #expect(LifeRefPage("msg:whatsapp|x/1") == .evidence)
    #expect(!LifeRefPage.opensFullScreenFromAnswer("msg:whatsapp|x/1", hasHeldAsk: false))
    #expect(LifeRefPage("person:ben") == .profile)
}

/// Regression case `matter-link-beats-ending-check` (#2694): tapping a bare `life:matter_…` link or `kind=matter` deep
/// link still opens the matter page even when the thread's opening holds a check with the matter's id (ending or new
/// matter), while explicit `kind=requestForOwner` deep links, held person asks, chat links, and matter threads keep
/// their routes.
@Test internal func matterLinkOpensMatterEvenWithHeldEndingCheck() {
    let matter: String = "matter_aaaaaaaaaaaa"
    #expect(LifeRefPage.forLink(matter, hasHeldAsk: true) == .matter)
    #expect(LifeRefPage.forLink(matter, kind: "matter", hasHeldAsk: true) == .matter)
    #expect(LifeRefPage.forLink("obs_0123456789ab", kind: "matter", hasHeldAsk: true) == .matter)
    #expect(LifeRefPage.opensFullScreenFromAnswer(matter, hasHeldAsk: true))
    #expect(LifeRefPage.forLink(matter, kind: "requestForOwner", hasHeldAsk: true) == .ask)
    #expect(LifeRefPage.forLink(matter, kind: "requestForOwner", hasHeldAsk: false) == .ask)
    #expect(LifeRefPage.forLink("\(matter)/thread", kind: "matter", hasHeldAsk: false) == .evidence)
    #expect(LifeRefPage.forLink("person:inf_kit", hasHeldAsk: true) == .ask)
    #expect(LifeRefPage.forLink("chat:whatsapp|x", kind: "requestForOwner", hasHeldAsk: true) == .chat)
}

@Test internal func artifactRefRoutesToIsolatedPreviewAndBlocksExternalNavigation() throws {
    let ref = "artifact:art_0123456789abcdef/rev_fedcba9876543210"
    let parsed = try #require(ArtifactRef(parsing: ref))
    #expect(parsed.artifactId == "art_0123456789abcdef")
    #expect(parsed.revisionId == "rev_fedcba9876543210")
    #expect(ArtifactRef(parsing: "life:\(ref)") == parsed)
    #expect(LifeRefPage(ref) == .artifact)
    #expect(LifeRefPage.forLink(ref, kind: "conversation", hasHeldAsk: true) == .artifact)
    #expect(LifeRefPage.opensFullScreenFromAnswer(ref, hasHeldAsk: false))
    #expect(LifeRefPage("voices") == .voices)
    #expect(LifeRefPage.forLink("voices", hasHeldAsk: false) == .voices)
    #expect(LifeRefPage.opensFullScreenFromAnswer("voices", hasHeldAsk: false))
    #expect(ArtifactRef(parsing: "artifact:../etc/passwd") == nil)
    #expect(ArtifactRef(parsing: "artifact:art_short/rev_short") == nil)

    // Deep links and answer parts preserve reachable artifact refs end-to-end.
    let deepLink = try #require(URL(string: "life://open?ref=\(ref)"))
    #expect(LinkAction(url: deepLink, isPairLink: false, isPairing: false) == .open(ref))
    let reply = "Draft ready: [Kyoto Guide](life:\(ref))."
    #expect(AnswerPart.parts(of: reply) == [.markdown(reply)])

    // Navigation policy allows only about:blank in main frame and life-preview://local/content in subframe.
    let blankURL = try #require(URL(string: "about:blank"))
    let contentURL = try #require(URL(string: ArtifactPreviewScheme.contentURLString))
    #expect(ArtifactNavigationPolicy.isAllowed(blankURL, isMainFrame: true))
    #expect(!ArtifactNavigationPolicy.isAllowed(blankURL, isMainFrame: false))
    #expect(!ArtifactNavigationPolicy.isAllowed(contentURL, isMainFrame: true))
    #expect(ArtifactNavigationPolicy.isAllowed(contentURL, isMainFrame: false))
    for blocked in [
        "about:srcdoc",
        "life-preview://local/other",
        "life-preview://local/content?x=1",
        "life-preview://local/content#top",
        "life-preview://evil/content",
        "https://example.com",
        "javascript:alert(1)",
        "file:///etc/passwd",
    ] {
        let url = try #require(URL(string: blocked))
        #expect(!ArtifactNavigationPolicy.isAllowed(url, isMainFrame: true))
        #expect(!ArtifactNavigationPolicy.isAllowed(url, isMainFrame: false))
    }
}

@Test internal func artifactPreviewSecurityGuardAndContentRulesFailClosed() throws {
    let validStatic =
        "<!doctype html><html><body><iframe title=\"Sandbox Guide\" sandbox=\"\" srcdoc=\"&lt;p&gt;sandbox=&quot;allow-same-origin&quot;&lt;/p&gt;\"></iframe></body></html>"
    let validCalc =
        "<!doctype html><html><body><iframe sandbox=\"allow-scripts\" srcdoc=\"&lt;p&gt;hi&lt;/p&gt;\"></iframe></body></html>"
    #expect(ArtifactPreviewSecurity.isSafeWrapperHTML(validStatic))
    #expect(ArtifactPreviewSecurity.isSafeWrapperHTML(validCalc))
    for bad in [
        "<!doctype html><html><body><iframe sandbox=\"allow-scripts allow-same-origin\" srcdoc=\"hi\"></iframe></body></html>",
        "<!doctype html><html><body><iframe srcdoc=\"hi\"></iframe></body></html>",
        "<!doctype html><html><body><script>evil()</script><iframe sandbox=\"\" srcdoc=\"hi\"></iframe></body></html>",
        "<!doctype html><html><body><iframe sandbox=\"allow-same-origin\" sandbox=\"\" srcdoc=\"hi\"></iframe></body></html>",
        "<!doctype html><html><body><iframe sandbox=\"\" src=\"https://example.com\" srcdoc=\"hi\"></iframe></body></html>",
        "<!doctype html><html><body><iframe sandbox=\"\" onload=\"evil()\" srcdoc=\"hi\"></iframe></body></html>",
        "<!doctype html><html><body><iframe sandbox=allow-same-origin srcdoc=\"hi\"></iframe></body></html>",
    ] {
        #expect(!ArtifactPreviewSecurity.isSafeWrapperHTML(bad))
    }

    let rules = try #require(
        try JSONSerialization.jsonObject(with: Data(ArtifactContentBlocking.rulesJSON.utf8)) as? [[String: Any]]
    )
    #expect(rules.count >= 3)
    #expect((rules.first?["trigger"] as? [String: Any])?["url-filter"] as? String == ".*")
    #expect((rules.first?["action"] as? [String: Any])?["type"] as? String == "block")
    let docFilters = rules.compactMap { rule -> String? in
        guard let trigger = rule["trigger"] as? [String: Any],
            trigger["resource-type"] as? [String] == ["document"]
        else { return nil }
        return trigger["url-filter"] as? String
    }
    #expect(docFilters == ["^about:blank$", "^life-preview://local/content$"])
}

#if canImport(WebKit)
    @Test @MainActor internal func artifactContentBlockingRulesCompileInWebKit() async throws {
        let store = try #require(WKContentRuleListStore.default())
        let compiled = try await store.compileContentRuleList(
            forIdentifier: "\(ArtifactContentBlocking.identifier).test",
            encodedContentRuleList: ArtifactContentBlocking.rulesJSON
        )
        #expect(compiled != nil)
        try? await store.removeContentRuleList(forIdentifier: "\(ArtifactContentBlocking.identifier).test")
    }
#endif
