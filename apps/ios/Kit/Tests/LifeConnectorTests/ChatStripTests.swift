@testable import LifeWire
import Foundation
import Testing
import Wire

/// A draft as the card carries it, from its JSON fields.
private func draft(_ fields: String) throws -> RequestForOwner.Draft {
    try JSONDecoder.wire.decode(RequestForOwner.Draft.self, from: Data(#"{"to":"Halden house",\#(fields)}"#.utf8))
}

private func message(_ who: String, _ text: String, at: String = "2026-11-12T09:00:00.000Z") -> String {
    let ref = who == "me" ? "person:me" : "person:inf_\(who.lowercased())"
    return #"{"at":"\#(at)","sender":{"kind":"person","name":"\#(who) Keller","ref":"\#(ref)"},"text":"\#(text)"}"#
}

private var utc: Calendar {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .gmt
    return calendar
}

@Test func aGroupNamesEachRunOfItsSendersAndHisOwnLinesAreHis() throws {
    let lines = try draft(
        #""text":"Tuesday then","recent":[\#(message("Idris", "The supplier can deliver Tuesday")),"#
            + #"\#(message("Idris", "Or Wednesday")),\#(message("me", "Tuesday is better")),"#
            + #"\#(message("Nora", "Tuesday works", at: "2026-11-13T08:00:00.000Z"))]"#
    ).chatLines(calendar: utc)
    #expect(lines.map(\.isMine) == [false, false, true, false])
    // Over the first bubble of each run, in the sender's colour; never over his own.
    #expect(
        lines.map(\.sender) == [
            .init(name: "Idris", tone: 0), nil, nil, .init(name: "Nora", tone: 1),
        ])
    // A day divider only where the day changes.
    #expect(lines.map(\.newDay) == [nil, nil, nil, utc.date(from: DateComponents(year: 2026, month: 11, day: 13))])
}

@Test func aOneToOneChatNamesNobody() throws {
    let lines = try draft(#""text":"Yes","recent":[\#(message("Jun", "Signed?")),\#(message("me", "Soon"))]"#)
        .chatLines(calendar: utc)
    #expect(lines.allSatisfy { $0.sender == nil })
}

@Test func aRepliedOrReactedMessageIsNeverPlacedAmongTheLastOnesOnlyShownAsStamped() throws {
    // Nothing on `recent` proves which message `onMessage` named: an older one, a twin, a prefix, or his own.
    let recent =
        #""recent":[\#(message("Ben", "OK, tomorrow")),\#(message("Camille", "OK")),"#
        + #"\#(message("Camille", "OK")),\#(message("me", "I can be there"))]"#
    for quoted in [
        #"{"sender":"+33600000002","text":"OK"}"#,  // identical to two of them, or an older "OK" of Ana's
        #"{"sender":"+33600000002","text":"OK, tom"}"#,  // a prefix of Ben's
        #"{"sender":"+33600000009","text":"I can be there"}"#,  // his own older message
    ] {
        for kind in [#""reaction":"👍""#, #""text":"Sure""#] {
            let draft = try draft(#"\#(kind),"quoted":\#(quoted),\#(recent)"#)
            let lines = draft.chatLines(calendar: utc)
            #expect(lines.map(\.text) == ["OK, tomorrow", "OK", "OK", "I can be there"])
            #expect(lines.map(\.isMine) == [false, false, false, true])
        }
    }
    // A card asked before `recent` has no lines, only its stamped quote.
    #expect(try draft(#""text":"Fine","quoted":{"sender":"Camille","text":"See you"}"#).chatLines(calendar: utc) == [])
}

@Test func theMentionsTheDraftNamesAreCutOutOfItsWords() throws {
    let runs = try draft(#""text":"@Idris let's say Tuesday, @Nora too","mentions":[{"name":"Idris"},{"name":"Nora"}]"#)
        .textRuns
    #expect(runs.map(\.text) == ["@Idris", " let's say Tuesday, ", "@Nora", " too"])
    #expect(runs.map(\.isMention) == [true, false, true, false])
    #expect(try draft(#""text":"No one""#).textRuns.map(\.isMention) == [false])
    // A name only whole, as the send links it: `@Ann` is the second one, never the start of `@Anna`.
    let whole = try draft(#""text":"@Anna, then @Ann","mentions":[{"name":"Ann"}]"#).textRuns
    #expect(whole.map(\.text) == ["@Anna, then ", "@Ann"])
    #expect(whole.map(\.isMention) == [false, true])
    // The send tests the one UTF-16 unit after a name: half of a pair is no letter, so `@Ann𠮷` holds a whole `@Ann`.
    let paired = try draft(#""text":"@Ann𠮷, then @Ann","mentions":[{"name":"Ann"}]"#).textRuns
    #expect(paired.map(\.text) == ["@Ann", "𠮷, then @Ann"])
    #expect(paired.map(\.isMention) == [true, false])
    // Code unit for code unit, as the send's `indexOf`: a decomposed `é` is not the `é` it names.
    let decomposed = try draft(#""text":"@Cafe\u0301, then @Café","mentions":[{"name":"Café"}]"#).textRuns
    #expect(decomposed.map(\.text) == ["@Cafe\u{301}, then ", "@Café"])
    #expect(decomposed.map(\.isMention) == [false, true])
    // A mention the send would not find ends the search there.
    #expect(try draft(#""text":"@Anna only","mentions":[{"name":"Ann"}]"#).textRuns.map(\.isMention) == [false])
    // Combining mark after a mention splits a grapheme cluster: building attributed runs never walks past string bounds.
    let combining: String = "@Cafe\u{301}"
    let combiningRuns: [RequestForOwner.Draft.TextRun] = try draft(
        #""text":"@Cafe\u0301","mentions":[{"name":"Cafe"}]"#
    ).textRuns
    #expect(combiningRuns.map(\.text) == ["@Cafe", "\u{301}"])
    #expect(combiningRuns.map(\.isMention) == [true, false])
    var words: AttributedString = .init()
    for run in combiningRuns {
        var part: AttributedString = .init(run.text)
        if run.isMention { part.inlinePresentationIntent = .stronglyEmphasized }
        words.append(part)
    }
    #expect(String(words.characters) == combining)
}

@Test func theBubbleShowsTheSendFromItsProofOnly() throws {
    let step = { (id: String, passed: Bool) in ActionStep(id: id, passedAt: passed ? epoch : nil) }
    let running = { (steps: [ActionStep]) in ActionState<ActionProof>.running(steps: steps, limit: nil) }
    #expect(DraftDelivery(.idle) == .notSent)
    #expect(DraftDelivery(running([step("chat_checked", true), step("handed", false)])) == .notSent)
    #expect(DraftDelivery(running([step("handed", true), step("confirmed", false)])) == .handed(bubbles: 1))
    #expect(DraftDelivery(running([step("handed", true), step("confirmed", true)])) == .sent)
    let result = { (json: String) in
        ActionProof.answered(try JSONDecoder.wire.decode(AnswerResult.self, from: Data(json.utf8)))
    }
    // An answer recorded with nothing sent (`send` absent): no ticks, and no "Sent." over it.
    let recorded = try result(#"{"ref":"dec_1","kind":"agent question"}"#)
    #expect(DraftDelivery(.succeeded(recorded, steps: [])) == .notSent)
    #expect(!recorded.isSent)
    // A repeat of an answered send gets its first result with no steps streamed: two ticks, and nothing still asking.
    let replayed = ActionState<ActionProof>.succeeded(
        try result(#"{"ref":"dec_1","kind":"agent question","send":{"state":"sent"}}"#), steps: [])
    #expect(DraftDelivery(replayed) == .sent)
    // "Asking Life" only while a request runs: never once answered, nor before it starts.
    #expect(!replayed.isRunning && running([]).isRunning && !ActionState<ActionProof>.idle.isRunning)
    // A dropped stream never said: it may have gone. Life's own "not sent" is not sent.
    let dropped = ActionState<ActionProof>.failed(ActionFailure(.streamDropped), steps: [step("handed", false)])
    #expect(DraftDelivery(dropped) == .mayHaveGone(confirmed: 0))
    // Confirmed in the chat, then the answer lost: it is sent.
    let confirmedThenDropped = ActionState<ActionProof>.failed(
        ActionFailure(.streamDropped), steps: [step("handed", true), step("confirmed", true)])
    #expect(DraftDelivery(confirmedThenDropped) == .sent)
    // …so his tap went through. Unconfirmed, the same drop did not.
    #expect(confirmedThenDropped.isConfirmed(isSend: true) && !dropped.isConfirmed(isSend: true))
    // Not a send: a dropped answer is never confirmed by a send's ticks.
    #expect(!confirmedThenDropped.isConfirmed(isSend: false))
    // Confirmed, then the request timed out: its result says "Sent." too, and offers no retry (the buttons' `.sent`).
    let confirmedThenTimedOut = ActionState<ActionProof>.failed(
        ActionFailure(reason: "No answer", retry: .allowed, mayHaveHappened: true),
        steps: [step("handed", true), step("confirmed", true)])
    #expect(DraftDelivery(confirmedThenTimedOut) == .sent && DraftDelivery(confirmedThenTimedOut).word == "Sent.")
    #expect(DraftDelivery(dropped).word == "May have gone.")
    #expect(DraftDelivery(.failed(ActionFailure(reason: "Someone wrote", retry: .no), steps: [])) == .notSent)
}

@Test func aMailDraftIsTheOneThatNamesHisAddress() throws {
    #expect(try draft(#""text":"Signed.","from":"me@example.test","subject":"Re: Lease""#).isMail)
    #expect(try !draft(#""text":"Signed.""#).isMail)
}

@Test func anOlderMailCardKeepsItsGuessItsQuoteAndItsFile() throws {
    // Asked before `recent`, to someone Life only guesses, with a file: the legacy mail card.
    let guess =
        #"{"ref":"guess_1","cardVersion":"0000000000000000","group":"guessed person","title":"Who","question":"Who?","asker":"life","options":[],"#
        + #""clips":[],"likelyPeople":[],"links":[]}"#
    let card = try JSONDecoder.wire.decode(
        RequestForOwner.self,
        from: Data(
            (#"{"ref":"dec_mail","cardVersion":"0000000000000000","group":"agent question","title":"Lease","question":"Send this to Helene?","asker":"agent_service","#
                + #""options":[],"clips":[],"likelyPeople":[],"links":[],"confirm":[\#(guess)],"draft":{"to":"Helene","#
                + #""channel":"mail","from":"me@example.test","subject":"Re: Lease","text":"Signed.","#
                + #""files":[{"name":"lease.pdf","size":640000,"mime":"application/pdf"}],"#
                + #""quoted":{"sender":"helene@example.test","subject":"Lease","text":"Can you send it back?"}}}"#)
                .utf8))
    let sheet = try #require(card.mailSheet)
    #expect(sheet.thread == .init(sender: "helene@example.test", at: nil, text: "Can you send it back?"))
    #expect(sheet.fields.map(\.label) == ["From", "To", "Subject"])
    #expect(sheet.fields.map(\.value) == ["me@example.test", "~ Helene", "Re: Lease"])
    #expect(card.draft?.files?.first?.size == 640000)
}

@Test func aCardThatReplacesAnOlderDraftSaysWhich() throws {
    let card = { (replaces: String) in
        try JSONDecoder.wire.decode(
            RequestForOwner.self,
            from: Data(
                (#"{"ref":"dec_2","cardVersion":"0000000000000000","group":"agent question","title":"Reply","question":"Send this?","asker":"agent_service","#
                    + #""options":[],"clips":[],"likelyPeople":[],"links":[],"replaces":\#(replaces),"#
                    + #""draft":{"to":"Jun","text":"Tonight"}}"#).utf8))
    }
    #expect(try card(#""dec_1""#).replaces == "dec_1")
    #expect(try card("null").replaces == nil)
}

@Test func aChatDividerComparesEachMessagesOwnLocalDay() throws {
    let recent = #"""
        {"to":"Home","recent":[
          {"at":"2026-11-12T17:30:00.000Z","timeZone":"Asia/Bangkok","sender":{"kind":"person","name":"Kim","ref":"person:kim"}},
          {"at":"2026-11-13T08:00:00.000Z","timeZone":"Europe/Paris","sender":{"kind":"person","name":"Kim","ref":"person:kim"}},
          {"at":"2026-11-13T18:00:00.000Z","timeZone":"Asia/Bangkok","sender":{"kind":"person","name":"Kim","ref":"person:kim"}}]}
        """#
    let lines = try JSONDecoder.wire.decode(RequestForOwner.Draft.self, from: Data(recent.utf8)).chatLines(
        calendar: utc)
    #expect(lines.map(\.timeZone) == ["Asia/Bangkok", "Europe/Paris", "Asia/Bangkok"])
    #expect(lines.map { $0.newDay != nil } == [false, false, true])
}

@Test func mailSheetStripsSubjectPrefixAndKeepsRicherBodyTextWhileKeepingTimestamp() throws {
    // Apple Mail `Re: Devis` subject line + distinct resolved sender display name (`Helene` vs raw address).
    let raw = #"""
        {"ref":"dec_mail_quote","cardVersion":"0000000000000000","group":"agent question","title":"Devis","question":"Send reply?","asker":"agent_service",
         "options":[],"clips":[],"likelyPeople":[],"links":[],
         "draft":{"to":"helene@example.test","channel":"mail","from":"me@example.test","subject":"Re: Devis","text":"Agreed.",
           "quoted":{"sender":"helene@example.test","subject":"Devis","text":"Re: Devis\n\nFirst line of quote\nSecond line with terms"},
           "recent":[{"at":"2026-12-06T09:15:00.000Z","timeZone":"Europe/Paris",
             "sender":{"kind":"person","name":"Helene","ref":"person:helene"},"text":"First line of quote"}]}}
        """#
    let card = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(raw.utf8))
    let sheet = try #require(card.mailSheet)
    #expect(sheet.thread?.sender == "Helene")
    #expect(sheet.thread?.text == "First line of quote\nSecond line with terms")
    #expect(sheet.thread?.at != nil)
    #expect(sheet.thread?.timeZone == "Europe/Paris")

    // Quote clipped at 300 UTF-16 units inside `Re: ` + a 320-char subject (ending on a space at unit 300) falls back to `recent`.
    let longSubject = String(repeating: "Quarterly contract renewal update ", count: 10)  // 340 chars
    let clippedQuote = String(("Re: " + longSubject).prefix(299)) + " "  // 300 UTF-16 units, 299 after trim
    let clippedSubjectRaw = #"""
        {"ref":"dec_mail_long","cardVersion":"0000000000000000","group":"agent question","title":"Update","question":"Send reply?","asker":"agent_service",
         "options":[],"clips":[],"likelyPeople":[],"links":[],
         "draft":{"to":"helene@example.test","channel":"mail","from":"me@example.test","subject":"Re: Long subject","text":"Got it.",
           "quoted":{"sender":"helene@example.test","subject":"\#(longSubject)","text":"\#(clippedQuote)"},
           "recent":[{"at":"2026-12-06T09:15:00.000Z","timeZone":"Europe/Paris",
             "sender":{"kind":"person","name":"Helene","ref":"person:helene"},"text":"Hi, please confirm the revised delivery schedule for Tuesday."}]}}
        """#
    let clippedCard = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(clippedSubjectRaw.utf8))
    let clippedSheet = try #require(clippedCard.mailSheet)
    #expect(clippedSheet.thread?.sender == "Helene")
    #expect(clippedSheet.thread?.text == "Hi, please confirm the revised delivery schedule for Tuesday.")

}

@Test internal func mailSheetPreservesBodyTextAndRemovesRepeatedGmailSubjects() throws {
    // Legacy body-only quote mentioning the subject word mid-sentence is preserved intact.
    let legacyRaw = #"""
        {"ref":"dec_mail_legacy","cardVersion":"0000000000000000","group":"agent question","title":"Lease","question":"Send reply?","asker":"agent_service",
         "options":[],"clips":[],"likelyPeople":[],"links":[],
         "draft":{"to":"helene@example.test","channel":"mail","from":"me@example.test","subject":"Re: lease","text":"Signed.",
           "quoted":{"sender":"helene@example.test","subject":"lease","text":"The lease terms are acceptable."}}}
        """#
    let legacyCard = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(legacyRaw.utf8))
    let legacySheet = try #require(legacyCard.mailSheet)
    #expect(legacySheet.thread?.sender == "helene@example.test")
    #expect(legacySheet.thread?.text == "The lease terms are acceptable.")

    // Gmail reply with `Re:` in both `quoted.subject` and `quoted.text` strips the repeated subject line.
    let gmailRaw = #"""
        {"ref":"dec_mail_gmail","cardVersion":"0000000000000000","group":"agent question","title":"Invoice","question":"Send reply?","asker":"agent_service",
         "options":[],"clips":[],"likelyPeople":[],"links":[],
         "draft":{"to":"helene@example.test","channel":"gmail","from":"me@example.test","subject":"Re: The invoice","text":"Thanks.",
           "quoted":{"sender":"helene@example.test","subject":"Re: The invoice","text":"Re: The invoice\nDone."}}}
        """#
    let gmailCard = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(gmailRaw.utf8))
    let gmailSheet = try #require(gmailCard.mailSheet)
    #expect(gmailSheet.thread?.text == "Done.")

    // Short legacy reply that is a prefix of the subject (under 300 UTF-16 units) is preserved intact.
    let shortReplyRaw = #"""
        {"ref":"dec_mail_short","cardVersion":"0000000000000000","group":"agent question","title":"Budget","question":"Send reply?","asker":"agent_service",
         "options":[],"clips":[],"likelyPeople":[],"links":[],
         "draft":{"to":"helene@example.test","channel":"mail","from":"me@example.test","subject":"Re: Approved budget","text":"Great.",
           "quoted":{"sender":"helene@example.test","subject":"Approved budget","text":"Approved"}}}
        """#
    let shortReplyCard = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(shortReplyRaw.utf8))
    let shortReplySheet = try #require(shortReplyCard.mailSheet)
    #expect(shortReplySheet.thread?.text == "Approved")
}

/// Regression case `draft-to-copy-has-copy-mark` (#2856): a draft Life can't send into its chat carries why, so the card
/// draws a copy mark on each bubble; a draft it sends carries none.
@Test func aDraftToCopyCarriesWhyLifeCantSendIt() throws {
    #expect(
        try draft(#""text":"Sunday","sendBlocked":"LINE isn't on this Mac""#).sendBlocked == "LINE isn't on this Mac")
    #expect(try draft(#""text":"Sunday""#).sendBlocked == nil)
}

@Test("other-message-files-open") func receivedFilesDecodeChatTokens() throws {
    let value = try draft(
        #""recent":[{"id":"imessage:one","at":"2026-12-09T12:00:00.000Z","sender":{"kind":"person","name":"Ana","ref":"person:ana"},"file":{"kind":"photo","name":"photo.jpg","token":"cf_recent"}}],"quoted":{"sender":"Ana","text":"","file":{"kind":"photo","name":"photo.jpg","token":"cf_quote"}}"#
    )
    #expect(value.recent?.first?.file?.token == "cf_recent")
    #expect(value.quoted?.file?.token == "cf_quote")
}

/// A2: Handed-over bubbles stay dashed until confirmed; 2 of 4 confirmed then connection lost keeps 2 solid and 3 & 4 dashed.
@Test func bubblesTurnSolidOnlyWhenConfirmedAndKeepCountOnDrop() {
    let at = Date(timeIntervalSince1970: 0)
    var state = ActionState<ActionProof>.running(steps: [], limit: nil)
    state.apply(.passed("handed", at: at, detail: ["part": "1", "of": "4"]))
    #expect(DraftDelivery(state).isDrafted(bubble: 0))

    state.apply(.passed("confirmed", at: at.addingTimeInterval(1), detail: ["part": "1", "of": "4"]))
    state.apply(.passed("handed", at: at.addingTimeInterval(2), detail: ["part": "2", "of": "4"]))
    state.apply(.passed("confirmed", at: at.addingTimeInterval(3), detail: ["part": "2", "of": "4"]))
    state.apply(.passed("handed", at: at.addingTimeInterval(4), detail: ["part": "3", "of": "4"]))
    let mid = DraftDelivery(state)
    #expect(!mid.isDrafted(bubble: 0))
    #expect(!mid.isDrafted(bubble: 1))
    #expect(mid.isDrafted(bubble: 2))
    #expect(mid.isDrafted(bubble: 3))

    state.apply(.failed(ActionFailure(.streamDropped)))
    let dropped = DraftDelivery(state)
    #expect(!dropped.isDrafted(bubble: 0))
    #expect(!dropped.isDrafted(bubble: 1))
    #expect(dropped.isDrafted(bubble: 2))
    #expect(dropped.isDrafted(bubble: 3))
}

/// A1: Running actions never produce header outcomes (no "Looking in your bank…" / "Checking your computer…" pop-in).
@Test func answerOutcomeProducesNoRunningHeaderLine() throws {
    let looks = try JSONDecoder.wire.decode(
        RequestForOwner.Option.self, from: Data(#"{"id":"paid","label":"I’ve paid","looks":true}"#.utf8))
    let show = try JSONDecoder.wire.decode(
        RequestForOwner.Option.self,
        from: Data(#"{"id":"show","label":"Show on my computer","role":"show-on-computer"}"#.utf8))
    let running = ActionState<ActionProof>.running(steps: [], limit: nil)
    #expect(AnswerOutcome.of(running, option: looks, needs: nil, doneSeenBy: .access) == nil)
    #expect(AnswerOutcome.of(running, option: show, needs: nil) == nil)
}
