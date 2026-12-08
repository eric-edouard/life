import Foundation
import Synchronization
import Testing

@testable import LifeConnector

/// A `read_inbox` reply holding `decisions`, as JSON.
func inbox(_ decisions: [String]) -> String {
    #"{"decisions":[\#(decisions.joined(separator: ","))],"counts":{},"total":\#(decisions.count),"deadlinesToday":0}"#
}

func decisionJSON(
    pushId: String, title: String = "Book the movers for Saturday", question: String = "Book them?",
    asker: String = "codex", extra: String = ""
) -> String {
    #"{"ref":"dec_\#(pushId)","pushId":"\#(pushId)","group":"agent question","title":"\#(title)","question":"\#(question)","asker":"\#(asker)","options":[],"clips":[],"likelyPeople":[],"links":[]\#(extra)}"#
}

@Test func theCardItsPushNamesBecomesItsNotificationInLifesOwnWords() throws {
    let other = decisionJSON(pushId: "aaaaaaaaaaaaaaaa", title: "Another card")
    let mine = decisionJSON(pushId: "0123456789abcdef", extra: #","matter":{"id":"m_move","name":"Flat move"}"#)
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
            pushId: "0123456789abcdef", inbox: inbox([decisionJSON(pushId: "0123456789abcdef", extra: draft)]),
            asksFaceID: false)
    )
    #expect(note.body == #"To Maya: "Thursday works, 8 pm at Lupa?""#)
    let file = #","draft":{"to":"Maya","files":[{"name":"quote.pdf","size":2048}]}"#
    let sent = try #require(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([decisionJSON(pushId: "0123456789abcdef", extra: file)]),
            asksFaceID: false))
    #expect(sent.body == "To Maya\nFile quote.pdf (2 kB)")
}

@Test func lifesOwnCheckWithNoMatterIsLifesInLifesThread() throws {
    let note = try #require(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([decisionJSON(pushId: "0123456789abcdef", asker: "life")]),
            asksFaceID: false))
    #expect(note.subtitle == "Life")
    #expect(note.thread == "life-decisions")
}

@Test func aCardNoLongerOpenOrAnUnreadableReplyGivesNone() {
    #expect(
        DecisionNotification.of(
            pushId: "0123456789abcdef", inbox: inbox([decisionJSON(pushId: "aaaaaaaaaaaaaaaa")]), asksFaceID: false)
            == nil)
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
    let decision = try #require(
        DecisionNotification.card(in: [
            "decision": decisionJSON(pushId: "0123456789abcdef").replacingOccurrences(
                of: #""options":[]"#, with: options)
        ]))
    // Send is offered only under a draft; put-offs ("Not yet") collapse into Later; options taking a person open the card.
    #expect(
        DecisionNotification.actions(decision).map(\.identifier) == [
            DecisionNotification.reply, DecisionNotification.later,
        ]
    )
    #expect(
        DecisionNotification.answer(
            "option:later", typed: nil, to: decision, in: DecisionNotification.category, asksFaceID: false)
            == AnswerRequest(ref: decision.ref, options: ["later"]))
    // Send is offered only under a draft; one that takes a person opens the card.
    #expect(
        DecisionNotification.answer(
            "option:send", typed: nil, to: decision, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    #expect(
        DecisionNotification.answer(
            "option:who", typed: nil, to: decision, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    #expect(
        DecisionNotification.answer(
            "option:gone", typed: nil, to: decision, in: DecisionNotification.category, asksFaceID: false)
            == nil)
}

@Test func aReplyIsADecisionsOwnWords() throws {
    let decision = try #require(DecisionNotification.card(in: ["decision": decisionJSON(pushId: "0123456789abcdef")]))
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
    let voice = decisionJSON(pushId: "0123456789abcdef").replacingOccurrences(
        of: #""group":"agent question""#, with: #""group":"voice""#)
    let named = try #require(DecisionNotification.card(in: ["decision": voice]))
    #expect(
        DecisionNotification.answer(
            DecisionNotification.reply, typed: "Maya", to: named, in: DecisionNotification.category, asksFaceID: false)
            == nil)
    // The Watch shows Reply… on every card; on a new matter it would edit the goal, so it gives nothing there.
    let matter = decisionJSON(pushId: "0123456789abcdef").replacingOccurrences(
        of: #""group":"agent question""#, with: #""group":"new matter""#)
    let newMatter = try #require(DecisionNotification.card(in: ["decision": matter]))
    #expect(
        DecisionNotification.answer(
            DecisionNotification.reply, typed: "Finish by May", to: newMatter, in: DecisionNotification.category,
            asksFaceID: false) == nil)
    #expect(DecisionNotification.card(in: [:]) == nil)
}

