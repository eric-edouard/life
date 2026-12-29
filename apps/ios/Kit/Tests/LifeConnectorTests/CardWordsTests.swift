@testable import LifeWire
import Foundation
import Testing

private func card(_ group: String, _ more: String = "") throws -> RequestForOwner {
    let json =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","group":""# + group
        + #"","title":"Is it done?","question":"Is the lease renewed?","asker":"a","options":[],"clips":[],"likelyPeople":[],"links":[]"#
        + more + "}"
    return try JSONDecoder().decode(RequestForOwner.self, from: Data(json.utf8))
}

private let said = #"{"by":"Nora","channel":"whatsapp","text":"Renew the lease"}"#
private let since = #"{"by":"Nora","channel":"whatsapp","text":"Signed it this morning"}"#

/// notification-card-body-is-the-apps: the notification draws the app's body, so the rules are one: an ending reads one
/// sentence (never its two messages), an agent's card with `said` draws none, a guessed person the message its guess
/// rests on.
@Test func aCardsWordsAreTheAppsOnEverySurface() throws {
    let ending = try card("ending", #","said":\#(said),"since":\#(since)"#)
    #expect(ending.cardWords == [.sentence("Nora wrote “Signed it this morning”. Is **Renew the lease** done?")])
    #expect(ending.leadQuestion(beside: ending.title, drawsPeople: false) == nil)
    #expect(try card("agent question", #","said":\#(said)"#).cardWords.isEmpty)
    let guessed = try card("guessed person", #","said":\#(said)"#)
    #expect(
        guessed.cardWords.map {
            switch $0 {
            case .said(let message): message.text
            default: ""
            }
        } == ["Renew the lease"])
}

/// failed-send-forgotten: the row holds Life's record until the next read, so it never says "Not sent" over a newer Send
/// that runs, went or may have gone.
@Test func aRowSaysNotSentOnlyUntilHeAnswersAgain() throws {
    let failed = try card(
        "agent question",
        #","notSent":{"at":"2026-12-29T18:34:22Z","canRetry":true,"reason":"WhatsApp isn't connected right now","wrote":null}"#
    )
    let line = "Not sent: WhatsApp isn't connected right now"
    let refused = ActionFailure(reason: "No", retry: .no, mayHaveHappened: false)
    let dropped = ActionFailure(reason: "Dropped", retry: .no, mayHaveHappened: true)
    #expect(failed.notSentLine(answer: .idle) == line)
    #expect(failed.notSentLine(answer: .failed(refused, steps: [])) == line)
    #expect(failed.notSentLine(answer: .failed(dropped, steps: [])) == nil)
    #expect(failed.notSentLine(answer: .running(steps: [], limit: nil)) == nil)
    #expect(try card("agent question").notSentLine(answer: .idle) == nil)
}

@Test func theLeadQuestionNeverRepeatsTheTitleNorThePickersPrompt() throws {
    let plain = try card("agent question")
    #expect(plain.leadQuestion(beside: "Is it done?", drawsPeople: true) == "Is the lease renewed?")
    #expect(plain.leadQuestion(beside: "Is the lease renewed?", drawsPeople: true) == nil)
    let picks = try JSONDecoder().decode(
        RequestForOwner.self,
        from: Data(
            #"{"ref":"dec_1","cardVersion":"0000000000000000","group":"agent question","title":"t","question":"Who is it?","asker":"a","options":[{"id":"p","label":"Pick","takes":"person"}],"clips":[],"likelyPeople":[],"links":[]}"#
                .utf8))
    // The app draws the people and their prompt; the notification, which draws none, asks it.
    #expect(picks.leadQuestion(beside: "t", drawsPeople: true) == nil)
    #expect(picks.leadQuestion(beside: "t", drawsPeople: false) == "Who is it?")
}

/// A draft reads the same in the app, the notification and the server's preview: no lead question, its whole reason
/// before its chat; any other card its question, then the context beyond it.
@Test func aDraftLeadsWithItsReasonOnEverySurface() throws {
    let context = #","context":"Is the lease renewed?\n\nNora asked twice.""#
    let drafted = try card("agent question", context + #","draft":{"to":"Nora","text":"Renewed."}"#)
    #expect(drafted.leadQuestion(beside: drafted.title, drawsPeople: false) == nil)
    #expect(drafted.leadContext(beside: drafted.title) == "Is the lease renewed?\n\nNora asked twice.")
    let plain = try card("agent question", context)
    #expect(plain.leadQuestion(beside: plain.title, drawsPeople: false) == "Is the lease renewed?")
    #expect(plain.leadContext(beside: plain.title) == "Nora asked twice.")
}

@Test func aCallIsItsOwnPartAndOneItCantDialARow() throws {
    let kit = #"{"kind":"call","line":"Call Kit, +33 1 99 00 12 34","name":"Kit","source":"Mail","number":"#
    let parts = try card("agent question", #","needs":[\#(kit)"+33199001234"},\#(kit)"112"}]"#).needParts
    guard parts.count == 2, case .call(let call) = parts[0] else { Issue.record("\(parts)"); return }
    #expect(call.number == "+33 1 99 00 12 34")
    #expect(parts[1] == .rows([NeedRow(glyph: .note, text: "Call Kit, +33 1 99 00 12 34")]))
}

/// call-card-one-primary: beside a call's button "I called" is a quiet pill; with no button drawn (a number the phone
/// refuses, or a payment's QR drawn instead) Life's recommendation keeps its fill.
@Test func aCallWithAButtonIsTheCardsOnePrimaryAction() throws {
    let call = #"{"kind":"call","line":"Call Kit","name":"Kit","source":"Mail","number":"#
    let qr = #"{"kind":"qr","line":"QR code","source":"Mail","payload":"p"}"#
    func pick(_ needs: String) throws -> String? {
        try card("agent question", #","recommended":"called","needs":[\#(needs)]"#).filledPick
    }
    #expect(try pick(#"\#(call)"+33199001234"}"#) == nil)
    #expect(try pick(#"\#(call)"112"}"#) == "called")
    #expect(try pick(#"\#(call)"+33199001234"},\#(qr)"#) == "called")
    #expect(try pick("") == "called")
}

@Test func theNeedsAreDrawnInOneOrder() throws {
    let needs =
        #","needs":[{"kind":"text","line":"Reference: R-7","label":"Reference","text":"R-7"},"#
        + #"{"kind":"amount","line":"4,500 THB","value":4500,"currency":"THB"},"#
        + #"{"kind":"link","line":"pay.example.com","url":"https://pay.example.com/i/1"}]"#
    let parts = try card("agent question", needs).needParts
    #expect(parts.count == 3)
    guard parts.count == 3 else { return }
    if case .link(let need) = parts[0] { #expect(need.kind == .link) } else { Issue.record("\(parts[0])") }
    if case .amount(let row) = parts[1] { #expect(row.text == "4,500 THB") } else { Issue.record("\(parts[1])") }
    let reference = NeedRow(glyph: .note, text: "Reference: R-7", action: .copy("R-7", label: "Copy Reference"))
    #expect(parts[2] == .rows([reference]))
}
