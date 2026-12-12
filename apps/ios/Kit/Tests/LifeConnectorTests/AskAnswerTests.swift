@testable import LifeActions
@testable import LifeThreadState
@testable import LifeWire
import Foundation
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
    #expect(try failed(#"{"state":"not_sent","reason":"not sent:"}"#)?.reason == "It did not go. Nothing was sent.")
    #expect(
        try failed(#"{"state":"not_sent","reason":"not sent: the bridge is down"}"#)?.reason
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
        [RequestForOwner.Need].self, #"[{"kind":"event","line":"Fri 10:00"},{"kind":"apify","line":"Prices"}]"#)
    #expect(
        AnswerOutcome.of(try result(#""changed":{"added":{"eventId":"e1"}}"#), option: nil, needs: needs)
            == AnswerOutcome(state: .settled, line: "In your calendar · Fri 10:00"))
    #expect(
        AnswerOutcome.of(try result(#""changed":{"ran":{"runId":"r1"}}"#), option: nil, needs: needs)
            == AnswerOutcome(state: .running, line: "Running · Prices"))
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
            #"{"ref":"\#(ref)","state":"outdated","isOpen":false,"decision":{"withdrawn":{"replacedBy":"\#(by)"}}}"#)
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

@Test func hisNewestChangeToADraftComesFirst() throws {
    let cards = try decoded([RequestForOwner].self, wireText("life/ask_decision_parts.json"))
    let match: RequestForOwner? = cards.first(where: \.isRedoing)
    let redoing = try #require(match)
    let revised = try #require(cards.first { $0.revised != nil })
    #expect(redoing.change(sent: nil) == .init(words: "Shorter, please", state: .redoing))
    #expect(revised.change(sent: nil) == .init(words: "In Thai, please", state: .changed))
    // His words on their way win over what Life last said.
    #expect(revised.change(sent: "Warmer") == .init(words: "Warmer", state: .redoing))
}