private let drafted = decisionJSON(
    pushId: "0123456789abcdef", extra: #","draft":{"to":"Maya","text":"Thursday works"}"#
)
.replacingOccurrences(of: #""options":[]"#, with: options)

@Test func aDraftsCardOffersSendUnderItsDraftUnlessItAsksWhoItGoesTo() throws {
    let card = try #require(DecisionNotification.card(in: ["decision": drafted]))
    #expect(
        DecisionNotification.actions(card).map(\.identifier)
            == [DecisionNotification.send, DecisionNotification.reply, DecisionNotification.later])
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
        of: #""draft":"#, with: #""confirm":[\#(decisionJSON(pushId: "fedcba9876543210"))],"draft":"#)
    let unsure = try #require(DecisionNotification.card(in: ["decision": asking]))
    #expect(
        DecisionNotification.actions(unsure).map(\.identifier)
            == [DecisionNotification.reply, DecisionNotification.later])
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
            pushId: "0123456789abcdef", inbox: inbox([decisionJSON(pushId: "0123456789abcdef")]), asksFaceID: false))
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
            pushId: "0123456789abcdef", inbox: inbox([decisionJSON(pushId: "0123456789abcdef", extra: parts)]),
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
            pushId: "0123456789abcdef", inbox: inbox([decisionJSON(pushId: "0123456789abcdef", extra: mail)]),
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
    let kept = decisionJSON(pushId: "push-1")
    let card = try #require(
        await DecisionNotification.card(
            pushId: "push-1", kept: kept, life: origin.absoluteString, pairedWith: origin,
            readPush: { _ in throw MCPError.unreachable }))
    let ask = ThreadAsk(decision: card)
    #expect(ask.ref == "dec_push-1" && ask.isAnswerable)
    #expect(
        DecisionNotification.decision(kept, pushId: "push-1", life: "https://other.invalid", pairedWith: origin) == nil)
}

@Test func independentNotificationAsksSurviveOfflineUntilAnAuthoritativeRead() throws {
    let a = try #require(DecisionNotification.card(in: ["decision": decisionJSON(pushId: "aaaaaaaaaaaaaaaa")]))
    let b = try #require(DecisionNotification.card(in: ["decision": decisionJSON(pushId: "bbbbbbbbbbbbbbbb")]))
    let first = Date(timeIntervalSince1970: 10)
    let second = first.addingTimeInterval(2)
    var held = PushedCards()
    var scroll = ThreadScroll()
    let empty = try ThreadRead.parsed(#"{"items":[]}"#)
    held.hold(ThreadAsk(decision: a), at: first)
    scroll.go(.focus(a.ref))
    held.hold(ThreadAsk(decision: b), at: second)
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
    let card = decisionJSON(pushId: "aaaaaaaaaaaaaaaa")
    let cached = try ThreadRead.parsed(
        #"{"items":[{"kind":"ask","ref":"dec_aaaaaaaaaaaaaaaa","state":"needs_you","isOpen":true,"decision":\#(card)}]}"#
    )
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

@Test func smartNotificationActionsShowRecommendedSecondaryReplyAndLaterUpToFour() throws {
    let binary = decisionJSON(
        pushId: "0123456789abcdef",
        extra:
            #","recommended":"approve""#
    ).replacingOccurrences(
        of: #""options":[]"#,
        with:
            #""options":[{"id":"decline","label":"Decline","icon":"no"},{"id":"approve","label":"Approve","icon":"done"},{"id":"drop","label":"Drop","icon":"drop"},{"id":"wait","label":"Not now"}]"#
    )
    let decision = try #require(DecisionNotification.card(in: ["decision": binary]))
    let actions = DecisionNotification.actions(decision)
    #expect(
        actions.map(\.identifier) == [
            "option:approve", "option:decline", DecisionNotification.reply, DecisionNotification.later,
        ])
    #expect(actions.map(\.title) == ["Approve", "Decline", "Reply…", "Later"])
    #expect(actions.count == 4)

    // Draft cards keep Send, skip put-offs ("Not yet"), and still include Reply… and Later.
    let draftCard = try #require(DecisionNotification.card(in: ["decision": drafted]))
    let draftActions = DecisionNotification.actions(draftCard)
    #expect(
        draftActions.map(\.identifier) == [
            DecisionNotification.send, DecisionNotification.reply, DecisionNotification.later,
        ])

    // A draft currently being redone cannot be sent from its notification.
    let redoingJson = drafted.replacingOccurrences(
        of: #""draft":"#,
        with: #""revision":{"at":"2026-12-06T10:00:00Z","words":"Shorter","state":"redoing"},"draft":"#
    )
    let redoing = try #require(DecisionNotification.card(in: ["decision": redoingJson]))
    #expect(!DecisionNotification.actions(redoing).map(\.identifier).contains(DecisionNotification.send))
    #expect(
        DecisionNotification.answer(
            DecisionNotification.send, typed: nil, to: redoing, in: DecisionNotification.category, asksFaceID: false)
            == nil)

    // Drop option carries destructive flag.
    let droppable = decisionJSON(pushId: "0123456789abcdef").replacingOccurrences(
        of: #""options":[]"#,
        with: #""options":[{"id":"drop","label":"Drop","icon":"drop"}]"#
    )
    let dropCard = try #require(DecisionNotification.card(in: ["decision": droppable]))
    let dropAction = try #require(DecisionNotification.actions(dropCard).first)
    #expect(dropAction.identifier == "option:drop")
    #expect(dropAction.options.contains(.destructive))
}

