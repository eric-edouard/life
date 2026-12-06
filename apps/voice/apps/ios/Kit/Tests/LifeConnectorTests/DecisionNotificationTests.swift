import Foundation
import Testing

@testable import LifeConnector

/// A `read_inbox` reply holding `decisions`, as JSON.
private func inbox(_ decisions: [String]) -> String {
    #"{"decisions":[\#(decisions.joined(separator: ","))],"counts":{},"total":\#(decisions.count),"deadlinesToday":0}"#
}

private func check(
    pushId: String, title: String = "Book the movers for Saturday", question: String = "Book them?",
    asker: String = "codex", extra: String = ""
) -> String {
    #"{"ref":"dec_\#(pushId)","pushId":"\#(pushId)","group":"agent question","title":"\#(title)","question":"\#(question)","asker":"\#(asker)","options":[],"clips":[],"likelyPeople":[],"links":[]\#(extra)}"#
}

@Test func theCardItsPushNamesBecomesItsNotificationInLifesOwnWords() throws {
    let other = check(pushId: "aaaaaaaaaaaaaaaa", title: "Another card")
    let mine = check(pushId: "0123456789abcdef", extra: #","matter":{"id":"m_move","name":"Flat move"}"#)
    let note = try #require(
        DecisionNotification.of(pushId: "0123456789abcdef", inbox: inbox([other, mine]), asksFaceID: false))
    #expect(note.title == "Book the movers for Saturday")
    #expect(note.subtitle == "codex · Flat move")
    #expect(note.body == "Book them?")
    #expect(note.thread == "m_move")
    // The card itself rides along, to be read again for its answer.
    #expect(note.card.contains(#""ref":"dec_0123456789abcdef""#))
}

@Test func aDraftShowsWhoItGoesToAndItsWords() throws {
    let draft = #","draft":{"to":"Maya","text":"Thursday works, 8 pm at Lupa?"}"#
    let note = try #require(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([check(pushId: "0123456789abcdef", extra: draft)]),
            asksFaceID: false)
    )
    #expect(note.body == #"To Maya: "Thursday works, 8 pm at Lupa?""#)
    let file = #","draft":{"to":"Maya","files":[{"name":"quote.pdf","size":2048}]}"#
    let sent = try #require(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([check(pushId: "0123456789abcdef", extra: file)]),
            asksFaceID: false))
    #expect(sent.body == "To Maya\nFile quote.pdf (2 kB)")
}

@Test func lifesOwnCheckWithNoMatterIsLifesInLifesThread() throws {
    let note = try #require(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([check(pushId: "0123456789abcdef", asker: "life")]),
            asksFaceID: false))
    #expect(note.subtitle == "Life")
    #expect(note.thread == "life-decisions")
}

@Test func aCardNoLongerOpenOrAnUnreadableReplyGivesNone() {
    #expect(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([check(pushId: "aaaaaaaaaaaaaaaa")]), asksFaceID: false) == nil)
    #expect(DecisionNotification.of(pushId: "0123456789abcdef", inbox: "Life is offline", asksFaceID: false) == nil)
}

@Test func longWordsAreCutAtAWordOnOneLine() {
    #expect(DecisionNotification.clipped("Short", to: 40) == "Short")
    #expect(DecisionNotification.clipped("Line one\nline two", to: 40) == "Line one line two")
    let cut = DecisionNotification.clipped("Book the movers for Saturday morning before nine", to: 40)
    #expect(cut == "Book the movers for Saturday morning…")
    #expect(cut.count <= 40)
    #expect(DecisionNotification.clipped(String(repeating: "a", count: 50), to: 40).count == 40)
}

private let options =
    #""options":[{"id":"send","label":"Send","outgoing":true},{"id":"later","label":"Not yet"},{"id":"who","label":"Someone else…","takes":"person"}]"#

