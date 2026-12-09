import Testing

@testable import LifeConnector

/// Case `chat-ref-in-answer-opens-page`: a `chat:` ref opens its chat page whatever its kind or a held ask, and from an
/// answer it opens full screen, never unfolding inline through `fetch`.
@Test func chatRefInAnswerOpensPage() {
    let ref = "chat:whatsapp|x"
    #expect(LifeRefPage(ref) == .chat)
    for kind in ["conversation", "message", "chat"] { #expect(LifeRefPage(ref, kind: kind) == .chat) }
    #expect(LifeRefPage(ref, hasHeldAsk: true) == .chat)
    #expect(LifeRefPage.opensFullScreenFromAnswer(ref, hasHeldAsk: false))
}

/// Case `msg-ref-keeps-evidence`: a `msg:` ref keeps opening evidence, inline from an answer; a person keeps a profile.
@Test func msgRefKeepsEvidence() {
    #expect(LifeRefPage("msg:whatsapp|x/1") == .evidence)
    #expect(!LifeRefPage.opensFullScreenFromAnswer("msg:whatsapp|x/1", hasHeldAsk: false))
    #expect(LifeRefPage("person:ben") == .profile)
}
