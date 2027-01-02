@testable import LifeActions
@testable import LifeNotifications
@testable import LifeThreadState
@testable import LifeWire
@testable import LifeTransport
import Foundation
import UserNotifications
import Testing

import Wire

private func decoded<V: Decodable>(_ type: V.Type, _ text: String) throws -> V {
    try JSONDecoder.wire.decode(type, from: Data(text.utf8))
}

private func failed(_ send: String) throws -> ActionFailure? {
    let result = try decoded(AnswerResult.self, #"{"ref":"dec_a","kind":"answered","send":\#(send)}"#)
    guard case .failed(let failure) = LifeActions.ending(of: result) else { return nil }
    return failure
}

/// Regression: a `not sent` with no reason showed the phone's own "It was not sent." because the screen's rewrite
/// matched only Life's words; Kit now gives the card's line whole.
@Test func aNotSentWithNoReasonSaysNothingWent() throws {
    #expect(try failed(#"{"state":"not_sent"}"#)?.reason == "It did not go. Nothing was sent.")
    #expect(try failed(#"{"state":"not_sent","reason":""}"#)?.reason == "It did not go. Nothing was sent.")
    // Life sends the detail alone (`notSentOf`): the phone reads no prefix (ios-state audit #3).
    #expect(
        try failed(#"{"state":"not_sent","reason":"the bridge is down"}"#)?.reason
            == "Not sent: the bridge is down")
}

@Test func aSendThatMayHaveGoneSaysWhereToLookFirst() throws {
    let unsure = try #require(try failed(#"{"state":"may_have_gone"}"#))
    #expect(
        unsure.line(sends: true, checking: "WhatsApp")
            == "Life isn’t sure if this sent. Check WhatsApp before sending again.")
    #expect(
        unsure.line(sends: true, checking: "") == "Life isn’t sure if this sent. Check the chat before sending again.")
    let parts = try #require(try failed(#"{"state":"may_have_gone","reason":"may have gone: 1 of its 2 parts"}"#))
    #expect(
        parts.line(sends: true, checking: nil) == "may have gone: 1 of its 2 parts Check the chat before sending again."
    )
    // A reason that already says what to check is shown as is.
    let pending = try #require(try failed(#"{"state":"pending"}"#))
    #expect(pending.line(sends: true, checking: "Mail") == pending.reason)
}

/// A card that sends nothing (the Messages fix's At my Mac) never asks him to check a chat: Life's reason alone.
@Test func anAnswerThatSendsNothingNeverSaysCheckTheChat() {
    let unsure = ActionFailure(
        reason: "Life answered, but this app couldn't read it.", retry: .no, mayHaveHappened: true)
    #expect(unsure.line(sends: false) == "Life answered, but this app couldn't read it.")
}

@Test func aSendSomeoneWroteBeforeNamesThem() {
    var failure = ActionFailure(reason: "not sent: someone wrote", retry: .no)
    failure.wrote = .init(at: nil, by: "Kit Moreau", text: nil)
    #expect(failure.line(sends: true, checking: "WhatsApp") == "Kit Moreau wrote since.")
    #expect(
        ActionFailure(reason: "Life is out of reach.", retry: .allowed).line(sends: true, checking: nil)
            == "Life is out of reach.")
}