@Test func aCardWithoutADraftOffersOnlyItsOneTapAnswers() throws {
    let check = try #require(
        DecisionNotification.card(in: [
            "card": check(pushId: "0123456789abcdef").replacingOccurrences(of: #""options":[]"#, with: options)
        ]))
    #expect(DecisionNotification.buttons(check).map(\.label) == ["Not yet"])
    #expect(
        DecisionNotification.answer(
            "option:later", typed: nil, to: check, in: DecisionNotification.category, asksFaceID: false)
            == AnswerRequest(ref: check.ref, options: ["later"]))
    // Send is offered only under a draft; one that takes a person opens the card.
    #expect(
        DecisionNotification.answer(
            "option:send", typed: nil, to: check, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    #expect(
        DecisionNotification.answer(
            "option:who", typed: nil, to: check, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    #expect(
        DecisionNotification.answer(
            "option:gone", typed: nil, to: check, in: DecisionNotification.category, asksFaceID: false)
            == nil)
}

@Test func aReplyIsADecisionsOwnWords() throws {
    // Kept under its key before 7 Dec 2026: read for one release.
    let decision = try #require(DecisionNotification.card(in: ["card": check(pushId: "0123456789abcdef")]))
    #expect(
        DecisionNotification.answer(
            DecisionNotification.reply, typed: "After Friday", to: decision, in: DecisionNotification.category,
            asksFaceID: false)
            == AnswerRequest(ref: decision.ref, options: [], note: "After Friday"))
    #expect(
        DecisionNotification.answer(
            DecisionNotification.reply, typed: nil, to: decision, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    #expect(
        DecisionNotification.answer(
            DecisionNotification.reply, typed: "  ", to: decision, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    let voice = check(pushId: "0123456789abcdef").replacingOccurrences(
        of: #""group":"agent question""#, with: #""group":"voice""#)
    let named = try #require(DecisionNotification.card(in: ["decision": voice]))
    #expect(
        DecisionNotification.answer(
            DecisionNotification.reply, typed: "Maya", to: named, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    // The Watch shows Reply… on every card; on a new matter it would edit the goal, so it gives nothing there.
    let matter = check(pushId: "0123456789abcdef").replacingOccurrences(
        of: #""group":"agent question""#, with: #""group":"new matter""#)
    let newMatter = try #require(DecisionNotification.card(in: ["decision": matter]))
    #expect(
        DecisionNotification.answer(
            DecisionNotification.reply, typed: "Finish by May", to: newMatter, in: DecisionNotification.category,
            asksFaceID: false) == nil)
    #expect(DecisionNotification.card(in: [:]) == nil)
}

private let drafted = check(pushId: "0123456789abcdef", extra: #","draft":{"to":"Maya","text":"Thursday works"}"#)
    .replacingOccurrences(of: #""options":[]"#, with: options)

@Test func aDraftsCardOffersSendUnderItsDraftUnlessItAsksWhoItGoesTo() throws {
    let card = try #require(DecisionNotification.card(in: ["decision": drafted]))
    #expect(DecisionNotification.buttons(card).map(\.label) == ["Send", "Not yet"])
    #expect(
        DecisionNotification.answer(
            DecisionNotification.send, typed: nil, to: card, in: DecisionNotification.category, asksFaceID: false)
            == AnswerRequest(ref: card.ref, options: ["send"]))
    // An outward option is never answered by its own id: only Send names it.
    #expect(
        DecisionNotification.answer(
            "option:send", typed: nil, to: card, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    let asking = drafted.replacingOccurrences(
        of: #""draft":"#, with: #""confirm":[\#(check(pushId: "fedcba9876543210"))],"draft":"#)
    let unsure = try #require(DecisionNotification.card(in: ["decision": asking]))
    #expect(DecisionNotification.buttons(unsure).map(\.label) == ["Not yet"])
    #expect(
        DecisionNotification.answer(
            DecisionNotification.send, typed: nil, to: unsure, in: DecisionNotification.category, asksFaceID: false)
            == nil)
}

@Test func aDraftCardsNotificationShowsTheWholeDraftAndSendsFromTheWatchUnlessFaceIDIsAsked() throws {
    let long = String(repeating: "Thursday works for me. ", count: 10)
    let text = drafted.replacingOccurrences(of: "Thursday works", with: long)
    let read = inbox([text])
    let note = try #require(DecisionNotification.of(pushId: "0123456789abcdef", inbox: read, asksFaceID: false))
    #expect(note.body == "To Maya: \"\(long)\"")
    #expect(note.category == DecisionNotification.sendCategory)
    let asked = try #require(DecisionNotification.of(pushId: "0123456789abcdef", inbox: read, asksFaceID: true))
    #expect(asked.category == DecisionNotification.category)
    let plain = try #require(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([check(pushId: "0123456789abcdef")]), asksFaceID: false))
    #expect(plain.category == DecisionNotification.category)
}

@Test func sendGoesOnOnlyOnceItsProofSaysSoAndOtherAnswersNeverAsk() async {
    #expect(await !DecisionNotification.isAnswerAllowed(DecisionNotification.send) { false })
    #expect(await DecisionNotification.isAnswerAllowed(DecisionNotification.send) { true })
    #expect(
        await DecisionNotification.isAnswerAllowed("option:later") {
            Issue.record("asked Face ID"); return false
        })
}

@Test func aDraftsNotificationTextHoldsEveryPartThatGoes() throws {
    let parts =
        #","draft":{"to":"Maya","channel":"whatsapp","text":"Here it is","files":[{"name":"quote.pdf","size":2048}],"#
        + #""quoted":{"sender":"Maya","text":"Can you send the quote?"}}"#
    let note = try #require(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([check(pushId: "0123456789abcdef", extra: parts)]),
            asksFaceID: false))
    #expect(
        note.body == """
            To Maya on WhatsApp: "Here it is"
            File quote.pdf (2 kB)
            Reply to Maya: "Can you send the quote?"
            """)
    let mail =
        #","draft":{"to":"sam@example.test","channel":"gmail","text":"Signed.","from":"me@example.test","#
        + #""cc":"lee@example.test","subject":"Lease"}"#
    let mailed = try #require(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([check(pushId: "0123456789abcdef", extra: mail)]),
            asksFaceID: false))
    #expect(
        mailed.body == """
            To sam@example.test on Mail: "Signed."
            From me@example.test
            Cc lee@example.test
            Subject Lease
            """)
}