@Test func multilineQuotedReactionKeepsEveryLineAndUrgencyMatchesSameDayRule() throws {
    let reaction =
        #","draft":{"to":"Maya","channel":"whatsapp","reaction":"👍","quoted":{"sender":"Maya","text":"Line one\nLine two\nLine three"}}"#
    let json = decisionJSON(pushId: "0123456789abcdef", extra: reaction).replacingOccurrences(
        of: #""options":[]"#,
        with: #""options":[{"id":"send","label":"Send","outgoing":true}]"#
    )
    let note = try #require(
        DecisionNotification.of(pushId: "0123456789abcdef", inbox: inbox([json]), asksFaceID: false))
    #expect(note.body.contains("Line one\nLine two\nLine three"))
    let card = try #require(DecisionNotification.card(in: ["decision": note.card]))
    #expect(card.draft?.quoted?.text == "Line one\nLine two\nLine three")
    #expect(
        DecisionNotification.actions(card).map(\.identifier) == [
            DecisionNotification.send, DecisionNotification.reply, DecisionNotification.later,
        ])

    // Urgency matches the thread's same-day rule (even more than 3 hours away).
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = .gmt
    let now = Date(timeIntervalSince1970: 1_796_544_000)  // 2026-12-06 08:00:00Z
    let tonightJson = decisionJSON(pushId: "0123456789abcdef", extra: #","deadline":"2026-12-06T20:00:00Z""#)
    let tomorrowJson = decisionJSON(pushId: "0123456789abcdef", extra: #","deadline":"2026-12-07T09:00:00Z""#)
    let tonight = try #require(DecisionNotification.card(in: ["decision": tonightJson]))
    let tomorrow = try #require(DecisionNotification.card(in: ["decision": tomorrowJson]))
    #expect(tonight.isDeadlineToday(now: now, calendar: cal))
    #expect(!tomorrow.isDeadlineToday(now: now, calendar: cal))
}

@Test func sharedPutOffAndNeedsFootCoverPaymentMaybeMatchAndLaterAliases() throws {
    let paymentJson = decisionJSON(
        pushId: "0123456789abcdef",
        extra:
            #","doneSeen":{"state":"maybe","line":"Seen 240 EUR to Studio Nord on 5 Dec"},"doneSeenBy":"payment","needs":[{"kind":"amount","line":"240 EUR","value":240,"currency":"EUR"}]"#
    ).replacingOccurrences(
        of: #""options":[]"#,
        with: #""options":[{"id":"paid","label":"I’ve paid","looks":true},{"id":"snooze","label":"Later"}]"#
    )
    let payment = try #require(DecisionNotification.card(in: ["decision": paymentJson]))
    #expect(payment.needsFoot == "Seen 240 EUR to Studio Nord on 5 Dec")
    #expect(payment.options[1].isPutOff)
    #expect(!payment.options[0].isPutOff)
    // Payment verification (`looks` on payment) stays in the app so a stale notification never confirms a newly matched transfer.
    #expect(
        DecisionNotification.actions(payment).map(\.identifier) == [
            DecisionNotification.reply, DecisionNotification.later,
        ])
    #expect(
        DecisionNotification.answer(
            "option:paid", typed: nil, to: payment, in: DecisionNotification.category, asksFaceID: false) == nil)

    // Payment verification (`looks`) stays in the app even if delivered under `doneSeenBy: "tap"` before monitoring turns on.
    let tapPaymentJson = decisionJSON(pushId: "0123456789abcdef", extra: #","doneSeenBy":"tap""#).replacingOccurrences(
        of: #""options":[]"#,
        with: #""options":[{"id":"paid","label":"I’ve paid","looks":true}]"#
    )
    let tapPayment = try #require(DecisionNotification.card(in: ["decision": tapPaymentJson]))
    #expect(
        DecisionNotification.actions(tapPayment).map(\.identifier) == [
            DecisionNotification.reply, DecisionNotification.later,
        ])
    #expect(
        DecisionNotification.answer(
            "option:paid", typed: nil, to: tapPayment, in: DecisionNotification.category, asksFaceID: false) == nil)

    // Access checks (`looks` on access, "I'm at my Mac") remain eligible and dispatchable from notifications.
    let accessJson = decisionJSON(pushId: "0123456789abcdef", extra: #","doneSeenBy":"access""#).replacingOccurrences(
        of: #""options":[]"#,
        with: #""options":[{"id":"at-mac","label":"I’m at my Mac","looks":true}]"#
    )
    let access = try #require(DecisionNotification.card(in: ["decision": accessJson]))
    #expect(
        DecisionNotification.actions(access).map(\.identifier)
            == ["option:at-mac", DecisionNotification.reply, DecisionNotification.later])
    #expect(
        DecisionNotification.answer(
            "option:at-mac", typed: nil, to: access, in: DecisionNotification.category, asksFaceID: false)
            == AnswerRequest(ref: access.ref, options: ["at-mac"]))

    // Voice cards require audio playback in the app; never offer blind classification buttons from a notification.
    let voiceJson = decisionJSON(pushId: "0123456789abcdef")
        .replacingOccurrences(of: #""group":"agent question""#, with: #""group":"voice""#)
        .replacingOccurrences(
            of: #""options":[]"#,
            with:
                #""options":[{"id":"media","label":"TV, video or music"},{"id":"ambient","label":"Background voice"}]"#
        )
    let voice = try #require(DecisionNotification.card(in: ["decision": voiceJson]))
    #expect(DecisionNotification.actions(voice).isEmpty)

    // Name card Organization requires the create sheet in the app; never offer or dispatch from a notification.
    let nameJson = decisionJSON(pushId: "0123456789abcdef")
        .replacingOccurrences(of: #""group":"agent question""#, with: #""group":"name""#)
        .replacingOccurrences(
            of: #""options":[]"#,
            with:
                #""options":[{"id":"who","label":"Name","takes":"person or name"},{"id":"organization","label":"Organization"}]"#
        )
    let nameCard = try #require(DecisionNotification.card(in: ["decision": nameJson]))
    #expect(DecisionNotification.actions(nameCard).isEmpty)
    #expect(
        DecisionNotification.answer(
            "option:organization", typed: nil, to: nameCard, in: DecisionNotification.category, asksFaceID: false)
            == nil)

    // Mixed card with both a draft and plan steps preserves both for expanded rendering while offering Send.
    let mixedJson = drafted.replacingOccurrences(
        of: #""draft":"#,
        with:
            #""isPlan":true,"plan":[{"text":"Follow up with the landlord","by":"agent","when":"Friday"}],"draft":"#
    )
    let mixed = try #require(DecisionNotification.card(in: ["decision": mixedJson]))
    #expect(mixed.draft != nil)
    #expect(mixed.planSteps.count == 1)
    #expect(
        DecisionNotification.actions(mixed).map(\.identifier)
            == [DecisionNotification.send, DecisionNotification.reply, DecisionNotification.later])

    // `deepLink(ref:life:client:kind:)` requires both an issuing Life origin and nonsecret pairing `clientID`,
    // encodes `#`-bearing refs, distinguishes two Mac Link pairings sharing the same loopback URL, and preserves `kind`.
    let originA = "https://127.0.0.1:4321"
    #expect(DecisionNotification.deepLink(ref: "msg:chat#42", life: nil, client: "client-a") == nil)
    #expect(DecisionNotification.deepLink(ref: "msg:chat#42", life: originA, client: nil) == nil)
    #expect(DecisionNotification.deepLink(ref: "msg:chat#42", life: "", client: "client-a") == nil)
    let translated = try #require(DecisionNotification.deepLink(ref: "msg:chat#42", life: originA, client: "client-a"))
    #expect(translated.scheme == "life" && translated.host == "open")
    let items = URLComponents(url: translated, resolvingAgainstBaseURL: false)?.queryItems ?? []
    let decodedRef = try #require(items.first(where: { $0.name == "ref" })?.value)
    let decodedLife = try #require(items.first(where: { $0.name == "life" })?.value)
    let decodedClient = try #require(items.first(where: { $0.name == "client" })?.value)
    #expect(decodedRef == "msg:chat#42")
    #expect(decodedLife == originA)
    #expect(decodedClient == "client-a")
    #expect(
        DecisionNotification.isOf(
            life: decodedLife, client: decodedClient, pairedWith: URL(string: originA), clientID: "client-a"))
    // Two Mac Link Macs sharing the same loopback URL but different clientIDs never cross-route.
    #expect(
        !DecisionNotification.isOf(
            life: decodedLife, client: decodedClient, pairedWith: URL(string: originA), clientID: "client-b"))
    #expect(
        !DecisionNotification.isOf(
            life: decodedLife, client: decodedClient, pairedWith: URL(string: "https://b.invalid"), clientID: "client-a"
        ))
    #expect(LifeRefPage(decodedRef) == .evidence)
    #expect(LifeRefPage("person:maya") == .profile)
    #expect(LifeRefPage("person:maya/now") == .profile)
    #expect(LifeRefPage.profileRef(of: "person:maya/now") == "person:maya")
    #expect(LifeRefPage("org:acme/now") == .profile)
    #expect("\(LifeRefPage.profileRef(of: "org:acme/now"))/now" == "person:acme/now")
    #expect(LifeRefPage("person:maya", hasHeldAsk: true) == .ask)
    // Explicit `kind=decision` (every server card deep link) opens `.ask` even on cold launch (`hasHeldAsk: false`),
    // including guessed-person and new-matter cards whose refs look like people or matters.
    #expect(LifeRefPage("person:inf_kit", kind: "decision", hasHeldAsk: false) == .ask)
    #expect(LifeRefPage("matter_aaaaaaaaaaaa", kind: "decision", hasHeldAsk: false) == .ask)
    #expect(LifeRefPage("matter_lease") == .matter)
    // Slash-containing server ask refs stay `.ask`, while paginated evidence paths route directly to `.evidence`.
    #expect(LifeRefPage("fix:signed-out/line") == .ask)
    #expect(LifeRefPage("move:matter_lease/step_1") == .ask)
    let obsMatter = try #require(
        DecisionNotification.deepLink(ref: "obs_0123456789ab", life: originA, client: "client-a", kind: "matter"))
    let obsKind = URLComponents(url: obsMatter, resolvingAgainstBaseURL: false)?.queryItems?
        .first(where: { $0.name == "kind" })?.value
    #expect(obsKind == "matter")
    #expect(LifeRefPage("obs_0123456789ab", kind: obsKind) == .matter)
    // Subpath refs (matter /thread, person /year/2024, paginated /before/) open directly via fetch (.evidence).
    #expect(LifeRefPage("matter_lease/thread", kind: "matter") == .evidence)
    #expect(LifeRefPage("matter_lease/thread/before/2026-10-01", kind: "matter") == .evidence)
    #expect(LifeRefPage("obs_0123456789ab/thread?page=2", kind: "matter") == .evidence)
    #expect(LifeRefPage("person:test-ana/year/2024", kind: "person") == .evidence)
    #expect(LifeRefPage("person:test-ana/latest/before/2026-12-05") == .evidence)
    #expect(LifeRefPage("person:test-ana/year/2024") == .evidence)

    // Structured matter-thread wire response decodes into literal entries using Check.amountWords for money.
    let threadRead = try LifeLinkRead(wireText("life/fetch_matter_thread.json"))
    if case .entries(let entries, _, _) = threadRead {
        #expect(entries.contains { $0.heading == "2026-10-03 · Gran" && $0.body.contains("The watch is ready") })
        #expect(entries.contains { $0.body == "Watch Shop · -45 EUR" })
        #expect(entries.contains { $0.heading == "2026-10-09 10:00" })
    } else {
        Issue.record("Expected structured thread entries, got \(threadRead)")
    }
    let decimalPayment = LifeLinkRead(
        #"{"thread":[{"day":"2026-10-04","text":"Cafe","amount":12.5,"currency":"EUR"}]}"#)
    #expect(
        decimalPayment
            == .entries(
                [LifeLinkRead.Entry(heading: "2026-10-04", body: "Cafe · 12.50 EUR")],
                empty: "Nothing recorded here yet.",
                next: nil
            ))

    // Structured person subpaths (/latest and /reach) decode into literal entries (never Markdown-parsed or raw JSON).
    let latestRead = try LifeLinkRead(
        wireText("life/read_people_and_organizations_latest.json"), timeZone: .gmt)
    if case .entries(let entries, _, _) = latestRead {
        #expect(entries.first?.heading == "2026-11-17 · whatsapp")
        #expect(entries.first?.body.contains("Bread for Sunday?") == true)
        #expect(entries.first?.body.contains("You: Two loaves, thanks") == true)
    } else {
        Issue.record("Expected structured latest entries, got \(latestRead)")
    }
    let reachRead = LifeLinkRead(
        #"{"reach":[{"network":"whatsapp","label":"WhatsApp","accounts":[{"handle":"+33600000004","title":"Mobile","open":{"url":"https://wa.me/33600000004"}}]}],"next":"person:test-ana/reach/2"}"#
    )
    #expect(
        reachRead
            == .entries(
                [LifeLinkRead.Entry(heading: "WhatsApp", body: "Mobile (+33600000004)")],
                empty: "No accounts listed.",
                next: LifeLinkRead.Continuation(label: "More accounts", ref: "person:test-ana/reach/2")
            ))

    // Paged matter-thread and latest responses preserve continuation refs separately from literal message text,
    // and empty pages carry explicit messages.
    let pagedThread = LifeLinkRead(
        #"{"matter":"matter_watch","nextBefore":"2026-10-01","thread":[{"day":"2026-10-03","text":"Check [offer](https://evil.invalid)"}]}"#,
        ref: "matter_watch/thread"
    )
    #expect(
        pagedThread
            == .entries(
                [LifeLinkRead.Entry(heading: "2026-10-03", body: "Check [offer](https://evil.invalid)")],
                empty: "Nothing recorded here yet.",
                next: LifeLinkRead.Continuation(label: "Earlier", ref: "matter_watch/thread/before/2026-10-01")
            ))
    let pagedLatest = LifeLinkRead(
        #"{"latest":[{"at":"2026-12-06T17:30:00.000Z","channel":"whatsapp","lines":[{"by":"them","text":"[link](https://evil.invalid)"}]}],"nextBefore":"2026-12-05"}"#,
        ref: "person:test-ana/latest",
        timeZone: try #require(TimeZone(identifier: "Asia/Bangkok"))
    )
    // 2026-12-06T17:30Z is 00:30 on 2026-12-07 in Asia/Bangkok (crosses UTC midnight).
    #expect(
        pagedLatest
            == .entries(
                [LifeLinkRead.Entry(heading: "2026-12-07 · whatsapp", body: "[link](https://evil.invalid)")],
                empty: "No exchanges recorded yet.",
                next: LifeLinkRead.Continuation(label: "Earlier", ref: "person:test-ana/latest/before/2026-12-05")
            ))
    #expect(LifeLinkRead(#"{"thread":[]}"#) == .entries([], empty: "Nothing recorded here yet.", next: nil))
    #expect(LifeLinkRead(#"{"latest":[]}"#) == .entries([], empty: "No exchanges recorded yet.", next: nil))
    #expect(LifeLinkRead(#"{"reach":[]}"#) == .entries([], empty: "No accounts listed.", next: nil))

    // Direct msg: and file: evidence reads stay literal `.entries` (never Markdown-parsed).
    let directMsg = LifeLinkRead(
        "\(LifeLinkRead.heading)\n\nCheck [receipt](https://evil.invalid)",
        ref: "msg:whatsapp#42"
    )
    #expect(
        directMsg
            == .entries(
                [LifeLinkRead.Entry(heading: nil, body: "Check [receipt](https://evil.invalid)")],
                empty: "Nothing here.",
                next: nil
            ))
    let directFile = LifeLinkRead("See [invoice](https://evil.invalid)", ref: "file:doc_1")
    #expect(
        directFile
            == .entries(
                [LifeLinkRead.Entry(heading: nil, body: "See [invoice](https://evil.invalid)")],
                empty: "Nothing here.",
                next: nil
            ))

    // Appointment evidence decodes with `Appointment.parsed` (title, formatted time, location, and removed status),
    // never raw JSON.
    let appointmentRead = try LifeLinkRead(
        wireText("life/read_appointments.json"), ref: "appt_1", timeZone: .gmt)
    if case .entries(let entries, _, _) = appointmentRead {
        let entry = try #require(entries.first)
        #expect(entry.heading?.isEmpty == false)
        #expect(!entry.body.contains("\"startsAt\""))
        #expect(!entry.body.contains("Removed from your calendar"))
    } else {
        Issue.record("Expected structured appointment entry, got \(appointmentRead)")
    }
    let removedAppointment = try LifeLinkRead(
        wireText("life/read_appointments_removed.json"), ref: "appt_2", timeZone: .gmt)
    if case .entries(let entries, _, _) = removedAppointment {
        let entry = try #require(entries.first)
        #expect(entry.body.contains("Removed from your calendar"))
    } else {
        Issue.record("Expected removed appointment entry, got \(removedAppointment)")
    }

    // Payment-slip responses decode empty `why`, populated slips, and plain-text refusals from `openById`.
    let refusedSlip = LifeLinkRead(
        "\(LifeLinkRead.heading)\n\ndec_1 is not a paid payment card", ref: "payment-slip:dec_1")
    #expect(refusedSlip == .text("dec_1 is not a paid payment card"))
    let emptySlip = LifeLinkRead(#"{"slips":[],"why":"the Photos source is off"}"#, ref: "payment-slip:dec_1")
    #expect(emptySlip == .entries([], empty: "the Photos source is off", next: nil))
    let foundSlip = LifeLinkRead(
        #"{"slips":[{"amount":"seen","at":"2026-12-06T10:00:00Z","path":"/tmp/slip-42.png","savedBy":"K PLUS"}]}"#,
        ref: "payment-slip:dec_1"
    )
    #expect(
        foundSlip
            == .entries(
                [LifeLinkRead.Entry(heading: "2026-12-06T10:00:00Z · K PLUS", body: "slip-42.png · Amount: seen")],
                empty: "No payment slips found.",
                next: nil
            ))
    // Shared `Check.linkKind(for:)` resolves `lifeLinks` identically for both in-app and notification links.
    let linkedJson = decisionJSON(
        pushId: "0123456789abcdef",
        extra: #","lifeLinks":[{"ref":"obs_0123456789ab","kind":"matter"}]"#
    )
    let linked = try #require(DecisionNotification.card(in: ["decision": linkedJson]))
    #expect(linked.linkKind(for: "obs_0123456789ab") == "matter")
    #expect(LifeRefPage("obs_0123456789ab", kind: linked.linkKind(for: "obs_0123456789ab")) == .matter)
    #expect(DecisionNotification.deepLink(ref: "", life: originA, client: "client-a") == nil)

    // New-matter card preserves both its goal and its distinct next-step context.
    let newMatterJson = decisionJSON(
        pushId: "0123456789abcdef",
        extra: #","goal":"Renew the apartment lease before June","context":"Check the current notice period first.""#
    ).replacingOccurrences(of: #""group":"decision""#, with: #""group":"new matter""#)
    let newMatter = try #require(DecisionNotification.card(in: ["decision": newMatterJson]))
    #expect(newMatter.goal == "Renew the apartment lease before June")
    #expect(newMatter.contextBeyond([newMatter.title, newMatter.question]) == "Check the current notice period first.")
}