@Test func anAnswersOutcomeIsLifesWordsFirst() throws {
    let result = { (json: String) in
        ActionState<ActionProof>.succeeded(
            .answered(try decoded(AnswerResult.self, #"{"ref":"dec_a","kind":"answered",\#(json)}"#)), steps: [])
    }
    let needs = try decoded(
        [RequestForOwner.Need].self, #"[{"kind":"event","line":"Fri 10:00"}]"#)
    #expect(
        AnswerOutcome.of(try result(#""changed":{"added":{"eventId":"e1"}}"#), option: nil, needs: needs)
            == AnswerOutcome(state: .settled, line: "In your calendar · Fri 10:00"))
    for (confirmed, words) in [(true, "Popups set"), (false, "Check popups in Calendar")] {
        let saved = try result(#""changed":{"added":{"eventId":"e1","popupsConfirmed":\#(confirmed)}}"#)
        #expect(AnswerOutcome.of(saved, option: nil, needs: needs)?.line == "In your calendar · Fri 10:00 · " + words)
    }
    // A failed event says nothing here: the card's failure line does.
    #expect(
        AnswerOutcome.of(try result(#""changed":{"added":{"error":"no calendar"}}"#), option: nil, needs: nil) == nil)
    #expect(
        AnswerOutcome.of(try result(#""doneSeen":{"state":"seen","line":"Paid on Tue"}"#), option: nil, needs: nil)
            == AnswerOutcome(state: .settled, line: "Paid on Tue"))
    #expect(
        AnswerOutcome.of(try result(#""doneSeen":{"state":"not_found"}"#), option: nil, needs: nil)?.state
            == .waitingOnSomeone)
    #expect(AnswerOutcome.of(.idle, option: nil, needs: nil) == nil)
}

@Test func aReplacedCardIsFollowedToTheNewestOneKnown() throws {
    let closed = { (ref: String, by: String) in
        try decoded(
            RequestThreadItem.self,
            #"{"ref":"\#(ref)","state":"outdated","isOpen":false,"requestForOwner":{"withdrawn":{"replacedBy":"\#(by)"}}}"#
        )
    }
    let asks = [
        "a": try closed("a", "b"), "b": try closed("b", "c"),
        "c": try decoded(RequestThreadItem.self, #"{"ref":"c","state":"needs_you"}"#),
        "x": try closed("x", "y"), "y": try closed("y", "x"),
    ]
    let lookup: (String) -> RequestThreadItem? = { asks[$0] }
    #expect(RequestThreadItem.latestRef(from: "a", ask: lookup) == "c")
    // A card not read yet, or a loop, stops where it is.
    #expect(RequestThreadItem.latestRef(from: "c", ask: lookup) == "c")
    #expect(RequestThreadItem.latestRef(from: "x", ask: lookup) == "y")
    #expect(RequestThreadItem.latestRef(from: "q", ask: lookup) == "q")
}

/// Regression case `reply-header`: a reply to a closed card says how it ended from his tap on, as Life's record will.
@Test func aReplyToAClosedCardSaysHowItEnded() throws {
    func line(_ state: String, _ card: String, isOpen: Bool = false) throws -> String? {
        try decoded(
            RequestThreadItem.self,
            #"{"ref":"a","state":"\#(state)","isOpen":\#(isOpen),"requestForOwner":{\#(card)}}"#
        ).replyLine
    }
    let options = #""options":[{"id":"no","label":"Discard","discards":true},{"id":"yes","label":"Yes"}]"#
    #expect(try line("needs_you", "", isOpen: true) == nil)
    #expect(try line("settled", #""answer":{"options":["yes"]},"sent":{"at":"2026-11-18T10:00:00.000Z"}"#) == "Sent")
    #expect(try line("outdated", "") == "No longer needed")
    #expect(try line("settled", #""answer":{"options":["no"]},\#(options)"#) == "Discarded")
    #expect(try line("settled", #""answer":{"options":["yes"]},\#(options)"#) == "Answered")
    #expect(try line("settled", "") == "Done")
    // He said he paid, and Life saw it: his answer stands, and it is done.
    let cards = try JSONSerialization.jsonObject(with: Data(wireText("life/ask_request_parts.json").utf8))
    var paid = try #require((cards as? [[String: Any]])?.first)
    paid["answer"] = ["options": ["yes"]]
    paid["doneSeen"] = ["state": "seen"]
    let item = try JSONSerialization.data(
        withJSONObject: ["ref": "a", "state": "settled", "isOpen": false, "requestForOwner": paid] as [String: Any])
    #expect(try decoded(RequestThreadItem.self, String(decoding: item, as: UTF8.self)).replyLine == "Done")
}

@Test func hisNewestChangeToADraftComesFirst() throws {
    let cards = try decoded([RequestForOwner].self, wireText("life/ask_request_parts.json"))
    let match: RequestForOwner? = cards.first(where: \.isRedoing)
    let redoing = try #require(match)
    let revised = try #require(cards.first { $0.revised != nil })
    #expect(redoing.change(sent: nil) == .init(words: "Shorter, please", state: .redoing))
    #expect(revised.change(sent: nil) == .init(words: "In Thai, please", state: .changed))
    // His words on their way win over what Life last said.
    #expect(revised.change(sent: "Warmer") == .init(words: "Warmer", state: .redoing))
}

/// A sign-in card as the server sends it: its Sign in carries `signsIn` (its form answers it, never a tap), and its
/// need draws the site and the account.
@Test func aSignInCardsSignInIsItsFormAlone() throws {
    let card = try signInCard()
    let need = try #require(card.needs?.first { $0.kind == .signin })
    #expect(card.isSignIn)
    #expect(need.signInSite == "accounts.example.com")
    #expect(need.signInAccount == "work")
    #expect(need.rows.map(\.text) == ["accounts.example.com", "work"])
}

/// A sign-in card takes no words of his by any door (a password typed as words would be an ordinary answer): the card's
/// own words answer, the notification's Reply… (absent from its category and its expanded actions, refused when
/// tapped), and Sign in as a notification's one tap (neither listed nor answered). Its Later stays.
@Test func aSignInCardTakesNoWordsByAnyDoor() throws {
    let card = try signInCard()
    let note = OwnerRequestNotification.of(card, card: "{}")
    let signIn = try #require(card.options.first { $0.signsIn == true })
    // The card's words: none taken, none offered.
    #expect(!card.takesOwnWords)
    #expect(card.answer(words: "hunter2") == nil)
    #expect(card.answer(words: "hunter2", option: signIn.id) == nil)
    // The notification: its own category, Later alone; no Reply…, no Sign in.
    #expect(note.category == OwnerRequestNotification.signInCategory)
    let actions = OwnerRequestNotification.actions(card).map(\.identifier)
    #expect(!actions.contains(OwnerRequestNotification.reply))
    #expect(!actions.contains("option:\(signIn.id)"))
    #expect(actions.contains(OwnerRequestNotification.later))
    #expect(OwnerRequestNotification.answer(OwnerRequestNotification.reply, typed: "hunter2", to: card) == nil)
    #expect(OwnerRequestNotification.answer("option:\(signIn.id)", typed: nil, to: card) == nil)
    #expect(!OwnerRequestNotification.isOneTap(signIn, of: card))
    #expect(OwnerRequestNotification.answer(OwnerRequestNotification.later, typed: nil, to: card) != nil)
}

/// A site on a port of its own keeps it: the form names the origin Life signs in on, lowercased so look-alike
/// capital-I hosts (`exampIe.com`) cannot pass as `example.com` (#5109).
@Test func aSignInSiteKeepsItsPortAndLowercasesHost() throws {
    let need = try decoded(
        RequestForOwner.Need.self,
        #"{"kind":"signin","url":"https://accounts.example.com:8443/login","account":"work","line":"x"}"#)
    #expect(need.signInSite == "accounts.example.com:8443")
    let lookAlike = try decoded(
        RequestForOwner.Need.self,
        #"{"kind":"signin","url":"https://exampIe.com/login","account":"work","line":"x"}"#)
    #expect(lookAlike.signInSite == "exampie.com")
    let lookAlikePort = try decoded(
        RequestForOwner.Need.self,
        #"{"kind":"signin","url":"https://ExampIe.com:8443/login","account":"work","line":"x"}"#)
    #expect(lookAlikePort.signInSite == "exampie.com:8443")
    let plain = try decoded(RequestForOwner.Need.self, #"{"kind":"signin","url":"http://a.example.com/","line":"x"}"#)
    #expect(plain.signInSite == nil)
}

private func signInCard() throws -> RequestForOwner {
    let cards = try decoded([RequestForOwner].self, wireText("life/ask_request_parts.json"))
    return try #require(cards.first { $0.options.contains { $0.signsIn == true } })
}

/// The Mac's answer to his sign-in form decodes as the site showed it; an outcome this app doesn't know is `unknown`.
@Test func aSignInAnswerReadsWhatTheSiteShowed() throws {
    let read = { (json: String) in try JSONDecoder().decode(SiteSignIn.Answer.self, from: Data(json.utf8)) }
    #expect(try read(#"{"outcome":"codeNeeded","why":"a code"}"#) == .init(outcome: .codeNeeded, why: "a code"))
    #expect(try read(#"{"outcome":"newKind","why":"?"}"#).outcome == .unknown)
}

/// Vault 3a wire shapes: matched 1Password logins format with title and optional username, unknown sources tolerate
/// future Vault providers, and status decodes connected, disconnected and missing-op states.
@Test func aSignInMatchAndVaultStatusDecodeCleanly() throws {
    let matchesJSON =
        #"{"matches":[{"source":"1password","vaultId":"v1","itemId":"i1","itemVersion":"3","title":"Acme","username":"avery@example.com"},{"source":"future","vaultId":"v1","itemId":"i2","itemVersion":"1","title":"Other"}]}"#
    let decodedMatches = try JSONDecoder().decode(SiteSignIn.MatchesAnswer.self, from: Data(matchesJSON.utf8))
    #expect(decodedMatches.error == nil)
    #expect(decodedMatches.matches.count == 2)
    #expect(decodedMatches.matches[0].source == .onePassword)
    #expect(decodedMatches.matches[0].buttonLabel == "Sign in with 1Password · Acme · avery@example.com")
    #expect(decodedMatches.matches[1].source == .unknown)
    #expect(decodedMatches.matches[1].buttonLabel == "Sign in with 1Password · Other")

    let errorJSON = #"{"matches":[],"error":"1Password timed out."}"#
    let decodedError = try JSONDecoder().decode(SiteSignIn.MatchesAnswer.self, from: Data(errorJSON.utf8))
    #expect(decodedError.matches.isEmpty)
    #expect(decodedError.error == "1Password timed out.")

    let statusJSON =
        #"{"connected":true,"opFound":true,"opSupported":true,"opVersion":"2.30.0","vaultName":"Life Vault"}"#
    let status = try JSONDecoder().decode(VaultOnePassword.Status.self, from: Data(statusJSON.utf8))
    #expect(
        status
            == VaultOnePassword.Status(
                connected: true, opFound: true, opSupported: true, opVersion: "2.30.0", vaultName: "Life Vault"))
}

/// A Face ID check (`verifiesOwner`) is never a notification one-tap, is never queued offline, and its verified answer
/// encodes `ownerVerified: true` (omitted when nil).
@Test func aFaceIdOptionIsNotOneTapAndEncodesOwnerVerified() throws {
    let json =
        #"{"ref":"dec_faceid000001","cardVersion":"0000000000000000","group":"agent question","title":"Confirm it's you","question":"Confirm it's you?","asker":"owner","recommended":"confirm","options":[{"id":"confirm","label":"It's me","verifiesOwner":true},{"id":"decline","label":"Not me","icon":"no"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let card = try decoded(RequestForOwner.self, json)
    let confirm = try #require(card.options.first { $0.id == "confirm" })
    let decline = try #require(card.options.first { $0.id == "decline" })
    #expect(confirm.verifiesOwner == true)
    #expect(!OwnerRequestNotification.isOneTap(confirm, of: card))
    #expect(OwnerRequestNotification.isOneTap(decline, of: card))
    let actionIDs = OwnerRequestNotification.actions(card).map(\.identifier)
    #expect(!actionIDs.contains("option:confirm"))
    #expect(OwnerRequestNotification.answer("option:confirm", typed: nil, to: card) == nil)
    #expect(SendTap.isOutwardAction(confirm, on: card))
    #expect(SendTap.outOfReachReason(for: confirm, on: card) == "Confirming needs your computer.")

    let confirmReq = try #require(card.answer(confirm))
    #expect(card.verifiesOwner(for: confirmReq))
    #expect(SendTap.delivery(for: confirmReq, on: card) == .sendNow)
    let declineReq = try #require(card.answer(decline))
    #expect(!card.verifiesOwner(for: declineReq))

    let unverified = try JSONSerialization.jsonObject(with: JSONEncoder().encode(confirmReq)) as? [String: Any]
    #expect(unverified?["ownerVerified"] == nil)
    var verifiedReq = confirmReq
    verifiedReq.ownerVerified = true
    let verified = try JSONSerialization.jsonObject(with: JSONEncoder().encode(verifiedReq)) as? [String: Any]
    #expect(verified?["ownerVerified"] as? Bool == true)
}

/// An unlock ask (`unlocksHost`): decoded beside `verifiesOwner`, never a one-tap, never queued, out of reach "Unlocking
/// needs your computer."; only its Unlock pick unlocks.
@Test func anUnlockOptionUnlocksFirstAndNeedsTheComputer() throws {
    let json =
        #"{"ref":"dec_unlock000001","cardVersion":"0000000000000000","group":"agent question","title":"Unlock your computer","question":"Unlock your computer?","asker":"owner","recommended":"unlock","options":[{"id":"unlock","label":"Unlock","verifiesOwner":true,"unlocksHost":true},{"id":"decline","label":"Not now","icon":"no"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let card = try decoded(RequestForOwner.self, json)
    let unlock = try #require(card.options.first { $0.id == "unlock" })
    let decline = try #require(card.options.first { $0.id == "decline" })
    #expect(unlock.unlocksHost == true)
    #expect(decline.unlocksHost == nil)
    #expect(!OwnerRequestNotification.isOneTap(unlock, of: card))
    #expect(SendTap.isOutwardAction(unlock, on: card))
    #expect(SendTap.outOfReachReason(for: unlock, on: card) == "Unlocking needs your computer.")
    let unlockReq = try #require(card.answer(unlock))
    #expect(card.unlocksHost(for: unlockReq))
    #expect(SendTap.delivery(for: unlockReq, on: card) == .sendNow)
    #expect(!card.unlocksHost(for: try #require(card.answer(decline))))
}

/// What the app carries out itself is done on the card: a notification's tap would only send a plain answer, which Life
/// refuses. The card's other answers stay.
@Test(arguments: MCPClient.carriesOut) func aNotificationNeverOffersWhatTheAppCarriesOut(act: String) throws {
    let option = act == "open_encryption" ? #""id":"\#(act)""# : #""id":"go","\#(act)":true"#
    let json =
        #"{"ref":"dec_appact0000001","cardVersion":"0000000000000000","group":"agent question","title":"Encrypt Life's files","question":"Encrypt Life's files?","asker":"life","options":[{\#(option),"label":"Go"},{"id":"decline","label":"Not now","icon":"no"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let card = try decoded(RequestForOwner.self, json)
    #expect(card.options.map { OwnerRequestNotification.isOneTap($0, of: card) } == [false, true])
}

/// "See my computer" on an agent's card (`showsComputer`): it opens a screen in the app, so never a notification's tap,
/// never queued, and out of reach it says why; the answer beside it stays an ordinary one.
@Test func seeMyComputerIsTheAppsOwnAndNeedsTheComputer() throws {
    let json =
        #"{"ref":"dec_computer00001","cardVersion":"0000000000000000","group":"agent question","title":"Solve the check","question":"The site asks if you are human.","asker":"agt_1","options":[{"id":"see","label":"See my computer","showsComputer":true},{"id":"done","label":"Done"}],"clips":[],"likelyPeople":[],"links":[]}"#
    let card = try decoded(RequestForOwner.self, json)
    let see = try #require(card.options.first { $0.id == "see" })
    let done = try #require(card.options.first { $0.id == "done" })
    #expect(see.showsComputer == true && done.showsComputer == nil)
    #expect(!OwnerRequestNotification.isOneTap(see, of: card))
    #expect(OwnerRequestNotification.isOneTap(done, of: card))
    #expect(SendTap.isOutwardAction(see, on: card))
    #expect(SendTap.outOfReachReason(for: see, on: card) == "Seeing it needs your computer.")
}

/// A public page's CAPTCHA is its own step on the card: no row, no cream option, and leaving the site is its one answer.
@Test func aCaptchaCardOffersToSolveItOrLeaveTheSite() throws {
    let card = try decoded(
        RequestForOwner.self,
        #"{"ref":"dec_00000000ca9c","at":"2026-11-18T10:00:00.000Z","asker":"planner","kind":"agent question","group":"agent question","title":"example.com is showing a CAPTCHA","question":"Solve it?","recommended":"skip","cardVersion":"v1","isWaitingOnOwner":true,"clips":[],"likelyPeople":[],"links":[],"options":[{"id":"skip","label":"Skip this site"}],"needs":[{"kind":"browser","mode":"captcha","browser":"web_0123456789abcdef","site":"example.com","line":"CAPTCHA on example.com"}]}"#
    )
    #expect(card.captchaSite == "example.com")
    #expect(card.browserPageSite == nil)
    #expect(card.needParts.isEmpty)
    #expect(card.filledPick == nil)
    #expect(!card.takesSomethingElse)
    // Its notification and the Watch: Skip alone, never Later or a Reply, for a page that waits only minutes.
    #expect(OwnerRequestNotification.of(card, card: "").category == OwnerRequestNotification.whoCategory)
    #expect(OwnerRequestNotification.actions(card).map(\.identifier) == ["option:skip"])
    #expect(OwnerRequestNotification.onlyInLife(card) == nil)
    #expect(OwnerRequestNotification.answer(OwnerRequestNotification.later, typed: nil, to: card) == nil)
    #expect(OwnerRequestNotification.answer(OwnerRequestNotification.reply, typed: "ok", to: card) == nil)
}

/// A handed-over checkout card (`kind: "browser", mode: "page"`): keeps answers quiet (`Open checkout` is primary) and
/// identifies the single plain completion option (`I paid`).
@Test func aBrowserPageCardIdentifiesItsSiteAndPlainDoneOption() throws {
    let card = try decoded(
        RequestForOwner.self,
        #"{"ref":"dec_00000000c0ec","at":"2026-11-18T10:00:00.000Z","asker":"planner","kind":"agent question","group":"agent question","title":"Pay €42 at shop.example","question":"Finish checkout?","recommended":"paid","cardVersion":"v1","isWaitingOnOwner":true,"clips":[],"likelyPeople":[],"links":[],"options":[{"id":"paid","label":"I paid"},{"id":"no","label":"Didn’t pay","plainNo":true},{"id":"see","label":"See my computer","showsComputer":true}],"needs":[{"kind":"browser","mode":"page","browser":"web_0123456789abcdef","site":"shop.example","line":"Checkout on shop.example"}]}"#
    )
    #expect(card.browserPageSite == "shop.example")
    #expect(card.captchaSite == nil)
    #expect(card.needParts.isEmpty)
    #expect(card.filledPick == nil)
    #expect(!card.takesLater)
    let presentation = BrowserTurnPresentation(card: card, site: "shop.example")
    #expect(presentation.done?.id == "paid")
    #expect(presentation.doneTitle == "Marked as paid")
}

@Test func signInWithoutAskingIsOffUnlessTheComputerSaysSoAndIsAskedByItsSwitch() throws {
    func status(_ extra: String) throws -> VaultOnePassword.Status {
        try JSONDecoder().decode(
            VaultOnePassword.Status.self,
            from: Data(#"{"connected":true,"opFound":true,"opSupported":true\#(extra)}"#.utf8))
    }
    #expect(try !status("").autoSignIn)
    #expect(try status(#","autoSignIn":true"#).autoSignIn)
    let sent = try JSONEncoder().encode(VaultOnePassword.AutoSignIn(enabled: true))
    #expect(String(bytes: sent, encoding: .utf8) == #"{"enabled":true}"#)
}

@Test func aSignInLifeMadeByItselfSaysSo() throws {
    func closed(via: String, title: String) throws -> RequestThreadItem {
        let json = #"""
            {"ref":"dec_1","isOpen":false,"state":"settled","requestForOwner":{"ref":"dec_1",
            "cardVersion":"0000000000000000","group":"agent question","title":"\#(title)","question":"Sign in?",
            "asker":"agent","needs":[{"kind":"signin","line":"Sign in","url":"https://example.com/login"}],
            "options":[{"id":"signin","label":"Sign in","signsIn":true}],"clips":[],"likelyPeople":[],"links":[],
            "answer":{"options":["signin"],"via":"\#(via)"}}}
            """#
        return try JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(json.utf8))
    }
    #expect(
        try closed(via: "auto", title: "November invoice").autoSignInLine
            == "Signed in to example.com for November invoice")
    #expect(try closed(via: "auto", title: "").autoSignInLine == "Signed in to example.com")
    #expect(try closed(via: "connector", title: "November invoice").autoSignInLine == nil)
}

/// Only a handed-over page's https address opens in his own browser: never another scheme, nor a CAPTCHA's.
@Test func aCheckoutAddressIsTakenOnlyOverHttpsAndOnAPage() throws {
    func address(_ mode: String, _ url: String) throws -> URL? {
        try decoded(
            RequestForOwner.self,
            #"{"ref":"dec_00000000c0ec","at":"2026-11-18T10:00:00.000Z","asker":"planner","kind":"agent question","group":"agent question","title":"Pay €42 at shop.example","question":"Finish checkout?","cardVersion":"v1","isWaitingOnOwner":true,"clips":[],"likelyPeople":[],"links":[],"options":[{"id":"paid","label":"I paid"}],"needs":[{"kind":"browser","mode":"\#(mode)","browser":"web_0123456789abcdef","site":"shop.example","checkoutUrl":\#(url),"line":"Page on shop.example"}]}"#
        ).browserCheckoutURL
    }
    let cart = "https://shop.example/cart/12345:1"
    #expect(try address("page", "\"\(cart)\"")?.absoluteString == cart)
    #expect(try address("page", #""HTTPS://shop.example/c""#) != nil)
    #expect(try address("captcha", "\"\(cart)\"") == nil)
    for refused in [
        #""http://shop.example/c""#, #""javascript:alert(1)""#, #""file:///etc/hosts""#, #""https:""#, #""""#, "7",
        "null",
    ] {
        #expect(try address("page", refused) == nil, "\(refused)")
    }
}