@Test func aSendFromANotificationDeliveredBeforeFaceIDWasAskedIsRefused() throws {
    let card = try #require(DecisionNotification.card(in: ["decision": drafted]))
    #expect(
        DecisionNotification.answer(
            DecisionNotification.send, typed: nil, to: card, in: DecisionNotification.sendCategory, asksFaceID: true)
            == nil)
    // Delivered after: its category is the plain one, and the phone asked Face ID before forwarding it.
    #expect(
        DecisionNotification.answer(
            DecisionNotification.send, typed: nil, to: card, in: DecisionNotification.category, asksFaceID: true)
            == AnswerRequest(ref: card.ref, options: ["send"]))
}

/// The extension keeps with a card the origin of the read that found it: the read goes to the Life paired when the push
/// came, or nowhere, so a pairing changed meanwhile gives no card rather than another Life's under this one's name.
@Test func theExtensionStampsTheOriginItsReadWentTo() async throws {
    let (a, b) = (newHost(), newHost())
    let wire = try #require(
        JSONSerialization.jsonObject(with: Data(wireText("life/read_inbox.json").utf8)) as? [String: Any])
    let first = try #require((wire["decisions"] as? [[String: Any]])?.first)
    let body = wire.merging(["decisions": [first.merging(["pushId": "push-1"]) { $1 }], "total": 1]) { $1 }
    let inbox = String(decoding: try JSONSerialization.data(withJSONObject: body), as: UTF8.self)
    let store = MemoryStore(credentials(host: a))
    _ = Stub.session(host: b) { _ in .json(resultMessage(inbox)) }
    let session = Stub.session(host: a) { _ in .json(resultMessage(inbox)) }
    let life = LifeSession(store: store, oauth: LifeOAuth(session: session, now: { epoch }), now: { epoch })
    let api = MCPLifeAPI(client: MCPClient(session: life, urlSession: session))
    let origin = testURL("https://\(a)")
    let read = await DecisionNotification.read(pushId: "push-1", pairedWith: origin, asksFaceID: false) {
        try await api.readInbox(pushId: "push-1", at: $0)
    }
    #expect(read?.life == origin && read?.card.title.isEmpty == false)
    // The badge a notification carries is the read's own count of what blocks, never a push's: the fixture's `now`.
    #expect(read?.badge == 5)
    // Paired with B between the push and its read: the read refuses rather than reading B under A's name.
    store.save(credentials(host: b, access: "access-b"))
    let crossed = await DecisionNotification.read(pushId: "push-1", pairedWith: origin, asksFaceID: false) {
        try await api.readInbox(pushId: "push-1", at: $0)
    }
    #expect(crossed == nil && !Stub.requested(b))
}