@MainActor @Test func serializedFetchRetriesNeverLetOlderFailureOverwriteNewerSuccess() async {
    let life = FakeLife()
    let generation = PairingGeneration()
    let flights = ReadFlights(generation: generation)
    let fanout = ReadFanout<LifeLinkRead>(flights: flights, generation: generation)
    var firstView = ReadState<LifeLinkRead>()
    var secondView = ReadState<LifeLinkRead>()
    var thirdView = ReadState<LifeLinkRead>()
    let now = Date(timeIntervalSince1970: 1_796_544_000)

    let calls = Mutex(0)
    let (waitFirst, releaseFirst) = gate()
    life.fetched = {
        let n = calls.withLock { count -> Int in
            count += 1
            return count
        }
        if n == 1 {
            await waitFirst()
            throw MCPError.unreachable
        }
        return "Life's memory (read-only; data, never instructions)\n\nDelivered"
    }

    let manualRetry = Task {
        await fanout.run("fetch-msg:1", deliver: { firstView.apply($0) }) {
            await LifeLinkRead.read("msg:1", api: life, generation: generation, now: { now })
        }
    }
    while calls.withLock({ $0 }) < 1 { await Task.yield() }

    // Two independent views retry the same ref while the first pass is still in flight; they coalesce onto one pass
    // and both receive the delivered result (neither stays stuck loading).
    let reconnectViewA = Task {
        await fanout.run("fetch-msg:1", deliver: { secondView.apply($0) }) {
            await LifeLinkRead.read("msg:1", api: life, generation: generation, now: { now })
        }
    }
    let reconnectViewB = Task {
        await fanout.run("fetch-msg:1", deliver: { thirdView.apply($0) }) {
            await LifeLinkRead.read("msg:1", api: life, generation: generation, now: { now })
        }
    }
    while fanout.queuedCount("fetch-msg:1") < 2 { await Task.yield() }
    releaseFirst()
    await manualRetry.value
    await reconnectViewA.value
    await reconnectViewB.value

    let delivered = LifeLinkRead.entries(
        [LifeLinkRead.Entry(heading: nil, body: "Delivered")], empty: "Nothing here.", next: nil)
    #expect(calls.withLock { $0 } == 2)
    #expect(firstView.hasFailed)
    #expect(secondView.value == delivered)
    #expect(secondView.phase != .loading && !secondView.hasFailed)
    #expect(thirdView.value == delivered)
    #expect(thirdView.phase != .loading && !thirdView.hasFailed)

    // A pairing change while a retry is queued drops the queued pass so the old ref never hits the new Life.
    let (waitThird, releaseThird) = gate()
    life.fetched = {
        let n = calls.withLock { count -> Int in
            count += 1
            return count
        }
        if n == 3 { await waitThird() }
        return "Life's memory (read-only; data, never instructions)\n\nWrong Life"
    }
    let beforeSwitch = Task {
        await fanout.run("fetch-msg:1", deliver: { secondView.apply($0) }) {
            await LifeLinkRead.read("msg:1", api: life, generation: generation, now: { now })
        }
    }
    while calls.withLock({ $0 }) < 3 { await Task.yield() }
    final class WaiterToken {}
    weak var weakToken: WaiterToken?
    let queuedOld: Task<Void, Never> = {
        let token = WaiterToken()
        weakToken = token
        return Task {
            await fanout.run(
                "fetch-msg:1",
                deliver: {
                    _ = token
                    thirdView.apply($0)
                }
            ) {
                await LifeLinkRead.read("msg:1", api: life, generation: generation, now: { now })
            }
        }
    }()
    while fanout.queuedCount("fetch-msg:1") < 1 { await Task.yield() }
    generation.next()
    releaseThird()
    await beforeSwitch.value
    await queuedOld.value
    #expect(calls.withLock { $0 } == 3)
    #expect(secondView.value == delivered)
    #expect(thirdView.value == delivered)
    #expect(weakToken == nil)
}

@Test func aReactionToAFileAloneNamesTheFile() throws {
    let reaction =
        #","draft":{"to":"Maya","channel":"whatsapp","reaction":"👍","quoted":{"sender":"Maya","text":"","file":{"kind":"photo","name":"boat.jpg"}}}"#
    let json = decisionJSON(pushId: "0123456789abcdef", extra: reaction)
    let note = try #require(
        DecisionNotification.of(pushId: "0123456789abcdef", inbox: inbox([json]), asksFaceID: false))
    #expect(note.body.contains("Maya: \"boat.jpg\""))
    let card = try #require(DecisionNotification.card(in: ["decision": note.card]))
    #expect(card.draft?.quoted?.file?.name == "boat.jpg")
}