@Test func aKeptNotificationProvidesAnOpenRowWithoutTheMacOrCache() async throws {
    let origin = URL(string: "https://example.invalid")!
    let kept = check(pushId: "push-1")
    let card = try #require(
        await DecisionNotification.card(
            pushId: "push-1", kept: kept, life: origin.absoluteString, pairedWith: origin,
            readPush: { _ in throw MCPError.unreachable }))
    let ask = ThreadAsk(check: card)
    #expect(ask.ref == "dec_push-1" && ask.isAnswerable)
    #expect(
        DecisionNotification.check(kept, pushId: "push-1", life: "https://other.invalid", pairedWith: origin) == nil)
}

@Test func independentNotificationAsksSurviveOfflineUntilAnAuthoritativeRead() throws {
    let a = try #require(DecisionNotification.card(in: ["decision": check(pushId: "aaaaaaaaaaaaaaaa")]))
    let b = try #require(DecisionNotification.card(in: ["decision": check(pushId: "bbbbbbbbbbbbbbbb")]))
    let first = Date(timeIntervalSince1970: 10)
    let second = first.addingTimeInterval(2)
    var held = PushedCards()
    var scroll = ThreadScroll()
    let empty = try ThreadRead.parsed(#"{"items":[]}"#)
    held.hold(ThreadAsk(check: a), at: first)
    scroll.go(.focus(a.ref))
    held.hold(ThreadAsk(check: b), at: second)
    scroll.go(.focus(b.ref))
    #expect(held.asks.map(\.ref) == [a.ref, b.ref])
    held.reconcile(empty, asked: first.addingTimeInterval(1), scroll: &scroll)
    #expect(held.asks.map(\.ref) == [b.ref])
    #expect(scroll.target == .focus(b.ref))
    held.reconcile(empty, asked: second, scroll: &scroll)
    #expect(held.asks.isEmpty)
    #expect(scroll.target == .resumeFollowing)
}

@Test func aCachedNotificationFocusIsReconciledLikeAKeptCard() throws {
    let card = check(pushId: "aaaaaaaaaaaaaaaa")
    let cached = try ThreadRead.parsed(
        #"{"items":[{"kind":"ask","ref":"dec_aaaaaaaaaaaaaaaa","state":"needs_you","isOpen":true,"card":\#(card)}]}"#)
    let ask = try #require(cached.asks.first)
    let tap = Date(timeIntervalSince1970: 10)
    var held = PushedCards()
    var scroll = ThreadScroll()
    held.hold(ask, at: tap)
    scroll.go(.focus(ask.ref))
    held.reconcile(cached, asked: tap, scroll: &scroll)
    #expect(held.asks.isEmpty)
    #expect(scroll.target == .focus(ask.ref))

    held.hold(ask, at: tap)
    let empty = try ThreadRead.parsed(#"{"items":[]}"#)
    held.reconcile(empty, asked: tap, scroll: &scroll)
    #expect(scroll.target == .resumeFollowing)
}
