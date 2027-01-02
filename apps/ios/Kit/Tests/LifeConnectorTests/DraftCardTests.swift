@testable import LifeActions
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing
import Wire

// Plan 2026-12-18-unified-draft: one draft everywhere. The chat page reads every draft whole (`drafts[]`), the answer
// bar picks its answers by role, and one state machine says what the bar offers on every surface.

private func option(_ json: String) throws -> RequestForOwner.Option {
    try JSONDecoder.wire.decode(RequestForOwner.Option.self, from: Data(json.utf8))
}

@Test func aChatPageReadsEveryDraftWhole() throws {
    let page = try JSONDecoder.wire.decode(
        ChatPage.self, from: Data(wireText("life/read_messaging_chat_page_draft.json").utf8))
    let card = try #require(page.drafts.first)
    #expect(card.requestForOwner == "dec_000000000001" && !card.cardVersion.isEmpty)
    #expect(card.draft?.bubbleWords == ["Perfect, see you there"])
    #expect(card.handEditedAt == nil && card.bubblesByOwner.isEmpty)
}

@Test func aDraftCardCarriesItsEditAndLater() throws {
    let json = #"""
        {"requestForOwner":"dec_9","cardVersion":"v2","multiSelect":false,"options":[],
         "draft":{"to":"Ben","channel":"whatsapp","bubbles":["Hi","15h30"]},
         "handEditedAt":"2026-12-18T10:00:00Z","bubblesByOwner":[1],"laterUntil":"2026-12-19T08:00:00Z"}
        """#
    let card = try JSONDecoder.wire.decode(ChatPage.DraftCard.self, from: Data(json.utf8))
    #expect(card.handEditedAt != nil && card.bubblesByOwner == [1] && card.laterUntil != nil)
    // A draft shape this build doesn't know is no draft, never a failed page.
    let odd = #"{"requestForOwner":"dec_2","cardVersion":"v","draft":{"bubbles":3}}"#
    #expect(try JSONDecoder.wire.decode(ChatPage.DraftCard.self, from: Data(odd.utf8)).draft == nil)
}

@Test func theAnswerBarPicksItsAnswersByRoleNeverByLabel() throws {
    let send = try option(#"{"id":"send","label":"Send","outgoing":true}"#)
    let mine = try option(#"{"id":"mine","label":"Anything","role":"discard"}"#)
    let none = try option(
        #"{"id":"no-reply-3","label":"Whatever","role":"no-reply","closes":{"action":"drop","matterOutcome":"no_matter","remainingSteps":0,"steps":[],"todoItems":[]}}"#
    )
    let later = try option(#"{"id":"later","label":"Later","role":"later"}"#)
    let answers = DraftAnswers(options: [send, none, mine, later])
    #expect(answers.send == send && answers.discard == mine && answers.closes == none && answers.others.isEmpty)
    // Options Life marks as neither stay in •••.
    let drop = try option(#"{"id":"drop","label":"Discard"}"#)
    let old = DraftAnswers(options: [send, drop])
    #expect(old.discard == nil && old.closes == nil && old.others == [drop])
    // A discard that would send is never "Discard".
    let sending = try option(#"{"id":"x","label":"x","role":"discard","outgoing":true}"#)
    #expect(DraftAnswers(options: [sending]).discard == nil)
    // A card's options as Life marks them (`discards`, `role: no-reply`), whatever their words or ids.
    let handles = try option(#"{"id":"a","label":"Mine now","discards":true}"#)
    let closesReply = try option(#"{"id":"no-reply-2","label":"Leave it","role":"no-reply"}"#)
    let marked = DraftAnswers(options: [closesReply, handles, send])
    #expect(marked.discard == handles && marked.closes == closesReply && marked.send == send)
    // An answer that only closes something (no role) is never "No reply needed".
    // A put-off is picked by its role, whatever its id: never one of the other answers in •••.
    let putOff = try option(#"{"id":"hold-it-9","label":"Hold","role":"put-off"}"#)
    #expect(DraftAnswers(options: [send, putOff]).others.isEmpty)
    // An id alone never makes a put-off: `not-now` with no role is an other answer.
    let notNow = try option(#"{"id":"not-now","label":"Not now"}"#)
    #expect(DraftAnswers(options: [send, notNow]).others == [notNow])
    let closesOnly = try option(
        #"{"id":"done","label":"Done","closes":{"action":"done","matterOutcome":"no_matter","remainingSteps":0,"steps":[],"todoItems":[]}}"#
    )
    #expect(DraftAnswers(options: [closesOnly, send]).closes == nil)
}

/// Later is one tap with Life's time (#3557, SHARED-RULES §11): no `askAgainAt`, no Later and no "Not yet"; with it,
/// "Back <when>" under Later. Each answer's line comes from the wire alone, the same line the card shows.
@Test func theAnswerBarsLaterAndEffectsComeFromTheWire() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    let back = now.addingTimeInterval(3600 * 20)
    let send = try option(#"{"id":"send","label":"Send","outgoing":true}"#)
    let notYet = try option(#"{"id":"not-yet","label":"Not yet","role":"not-yet"}"#)
    let later = try option(#"{"id":"later","label":"Later","role":"later"}"#)
    let bare = DraftAnswers(options: [send, notYet, later])
    #expect(!bare.hasLater && bare.laterEffect(now: now) == nil && bare.others.isEmpty)
    let backed = DraftAnswers(options: [send, notYet, later], askAgainAt: back)
    #expect(backed.hasLater && backed.others == [notYet])
    #expect(backed.laterEffect(now: now) == LaterWords.backLine(back, now: now))
    #expect(backed.effect(of: notYet, now: now) == "Life asks again \(back.relativeDay(now: now, withTime: true))")
    // The put-off option's own time wins over the card's.
    let own = try option(#"{"id":"later","label":"Later","role":"later","askAgainAt":"2027-01-15T09:00:00Z"}"#)
    #expect(DraftAnswers(options: [send, own]).laterAt == own.askAgainAt)
    // The chat page's draft carries the card's time, so its bar offers the same Later.
    let page = try JSONDecoder.wire.decode(
        ChatPage.DraftCard.self,
        from: Data(#"{"requestForOwner":"dec_1","cardVersion":"v","askAgainAt":"2027-01-15T09:00:00Z"}"#.utf8))
    #expect(page.askAgainAt == own.askAgainAt && own.askAgainAt != nil)

    let mine = try option(#"{"id":"mine","label":"Discard","role":"discard"}"#)
    let none = try option(
        #"{"id":"no-reply-3","label":"No reply needed","role":"no-reply","closes":{"action":"drop","matterOutcome":"no_matter","remainingSteps":0,"steps":[],"todoItems":[]}}"#
    )
    let other = try option(#"{"id":"skip","label":"Skip"}"#)
    let answers = DraftAnswers(options: [send, mine, none, other])
    #expect(answers.effect(of: mine, now: now) == nil)
    #expect(answers.effect(of: none, now: now) == "Closes this. Nothing is sent.")
    // The wire says nothing: no line, never one guessed from its words.
    #expect(answers.effect(of: other, now: now) == nil)
    let unmarked = try option(#"{"id":"no-reply","label":"No reply needed"}"#)
    #expect(DraftAnswers(options: [send, unmarked]).effect(of: unmarked, now: now) == nil)
}

/// #3557's ••• rules on every draft bar, its own cases (`ModelsTests.wireDrivenEffectLinesAndOverflowClassification`):
/// beside "No reply needed" the asker's Drop and plain no are gone; without it they live in ••• alone (Drop last and
/// destructive), never promoted beside Later. The bar and the card read one rule (`RequestForOwner.overflowMenuOptions`).
@Test func theDraftBarsMoreMenuFollowsTheCardsRules() throws {
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    func options(_ json: String) throws -> [RequestForOwner.Option] {
        try JSONDecoder.wire.decode([RequestForOwner.Option].self, from: Data(json.utf8))
    }
    let send = #"{"id":"send","label":"Send","outgoing":true,"role":"send"}"#
    // `draftCard`: opaque labels classify by role; the unclosed Drop and the plain no vanish beside "No reply needed".
    let draftCard = DraftAnswers(
        options: try options(
            "[" + send + ","
                + #"{"id":"opaque-discard","label":"Custom label","role":"discard","discards":true},"#
                + #"{"id":"label-only","label":"I’ll handle it"},{"id":"label-only-no-reply","label":"No reply needed"},"#
                + #"{"id":"no-reply-2","label":"No reply needed","role":"no-reply","icon":"drop","closes":{"action":"drop","matter":{"id":"m_1","name":"Dinner with Jonas"},"matterOutcome":"closes_matter","remainingSteps":0,"steps":[{"kind":"promise","ref":"obs_1","text":"Reply"}],"todoItems":[]}},"#
                + #"{"id":"drop","label":"Don’t send","icon":"drop"},{"id":"no","label":"Skip","icon":"no","plainNo":true}]"#
        ))
    #expect(draftCard.discard?.id == "opaque-discard" && draftCard.closes?.id == "no-reply-2")
    #expect(draftCard.menu.map(\.id) == ["no-reply-2"])
    #expect(draftCard.others.map(\.id) == ["label-only", "label-only-no-reply"])
    #expect(draftCard.effect(of: try #require(draftCard.discard), now: now) == nil)
    #expect(
        draftCard.effect(of: try #require(draftCard.closes), now: now) == "Closes Dinner with Jonas. Nothing is sent.")
    #expect(draftCard.others.map { draftCard.effect(of: $0, now: now) } == [nil, nil])
    // `roleOnlyNoReply`: `role: no-reply` is "No reply needed" with no `closes` and a minted id.
    let roleOnly = DraftAnswers(
        options: try options(
            "[" + send + ","
                + #"{"id":"no-reply-2","label":"No reply needed","role":"no-reply"},{"id":"no","label":"Don’t send","icon":"no","plainNo":true}]"#
        ))
    #expect(roleOnly.closes?.id == "no-reply-2" && roleOnly.menu.map(\.id) == ["no-reply-2"] && roleOnly.others.isEmpty)
    // `draftWithClosingDrop`: the asker's closing "Drop it" is never "No reply needed", and goes beside it.
    let closingDrop = DraftAnswers(
        options: try options(
            "[" + send + ","
                + #"{"id":"drop-it","label":"Drop it","icon":"drop","ends":"step","closes":{"action":"drop","matter":{"id":"m_1","name":"Dinner with Jonas"},"matterOutcome":"keeps_matter_open","remainingSteps":1,"steps":[{"kind":"promise","ref":"obs_1","text":"Reply"}],"todoItems":[]}},"#
                + #"{"id":"discard","label":"I’ll handle it","role":"discard","discards":true},"#
                + #"{"id":"no-reply-2","label":"No reply needed","role":"no-reply","icon":"drop","closes":{"action":"drop","matter":{"id":"m_1","name":"Dinner with Jonas"},"matterOutcome":"closes_matter","remainingSteps":0,"steps":[{"kind":"promise","ref":"obs_1","text":"Reply"}],"todoItems":[]}}]"#
        ))
    #expect(closingDrop.closes?.id == "no-reply-2" && closingDrop.menu.map(\.id) == ["no-reply-2"])
    #expect(closingDrop.others.isEmpty)
    let dropIt = try #require(
        try options(
            "["
                + #"{"id":"drop-it","label":"Drop it","icon":"drop","closes":{"action":"drop","matter":{"id":"m_1","name":"Dinner with Jonas"},"matterOutcome":"keeps_matter_open","remainingSteps":1,"steps":[{"kind":"promise","ref":"obs_1","text":"Reply"}],"todoItems":[]}}"#
                + "]"
        ).first)
    #expect(closingDrop.isDrop(dropIt) && closingDrop.effect(of: dropIt, now: now) == "Drops this step. 1 step left.")
    #expect(
        closingDrop.effect(of: try #require(closingDrop.closes), now: now)
            == "Closes Dinner with Jonas. Nothing is sent.")
    // `draftPlainNoOnly` and `draftDropOnly`: without "No reply needed" they stay, in ••• alone, never beside Later.
    let plainNo = DraftAnswers(
        options: try options("[" + send + "," + #"{"id":"no","label":"Don’t send","icon":"no","plainNo":true}]"#))
    #expect(plainNo.menu.map(\.id) == ["no"] && plainNo.others.isEmpty && plainNo.closes == nil)
    let dropOnly = DraftAnswers(
        options: try options("[" + send + "," + #"{"id":"drop","label":"Don’t send","icon":"drop"}]"#))
    #expect(dropOnly.menu.map(\.id) == ["drop"] && dropOnly.others.isEmpty)
    #expect(dropOnly.menu.allSatisfy(dropOnly.isDrop))
}

@Test func theAnswerBarStateMachine() throws {
    let failed = ActionFailure(reason: "Ben wrote since", retry: .allowed, mayHaveHappened: false)
    // Open, then while Life changes it (Send waits), then under his Later.
    #expect(DraftBarState.of(action: .idle, tapped: nil, send: "send", isRedrafting: false) == .open(failure: nil))
    #expect(DraftBarState.of(action: .idle, tapped: nil, send: "send", isRedrafting: true) == .redrafting)
    let until = Date(timeIntervalSince1970: 1000)
    #expect(
        DraftBarState.of(action: .idle, tapped: nil, send: "send", isRedrafting: false, laterUntil: until)
            == .later(until: until))
    // His Send: sending, then done or may have gone; a plain not sent says why, with Try again.
    let running = ActionState<ActionProof>.running(steps: [], limit: nil)
    #expect(DraftBarState.of(action: running, tapped: "send", send: "send", isRedrafting: false) == .sending)
    #expect(
        DraftBarState.of(action: .failed(failed, steps: []), tapped: "send", send: "send", isRedrafting: false)
            == .notSent("Ben wrote since"))
    // A failed answer that sends nothing leaves every answer, with why.
    #expect(
        DraftBarState.of(action: .failed(failed, steps: []), tapped: "discard", send: "send", isRedrafting: false)
            == .open(failure: "Ben wrote since"))
    let unsure = ActionFailure(reason: "Dropped", retry: .no, mayHaveHappened: true)
    #expect(
        DraftBarState.of(action: .failed(unsure, steps: []), tapped: "send", send: "send", isRedrafting: false)
            == .mayHaveGone)
    // Someone wrote before it went: every answer is there, the card saying who (`blockedBy`); a discard Life refused
    // still says why.
    var wrote = failed
    wrote.wrote = try JSONDecoder.wire.decode(ActionFailure.Wrote.self, from: Data(#"{"by":"Ben"}"#.utf8))
    #expect(
        DraftBarState.of(action: .failed(wrote, steps: []), tapped: "send", send: "send", isRedrafting: false)
            == .open(failure: nil))
    // An answer that sends nothing spins its own pill.
    #expect(
        DraftBarState.of(action: .running(steps: [], limit: nil), tapped: "mine", send: "send", isRedrafting: false)
            == .busy(option: "mine"))
}

/// failed-send-forgotten (29 Dec 2026): after a restart nothing said that his Send had been refused. Life's own record says
/// it, with Try again, and gives way to anything newer.
@Test func aSendLifeSaysDidNotGoStaysOnTheCard() throws {
    func notSent(_ canRetry: Bool, wrote: String = "null") throws -> RequestForOwner.NotSent {
        try JSONDecoder.wire.decode(
            RequestForOwner.NotSent.self,
            from: Data(
                #"{"at":"2026-12-29T18:34:22Z","canRetry":\#(canRetry),"reason":"WhatsApp isn't connected right now","wrote":\#(wrote)}"#
                    .utf8))
    }
    func bar(
        _ notSent: RequestForOwner.NotSent?, action: ActionState<ActionProof> = .idle, tapped: String? = nil,
        isRedrafting: Bool = false, laterUntil: Date? = nil, isAnswerable: Bool = true
    ) -> DraftBarState {
        .of(
            action: action, tapped: tapped, send: "send", isRedrafting: isRedrafting, laterUntil: laterUntil,
            isAnswerable: isAnswerable, notSent: notSent)
    }
    let line = "Not sent: WhatsApp isn't connected right now"
    let failed = try notSent(true)
    #expect(bar(failed) == .notSent(line) && bar(failed).controls.contains(.tryAgain))
    // Another tap could not work: why, with no Try again.
    #expect(try bar(notSent(false)) == .open(failure: line))
    // Someone wrote first: the card says who, as when it happens.
    #expect(
        try bar(notSent(true, wrote: #"{"at":"2026-12-29T18:34:20Z","by":"Ben","text":"Wait"}"#)) == .open(failure: nil)
    )
    // His next tap, his Later, Life's rewrite and a settled card all come before it.
    #expect(bar(failed, action: .running(steps: [], limit: nil), tapped: "send") == .sending)
    let unsure = ActionFailure(reason: "Dropped", retry: .no, mayHaveHappened: true)
    #expect(bar(failed, action: .failed(unsure, steps: []), tapped: "send") == .mayHaveGone)
    let until = Date(timeIntervalSince1970: 1000)
    #expect(bar(failed, laterUntil: until) == .later(until: until))
    #expect(bar(failed, isRedrafting: true) == .redrafting)
    #expect(bar(failed, isAnswerable: false) == .done)
}

/// A mail Google refused offers its own account's sign-in beside Try again: the send that just failed first, else Life's
/// record; never from words alone, nor while the same Send is not there to try again.
@Test func aMailGoogleRefusedNamesTheAccountToSignInTo() throws {
    func stored(_ more: String, canRetry: Bool = true) throws -> RequestForOwner.NotSent {
        try JSONDecoder.wire.decode(
            RequestForOwner.NotSent.self,
            from: Data(
                #"{"at":"2027-01-02T09:00:00Z","canRetry":\#(canRetry),"reason":"Google refused access"\#(more)}"#.utf8
            ))
    }
    func bar(
        _ notSent: RequestForOwner.NotSent?, action: ActionState<ActionProof> = .idle, tapped: String? = nil,
        isAnswerable: Bool = true
    ) -> DraftBarState {
        .of(
            action: action, tapped: tapped, send: "send", isRedrafting: false, isAnswerable: isAnswerable,
            notSent: notSent)
    }
    let line = "Not sent: Google refused access"
    let kept = try stored(#","googleAddress":"ana@example.test""#)
    #expect(bar(kept) == .notSent(line, googleAddress: "ana@example.test"))
    #expect(bar(kept).controls == [.discard, .edit, .change, .tryAgain])
    // The same words without the account, and a Send that can't go again (past its deadline), offer none.
    #expect(try bar(stored("")) == .notSent(line))
    #expect(try bar(stored(#","googleAddress":"ana@example.test""#, canRetry: false)) == .open(failure: line))

    // The send that just failed speaks for itself: its own account, or none though Life's older record has one.
    var refused = ActionFailure(reason: line, retry: .allowed)
    refused.googleAddress = "ben@example.test"
    #expect(
        bar(kept, action: .failed(refused, steps: []), tapped: "send")
            == .notSent(line, googleAddress: "ben@example.test"))
    let other = ActionFailure(reason: "Mail is down", retry: .allowed)
    #expect(bar(kept, action: .failed(other, steps: []), tapped: "send") == .notSent("Mail is down"))
    #expect(
        bar(nil, action: .failed(refused, steps: []), tapped: "send", isAnswerable: false) == .notSent(line))

    // Sending, sent or maybe sent: none.
    #expect(bar(kept, action: .running(steps: [], limit: nil), tapped: "send") == .sending)
    refused.mayHaveHappened = true
    #expect(bar(kept, action: .failed(refused, steps: []), tapped: "send") == .mayHaveGone)
    #expect(bar(kept, isAnswerable: false) == .done)
}

/// A draft macOS refused to send names the app to allow, by Life's own word alone: never from the reason's words, for an
/// app this version doesn't know, or while the same Send is not there to try again.
@Test func aDraftMacOSRefusedNamesTheAppToAllow() throws {
    let line = "Not sent: Life isn’t allowed to use Messages (-1743)"
    func stored(_ target: String?, canRetry: Bool = true) throws -> RequestForOwner.NotSent {
        let more = target.map { #","automationTarget":"\#($0)""# } ?? ""
        let reason = "Life isn’t allowed to use Messages (-1743)"
        return try JSONDecoder.wire.decode(
            RequestForOwner.NotSent.self,
            from: Data(
                #"{"at":"2027-01-02T09:00:00Z","canRetry":\#(canRetry),"reason":"\#(reason)"\#(more)}"#.utf8))
    }
    func bar(
        _ notSent: RequestForOwner.NotSent?, action: ActionState<ActionProof> = .idle, tapped: String? = nil,
        isAnswerable: Bool = true
    ) -> DraftBarState {
        .of(
            action: action, tapped: tapped, send: "send", isRedrafting: false, isAnswerable: isAnswerable,
            notSent: notSent)
    }
    let kept = try stored("messages")
    #expect(bar(kept) == .notSent(line, automationTarget: .messages))
    #expect(bar(kept).controls == [.discard, .edit, .change, .tryAgain])
    #expect(try bar(stored("mail")) == .notSent(line, automationTarget: .mail))
    #expect(try bar(stored(nil)) == .notSent(line))
    #expect(try bar(stored("calendar")) == .notSent(line))
    #expect(try bar(stored("messages", canRetry: false)) == .open(failure: line))

    // The send that just failed speaks for itself, whatever Life's older record holds.
    var refused = ActionFailure(reason: line, retry: .allowed)
    refused.automationTarget = .mail
    #expect(
        bar(kept, action: .failed(refused, steps: []), tapped: "send") == .notSent(line, automationTarget: .mail))
    let other = ActionFailure(reason: "Messages is down", retry: .allowed)
    #expect(bar(kept, action: .failed(other, steps: []), tapped: "send") == .notSent("Messages is down"))
    #expect(bar(nil, action: .failed(refused, steps: []), tapped: "send", isAnswerable: false) == .notSent(line))
    #expect(bar(kept, action: .running(steps: [], limit: nil), tapped: "send") == .sending)
    refused.mayHaveHappened = true
    #expect(bar(kept, action: .failed(refused, steps: []), tapped: "send") == .mayHaveGone)
}

/// The owner's table of 23 Dec 2026 ("The draft's controls"): what stands under a draft in each state. A Send that may
/// have gone is never offered twice.
@Test func theRowUnderADraftFollowsWhereItStands() {
    #expect(DraftBarState.writing.controls == [.stop])
    #expect(DraftBarState.suggesting.controls == [.dismiss, .somethingElse])
    #expect(DraftBarState.open(failure: nil).controls == [.discard, .edit, .change, .send])
    #expect(DraftBarState.redrafting.controls == [.stop])
    #expect(DraftBarState.sending.controls.isEmpty)
    #expect(DraftBarState.notSent("WhatsApp is down").controls == [.discard, .edit, .change, .tryAgain])
    #expect(DraftBarState.partlySent("2 of 4 sent. Lena wrote since.", canSend: false).controls.isEmpty)
    #expect(DraftBarState.partlySent("2 of 4 sent. Lena wrote since.", canSend: true).controls == [.send])
    #expect(DraftBarState.mayHaveGone.controls == [.check])
    #expect(DraftBarState.done.controls.isEmpty && DraftBarState.later(until: nil).controls.isEmpty)
}

@Test func whereADraftGoesInItsWords() throws {
    let chat = DraftDestination(name: "Jonas Weber", network: "WhatsApp")
    #expect(chat.sendLabel == "Send to Jonas")
    #expect(chat.sentTo == "To Jonas Weber on WhatsApp")
    let group = DraftDestination(name: "Atelier Nord", network: "LINE", people: 6)
    #expect(group.sendLabel == "Send to group")
    let left = DraftDestination(name: "Ana, Ben", network: "LINE", people: 2)
    #expect(left.sendLabel == "Send to group")
    let mail = DraftDestination(name: "nora@example.test", network: nil, cc: "pierre@example.test")
    #expect(mail.sendLabel == "Send to nora@example.test + 1")
}

@Test func laterSaysWhenItComesBack() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    let now = Date(timeIntervalSince1970: 1_766_044_800)  // Thu 18 Dec 2025 08:00 UTC
    #expect(LaterWords.back(now.addingTimeInterval(3600 * 10), now: now, calendar: calendar).hasPrefix("today"))
    #expect(LaterWords.back(now.addingTimeInterval(3600 * 25), now: now, calendar: calendar).hasPrefix("tomorrow"))
}

/// U05 finding: "Back tomorrow 10:00" under Later and "Back tomorrow 10:00 AM" once put off were two formatters. One
/// line now, on his phone's own 12- or 24-hour clock, whatever the place draws it.
@Test func everyBackLineIsOneFormatOnHisClock() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    let now = Date(timeIntervalSince1970: 1_766_044_800)  // Thu 18 Dec 2025 08:00 UTC
    let back = now.addingTimeInterval(3600 * 26)  // Fri 10:00 UTC
    let twelve = LaterWords.backLine(back, now: now, calendar: calendar, locale: Locale(identifier: "en_US"))
    let twentyFour = LaterWords.backLine(back, now: now, calendar: calendar, locale: Locale(identifier: "en_GB"))
    #expect(twelve.hasPrefix("Back tomorrow 10:00") && twelve.contains("AM"))
    #expect(twentyFour == "Back tomorrow 10:00")
    // The answer bar, the card's Later line and the put-off state all read the same formatter.
    let answers = DraftAnswers(
        options: [], askAgainAt: back)
    #expect(answers.laterEffect(now: now) == LaterWords.backLine(back, now: now))
    // A card's own Later option says the same (`RequestForOwner.effect`), as does Life's answer once he tapped it.
    let later = try option(#"{"id":"later","label":"Later","role":"later"}"#)
    let effect = RequestForOwner.effect(
        of: later, isNoReply: false, isDrop: false, isDebt: false, askAgainAt: back, now: now)
    #expect(effect == LaterWords.backLine(back, now: now))
    let tapped = try JSONDecoder().decode(
        AnswerResult.self,
        from: Data(
            #"{"ref":"dec_1","kind":"agent question","changed":{"answer":"later","until":"2025-12-19T10:00:00Z"}}"#
                .utf8))
    let us = Locale(identifier: "en_US")
    #expect(
        tapped.changed?.askAgainLine(now: now, locale: us, timeZone: calendar.timeZone)
            == LaterWords.backLine(back, now: now, calendar: calendar, locale: us) + ".")
    #expect(
        tapped.changed?.askAgainLine(now: now, locale: Locale(identifier: "en_GB"), timeZone: calendar.timeZone)
            == "Back tomorrow 10:00.")
}

/// Review of PR B: an edited draft says whose words it is once, never "Life drafted this" over "Your own words"; the
/// matter page's "not sent" follows the send.
@Test func anEditedDraftHasOneProvenanceAndTheMatterHeaderFollowsTheSend() throws {
    let edited = DraftProvenance(isHandEdited: true, isRedrafting: false)
    #expect(edited.headerLine(delivery: .notSent) == "Your own words · not sent")
    // The header says it on the matter page; the card's chat head says nothing, so its note does.
    #expect(edited.note == "Your own words")
    let life = DraftProvenance(isHandEdited: false, isRedrafting: false)
    #expect(life.note == nil)
    #expect(life.headerLine(delivery: .notSent) == "Life’s draft · not sent")
    for went in [DraftDelivery.handed(bubbles: 1), .sent, .mayHaveGone(confirmed: 0), .partlySent(sent: 1, of: 2)] {
        #expect(life.headerLine(delivery: went) == "Life’s draft")
        #expect(edited.headerLine(delivery: went) == "Your own words")
    }
    #expect(
        DraftProvenance(isHandEdited: true, isRedrafting: true).headerLine(delivery: .notSent)
            == "Life is redrafting…")
    // The chat page's edited card is his own words.
    let page = try JSONDecoder.wire.decode(
        ChatPage.self, from: Data(wireText("life/read_messaging_chat_page_draft_edited.json").utf8))
    #expect(try #require(page.drafts.first).handEditedAt != nil)
}

/// Only a draft of words stands in as his sent bubbles; a file or a reaction stays its draft.
@Test func onlyAWordsDraftStandsInAsSentBubbles() throws {
    let card = { (draft: String) in
        try JSONDecoder.wire.decode(
            ChatPage.DraftCard.self,
            from: Data(#"{"requestForOwner":"dec_9","cardVersion":"v","options":[],"draft":\#(draft)}"#.utf8))
    }
    #expect(try card(#"{"to":"Ben","channel":"whatsapp","bubbles":["Hi","15h30"]}"#).draft?.isWordsOnly == true)
    let file = #"{"to":"Ben","channel":"whatsapp","files":[{"name":"a.jpg","size":3,"mime":"image/jpeg"}]}"#
    let proposed = try card(
        #"{"to":"Ben","channel":"whatsapp","replacesMessage":"m1","text":"Seven","quoted":{"sender":"Me","text":"Six"}}"#
    )
    #expect(proposed.draft?.replacesMessage == "m1")
    #expect(proposed.draft?.isWordsOnly == false)
    #expect(try card(file).draft?.isWordsOnly == false)
    let captioned = #"{"to":"Ben","channel":"whatsapp","text":"Look","files":[{"name":"a.jpg","size":3}]}"#
    #expect(try card(captioned).draft?.isWordsOnly == false)
    #expect(try card(#"{"to":"Ben","channel":"whatsapp","reaction":"👍"}"#).draft?.isWordsOnly == false)
}

@Test func aGuessedRecipientKeepsItsTildeOnEveryLine() throws {
    // Life's guess of who it goes to is his only sign the name may be wrong: "~ " on Send and Sent alike.
    let draft = RequestForOwner.Draft(to: "Kit Moreau", channel: "whatsapp", words: ["See you at eight"])
    let guessed = DraftDestination(draft: draft, name: "Kit Moreau", network: "WhatsApp", isGuessed: true)
    #expect(guessed.sendLabel == "Send to ~ Kit Moreau")
    #expect(guessed.sentTo == "To ~ Kit Moreau on WhatsApp")
    let known = DraftDestination(draft: draft, name: "Kit Moreau", network: "WhatsApp")
    #expect(known.sendLabel == "Send to Kit")
    // A guessed mail recipient: the same "~ ", once, on every line and on the sheet's To.
    let mail = try JSONDecoder.wire.decode(
        RequestForOwner.Draft.self,
        from: Data(
            #"{"to":"nora@example.test","from":"me@example.test","text":"Hello","cc":"pierre@example.test"}"#.utf8))
    let guessedMail = DraftDestination(draft: mail, name: "nora@example.test", network: nil, isGuessed: true)
    #expect(guessedMail.sendLabel == "Send to ~ nora@example.test + 1")
    #expect(guessedMail.sentTo == "To ~ nora@example.test")
    let to = mail.mailSheet(isRecipientGuessed: true)?.fields.first { $0.label == "To" }?.value
    #expect(to == "~ nora@example.test")
}

/// Review of #3593: the draft's Send gives way only to his edit open in the field this place shows. One left open in a
/// chat's composer never holds the card's or matter's Send (no editor, no Cancel there), nor the reverse.
@Test @MainActor func anEditOpenElsewhereNeverHoldsThisPlacesSend() throws {
    let chat = try #require(ChatPageTarget("person:ben"))
    let inChat = ThreadRequests(cache: nil)
    inChat.beginDraftEdit(.init(ref: "dec_1", title: "Dinner", matter: nil, kind: .byHand(original: ["Hi"])), in: chat)
    #expect(inChat.isEditingDraft("dec_1", in: chat))
    #expect(!inChat.isEditingDraft("dec_1"))
    #expect(!inChat.isEditingDraft("dec_2", in: chat))
    let inLife = ThreadRequests(cache: nil)
    inLife.beginDraftEdit(.init(ref: "dec_1", title: "Dinner", matter: nil, kind: .byHand(original: ["Hi"])))
    #expect(inLife.isEditingDraft("dec_1"))
    #expect(!inLife.isEditingDraft("dec_1", in: chat))
}

/// A2: a stopped root card itself never offers Send again; only the open remainder card (with `stopLine`) offers Send.
@Test func partlySentDraftOffersSendForTheRemainder() {
    var failure = ActionFailure(reason: "1 of 3 sent. Mai wrote since.", retry: .allowed)
    failure.stopped = AnswerResult.Stopped(
        sent: 1, of: 3, remainder: "dec_rem", remainderCardVersion: "v2", why: "Mai wrote since")
    let state = ActionState<ActionProof>.failed(failure, steps: [])
    let closedRootBar = DraftBarState.of(action: state, tapped: "send", send: "send", isRedrafting: false)
    #expect(closedRootBar == .partlySent("1 of 3 sent. Mai wrote since.", canSend: false))
    #expect(closedRootBar.controls.isEmpty)

    let openRemainderBar = DraftBarState.of(
        action: .idle, tapped: nil, send: "send", isRedrafting: false, stopLine: "1 of 3 sent. Mai wrote since.")
    #expect(openRemainderBar == .partlySent("1 of 3 sent. Mai wrote since.", canSend: true))
    #expect(openRemainderBar.controls == [.send])
}

/// A2: as soon as every part is confirmed while the call is still open, the bar turns `.done` (green check) at once.
@Test func allPartsConfirmedWhileRunningIsDone() {
    var state = ActionState<ActionProof>.running(steps: [], limit: nil)
    state.apply(.passed("confirmed", at: Date(timeIntervalSince1970: 1), detail: ["part": "4", "of": "4"]))
    let bar = DraftBarState.of(action: state, tapped: "send", send: "send", isRedrafting: false)
    #expect(bar == .done)
}

/// Remainder-as-card chain: walks `remainderOf` across multiple stops (counting each sent bubble once), guards against
/// cycles and missing links, handles older hosts without `remainderOf`/`stopped`, and drives `DraftBarState` natively.
@Test func remainderChainWalksStopsGuardsCyclesAndHandlesOlderHost() throws {
    func item(_ json: String) throws -> RequestThreadItem {
        try JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(json.utf8))
    }
    let rootClosed = try item(
        """
        {"ref":"dec_root","state":"settled","isOpen":false,"requestForOwner":{
          "ref":"dec_root","cardVersion":"v1","group":"agent question","title":"Reply","question":"Send?","asker":"planner",
          "clips":[],"likelyPeople":[],"links":[],"needs":[],
          "options":[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Later","role":"put-off"}],
          "draft":{"channel":"whatsapp","to":"Lena","bubbles":["B1","B2","B3","B4"]},
          "stopped":{"sent":2,"of":4,"why":"Lena wrote since"}
        }}
        """)
    let rem1Closed = try item(
        """
        {"ref":"dec_rem1","state":"settled","isOpen":false,"requestForOwner":{
          "ref":"dec_rem1","cardVersion":"v2","group":"agent question","title":"Reply","question":"Send?","asker":"planner",
          "clips":[],"likelyPeople":[],"links":[],"needs":[],"remainderOf":"dec_root",
          "options":[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Later","role":"put-off"}],
          "draft":{"channel":"whatsapp","to":"Lena","bubbles":["B3","B4"]},
          "stopped":{"sent":1,"of":2,"why":"Lena wrote again"}
        }}
        """)
    let rem2Open = try item(
        """
        {"ref":"dec_rem2","state":"needs_you","isOpen":true,"requestForOwner":{
          "ref":"dec_rem2","cardVersion":"v3","group":"agent question","title":"Reply","question":"Send?","asker":"planner",
          "clips":[],"likelyPeople":[],"links":[],"needs":[],"remainderOf":"dec_rem1",
          "options":[{"id":"send","label":"Send","outgoing":true},{"id":"wait","label":"Later","role":"put-off"}],
          "draft":{"channel":"whatsapp","to":"Lena","bubbles":["B4"]}
        }}
        """)
    let map = ["dec_root": rootClosed, "dec_rem1": rem1Closed, "dec_rem2": rem2Open]

    // 1. Multi-stop chain counts each confirmed bubble once (B1, B2, B3) and formats stop line.
    let chain = RemainderChain.of(rem2Open) { map[$0] }
    #expect(chain?.sentBubbles == ["B1", "B2", "B3"])
    #expect(chain?.stopLine(remaining: 1) == "3 of 4 sent. Lena wrote again.")

    // 2. Open remainder with stopLine shows `.partlySent` (Send only, no Later); failure before leaving offers Try again;
    //    mayHaveGone offers Check (never Send).
    let openBar = DraftBarState.of(
        action: .idle, tapped: nil, send: "send", isRedrafting: false, stopLine: chain?.stopLine(remaining: 1))
    #expect(openBar == .partlySent("3 of 4 sent. Lena wrote again.", canSend: true))
    #expect(openBar.controls == [.send])
    let notSentBar = DraftBarState.of(
        action: .failed(ActionFailure(reason: "Offline", retry: .allowed), steps: []), tapped: "send", send: "send",
        isRedrafting: false, stopLine: chain?.stopLine(remaining: 1))
    #expect(notSentBar == .notSent("Offline"))
    #expect(notSentBar.controls.contains(.tryAgain))
    let unsureBar = DraftBarState.of(
        action: .failed(ActionFailure(reason: "Lost", retry: .no, mayHaveHappened: true), steps: []), tapped: "send",
        send: "send",
        isRedrafting: false, stopLine: chain?.stopLine(remaining: 1))
    #expect(unsureBar == .mayHaveGone)
    #expect(unsureBar.controls == [.check])

    // 3. Missing link / older host (root absent): chain is nil, remainder draws alone cleanly with Send.
    #expect(RemainderChain.of(rem2Open) { $0 == "dec_rem2" ? rem2Open : nil } == nil)
    let olderHostBar = DraftBarState.of(
        action: .idle, tapped: nil, send: "send", isRedrafting: false, stopLine: nil)
    #expect(olderHostBar == .open(failure: nil))

    // 4. Cycle guard (A -> B -> A): terminates cleanly without infinite loop.
    let cycA = try item(
        """
        {"ref":"dec_a","state":"settled","isOpen":false,"requestForOwner":{
          "ref":"dec_a","cardVersion":"v1","group":"agent question","title":"R","question":"Q","asker":"planner",
          "clips":[],"likelyPeople":[],"links":[],"needs":[],"remainderOf":"dec_b","options":[],"draft":{"channel":"whatsapp","to":"Lena","bubbles":["A1"]},
          "stopped":{"sent":1,"of":2,"why":"Stop A"}
        }}
        """)
    let cycB = try item(
        """
        {"ref":"dec_b","state":"needs_you","isOpen":true,"requestForOwner":{
          "ref":"dec_b","cardVersion":"v2","group":"agent question","title":"R","question":"Q","asker":"planner",
          "clips":[],"likelyPeople":[],"links":[],"needs":[],"remainderOf":"dec_a","options":[],"draft":{"channel":"whatsapp","to":"Lena","bubbles":["B1"]}
        }}
        """)
    let cycMap = ["dec_a": cycA, "dec_b": cycB]
    let cycChain = RemainderChain.of(cycB) { cycMap[$0] }
    #expect(cycChain?.sentBubbles == ["A1"])

    // 5. Local remainder synthesis between stop and host refresh preserves hand edits.
    let openRoot = try item(
        """
        {"ref":"dec_root","state":"needs_you","isOpen":true,"requestForOwner":{
          "ref":"dec_root","cardVersion":"v1","group":"agent question","title":"Reply","question":"Send?","asker":"planner",
          "clips":[],"likelyPeople":[],"links":[],"needs":[],"options":[{"id":"send","label":"Send","outgoing":true}],
          "draft":{"channel":"whatsapp","to":"Lena","bubbles":["B1","B2","B3","B4"]}
        }}
        """)
    let stopped = AnswerResult.Stopped(
        sent: 2, of: 4, remainder: "dec_rem1", remainderCardVersion: "v2", why: "Lena wrote since")
    let pair = openRoot.stopped(
        stopped, request: AnswerRequest(ref: "dec_root", options: ["send"], cardVersion: "v1"),
        words: ["B1", "B2", "B3 edited", "B4"], at: Date(timeIntervalSince1970: 100))
    #expect(pair?.closedParent.isAnswerable == false)
    #expect(pair?.closedParent.closed?.stopped?.sent == 2)
    #expect(pair?.remainder.ref == "dec_rem1")
    #expect(pair?.remainder.requestForOwner?.cardVersion == "v2")
    #expect(pair?.remainder.requestForOwner?.remainderOf == "dec_root")
    #expect(pair?.remainder.requestForOwner?.draft?.bubbleWords == ["B3 edited", "B4"])
}

/// Thread hiding & relaunch rules: closed root is hidden ONLY when its remainder is drawn; if the remainder was
/// answered, discarded, or withdrawn, the honest end of the chain shows with never a Send; relaunch with only the host
/// read derives the chain with zero local memory.
@MainActor @Test func threadRequestsRemainderHidingAndRelaunchFromReadAlone() throws {
    let readJson = """
        {"earlier":null,"version":"v1","items":[
          {"ref":"dec_root","at":"2026-11-18T09:59:00.000Z","state":"settled","isOpen":false,"kind":"ask","requestForOwner":{
            "ref":"dec_root","cardVersion":"v1","group":"agent question","isWaitingOnOwner":false,"title":"Reply","question":"Send?","asker":"planner",
            "clips":[],"likelyPeople":[],"links":[],"needs":[],
            "options":[{"id":"send","label":"Send","outgoing":true}],
            "draft":{"channel":"whatsapp","to":"Lena","bubbles":["B1","B2","B3","B4"]},
            "answer":{"at":"2026-11-18T10:00:00.000Z","note":null,"options":["send"]},
            "stopped":{"sent":2,"of":4,"why":"Lena wrote since"}
          }},
          {"ref":"dec_rem1","at":"2026-11-18T10:00:00.000Z","state":"needs_you","isOpen":true,"kind":"ask","requestForOwner":{
            "ref":"dec_rem1","cardVersion":"v2","group":"agent question","isWaitingOnOwner":true,"title":"Reply","question":"Send?","asker":"planner",
            "clips":[],"likelyPeople":[],"links":[],"needs":[],"remainderOf":"dec_root",
            "options":[{"id":"send","label":"Send","outgoing":true}],
            "draft":{"channel":"whatsapp","to":"Lena","bubbles":["B3","B4"]}
          }}
        ]}
        """
    let read = try JSONDecoder.wire.decode(ThreadRead.self, from: Data(readJson.utf8))
    let cards = ThreadRequests(cache: nil)
    cards.read.apply(.succeeded(read, Date(timeIntervalSince1970: 100)))

    // 1. Relaunch (zero local memory): latestRef follows to rem1, chain derives B1+B2, threadRows shows rem1 ONCE (root hidden).
    #expect(cards.latestRef(from: "dec_root") == "dec_rem1")
    #expect(cards.remainderChain(of: "dec_rem1")?.sentBubbles == ["B1", "B2"])
    #expect(cards.remainderChain(of: "dec_rem1")?.stopLine(remaining: 2) == "2 of 4 sent. Lena wrote since.")
    let rowsOpen = cards.threadRows { _ in false }
    #expect(rowsOpen.map(\.ref) == ["dec_rem1"])

    // 2. If remainder is discarded (not drawn), closed root stays visible as honest end (not answerable, never a Send).
    let rowsDiscarded = cards.threadRows { $0.ref == "dec_rem1" }
    #expect(rowsDiscarded.map(\.ref) == ["dec_root"])
    #expect(rowsDiscarded.first?.isAnswerable == false)
}

/// Life's refusal of a tap on an older version names no card: it is his draft that changed.
@Test func aStaleTapIsSaidInHisWords() {
    let failure = ActionFailure(MCPError.refused("Not done: this card changed since you saw it; read it again."))
    #expect(failure.reason == ActionFailure.draftChanged && !failure.canTryAgain)
    // Never a Try again that cannot work: every answer stays, with why.
    let bar = DraftBarState.of(
        action: .failed(failure, steps: []), tapped: "send", send: "send", isRedrafting: false)
    #expect(bar == .open(failure: ActionFailure.draftChanged) && !bar.controls.contains(.tryAgain))
}

/// Once Life's read has the draft that changed, its line says what did.
@Test func aChangedDraftSaysWhatChanged() throws {
    func draft(_ fields: String) throws -> RequestForOwner.Draft {
        try JSONDecoder.wire.decode(RequestForOwner.Draft.self, from: Data("{\(fields)}".utf8))
    }
    let old = try draft(#""to":"Lena","channel":"whatsapp","text":"At six""#)
    func line(_ fields: String, isTimeChanged: Bool = false) throws -> String {
        DraftChanged.line(from: old, to: try draft(fields), isTimeChanged: isTimeChanged)
    }
    let same = #""to":"Lena","channel":"whatsapp","text":"At six""#
    #expect(
        try line(#""to":"Lena","channel":"whatsapp","text":"At seven""#) == "The message changed. Check it, then send.")
    #expect(
        try line(same + #","files":[{"name":"menu.pdf","size":3}]"#) == "The files changed. Check it, then send.")
    #expect(
        try line(#""to":"Ben","channel":"whatsapp","text":"At six""#) == "The recipient changed. Check it, then send.")
    #expect(try line(same, isTimeChanged: true) == "The time changed. Check it, then send.")
    #expect(
        try line(#""to":"Ben","channel":"whatsapp","text":"At seven""#) == "This draft changed. Check it, then send.")
    // Nothing he can see moved: never said to have changed.
    #expect(try line(same) == "Check this draft, then send.")
}

/// Pre-send failures (cancelled Face ID, out of reach, refused start) use `performAnswer(..., tap: nil)`:
/// they record `cardAnswer` for the tapped version so the card shows the reason and stays retryable,
/// while a newer version v2 still hides v1's failure.
@MainActor @Test func preSendFailureShowsOnSameVersionHidesOnV2AndRetriesCleanly() async {
    let runs = ActionRuns<String>()
    let reqV1 = AnswerRequest(ref: "dec_confirm", options: ["confirm"], cardVersion: "v1")
    await runs.performAnswer(reqV1, under: "dec_confirm", tap: nil) { emit in
        emit(.started)
        emit(.failed(ActionFailure(reason: "You cancelled. Nothing was sent.", retry: .allowed)))
    }
    #expect(runs.cardAnswer(on: "dec_confirm", version: "v1")?.request == reqV1)
    #expect(runs.cardAnswer(on: "dec_confirm", version: "v2") == nil)
    if case .failed(let failure, _) = runs["dec_confirm"] {
        #expect(failure.reason == "You cancelled. Nothing was sent.")
        #expect(failure.retry == .allowed)
    } else {
        Issue.record("Expected failed state on same version")
    }
    // Tapping again on v1 succeeds.
    await runs.performAnswer(reqV1, under: "dec_confirm", tap: "tap-2") { emit in
        emit(.started)
        emit(.succeeded(.recorded))
    }
    if case .succeeded = runs["dec_confirm"] {
        // pass
    } else {
        Issue.record("Expected retry on v1 to succeed")
    }
}

/// Second stop before any host read lands: root stops -> rem1, then rem1 stops -> rem2, all locally before a host
/// read. `rem1` must read as closed, `threadRows` must show ONE open card (`rem2`) with `"3 of 4 sent. Lena wrote again."`
/// and no duplicate refs, `keepAnswered` must close `rem2` locally, and the arriving host read must match cleanly.
@MainActor @Test func threadRequestsSecondStopBeforeHostReadShowsSingleRem2AndNoDuplicates() throws {
    let baseReadJson = """
        {"earlier":null,"version":"v1","items":[
          {"ref":"dec_root","at":"2026-11-18T09:59:00.000Z","state":"needs_you","isOpen":true,"kind":"ask","requestForOwner":{
            "ref":"dec_root","cardVersion":"v1","group":"agent question","isWaitingOnOwner":true,"title":"Reply","question":"Send?","asker":"planner",
            "clips":[],"likelyPeople":[],"links":[],"needs":[],
            "options":[{"id":"send","label":"Send","outgoing":true}],
            "draft":{"channel":"whatsapp","to":"Lena","bubbles":["B1","B2","B3","B4"]}
          }}
        ]}
        """
    let baseRead = try JSONDecoder.wire.decode(ThreadRead.self, from: Data(baseReadJson.utf8))
    let cards = ThreadRequests(cache: nil)
    cards.read.apply(.succeeded(baseRead, Date(timeIntervalSince1970: 100)))

    // Stop 1: root -> rem1
    let root = try #require(cards.ask("dec_root"))
    let stop1 = AnswerResult.Stopped(
        sent: 2, of: 4, remainder: "dec_rem1", remainderCardVersion: "v2", why: "Lena wrote since")
    cards.recordStoppedRemainder(
        parent: root, stopped: stop1,
        request: AnswerRequest(ref: "dec_root", options: ["send"], cardVersion: "v1"),
        words: ["B1", "B2", "B3", "B4"], at: Date(timeIntervalSince1970: 101))
    #expect(cards.latestRef(from: "dec_root") == "dec_rem1")
    #expect(cards.threadRows { _ in false }.map(\.ref) == ["dec_rem1"])

    // Stop 2 on rem1 BEFORE any host read: rem1 -> rem2
    let rem1 = try #require(cards.ask("dec_rem1"))
    let stop2 = AnswerResult.Stopped(
        sent: 1, of: 2, remainder: "dec_rem2", remainderCardVersion: "v3", why: "Lena wrote again")
    cards.recordStoppedRemainder(
        parent: rem1, stopped: stop2,
        request: AnswerRequest(ref: "dec_rem1", options: ["send"], cardVersion: "v2"),
        words: ["B3", "B4"], at: Date(timeIntervalSince1970: 102))

    #expect(cards.ask("dec_rem1")?.isAnswerable == false)
    #expect(cards.latestRef(from: "dec_root") == "dec_rem2")
    #expect(cards.remainderChain(of: "dec_rem2")?.sentBubbles == ["B1", "B2", "B3"])
    #expect(cards.remainderChain(of: "dec_rem2")?.stopLine(remaining: 1) == "3 of 4 sent. Lena wrote again.")
    let rows = cards.threadRows { _ in false }
    #expect(rows.map(\.ref) == ["dec_rem2"])
    #expect(rows.count == 1 && rows.first?.isAnswerable == true)

    // Completing rem2 locally via keepAnswered closes it cleanly (never stays open).
    let rem2 = try #require(cards.ask("dec_rem2"))
    cards.keepAnswered(
        rem2, by: AnswerRequest(ref: "dec_rem2", options: ["send"], cardVersion: "v3"),
        at: Date(timeIntervalSince1970: 103), pairing: cards.pairing)
    #expect(cards.ask("dec_rem2")?.isAnswerable == false)
}

/// A3 routing tests: right option & version, no option ("Something else"), card changed closes bar & sends nothing,
/// ✕/Back/another answer sets words aside and restores them on re-tap, two requests keep separate held words,
/// offline delivery queues note answers, and "Something else" is absent on every excluded card kind.
@MainActor @Test func onePlaceToTypeCardAnswerRoutingAndEligibility() throws {
    let cards = ThreadRequests(cache: nil)
    let callEdit = DraftEdit(
        ref: "dec_call", title: "Call the bike shop", matter: nil,
        kind: .answeringCard(option: "called", label: "I called"), cardVersion: "v1")
    let somethingElseEdit = DraftEdit(
        ref: "dec_call", title: "Call the bike shop", matter: nil,
        kind: .answeringCard(option: nil, label: "Something else"), cardVersion: "v1")
    let otherCardEdit = DraftEdit(
        ref: "dec_other", title: "Book train", matter: nil,
        kind: .answeringCard(option: nil, label: "Something else"), cardVersion: "v9")

    // 1. Tap "I called", type words, hit ✕ -> words set aside, bar closed, plain field untouched.
    cards.beginDraftEdit(callEdit)
    #expect(cards.draftEdit()?.isAnsweringCard == true)
    #expect(cards.draftEdit()?.answerOption == "called")
    cards.setDraftEditWords("Left a voicemail")
    cards.cancelDraftEdit()
    #expect(cards.draftEdit() == nil)

    // 2. Tap "I called" again -> words come back; switching to "Something else" keeps both separate.
    cards.beginDraftEdit(callEdit)
    #expect(cards.draftEditWords() == "Left a voicemail")
    cards.beginDraftEdit(somethingElseEdit)
    #expect(cards.draftEditWords() == "")
    cards.setDraftEditWords("Try Friday instead")

    // 3. Switching to a second open request replaces the target and sets the first aside.
    cards.beginDraftEdit(otherCardEdit)
    #expect(cards.draftEdit()?.ref == "dec_other")
    cards.setDraftEditWords("Morning train")
    cards.beginDraftEdit(somethingElseEdit)
    #expect(cards.draftEditWords() == "Try Friday instead")
    cards.beginDraftEdit(callEdit)
    #expect(cards.draftEditWords() == "Left a voicemail")

    // 4. Card version changes -> bar closes and words stay set aside (never follows v2 like a draft edit).
    cards.cardVersionChanged("dec_call", cardVersion: "v2")
    #expect(cards.draftEdit() == nil)
    var revised = callEdit
    revised.cardVersion = "v2"
    cards.beginDraftEdit(revised)
    #expect(cards.draftEditWords().isEmpty)
    cards.holdTranscript("on Friday", for: callEdit.composerKey)
    #expect(cards.draftEditWords().isEmpty)
    cards.beginDraftEdit(callEdit)
    #expect(cards.draftEditWords() == "Left a voicemail on Friday")

    let submission = try #require(cards.captureDraftEditSubmission())
    let request = AnswerRequest(ref: callEdit.ref, options: ["called"], note: cards.draftEditWords(), cardVersion: "v1")
    cards.settleCardAnswer(submission, request: request, as: .failed(ActionFailure(.notPaired), steps: []))
    #expect(cards.draftEditWords() == "Left a voicemail on Friday")
    cards.queue(request, origin: try #require(URL(string: "https://example.test")), clientID: "test", at: Date())
    cards.settleCardAnswer(submission, request: request, as: .idle)
    #expect(cards.draftEdit() == nil)
    cards.beginDraftEdit(callEdit)
    #expect(cards.draftEditWords() == "")
    cards.beginDraftEdit(somethingElseEdit)
    #expect(cards.draftEditWords() == "Try Friday instead")

    // 6. Offline rule: a note answer or "Something else" (no outgoing/verifiesOwner) queues when out of reach.
    func decodeCard(ref: String = "dec_x", needs: String = "[]", extra: String = #""draft":null"#) throws
        -> RequestForOwner
    {
        let json = """
            {"ref":"\(ref)","cardVersion":"v1","group":"agent question","title":"T","question":"Q","asker":"planner",
             "clips":[],"likelyPeople":[],"links":[],"needs":\(needs),"options":[{"id":"called","label":"I called","takes":"note"}],\(extra)}
            """
        return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
    }
    let agentQuestion = try decodeCard()
    #expect(agentQuestion.takesSomethingElse == true)
    #expect(
        SendTap.delivery(
            for: AnswerRequest(ref: "dec_x", options: [], note: "Free words", cardVersion: "v1"),
            on: agentQuestion) == .queueIfOutOfReach)
    #expect(
        SendTap.delivery(
            for: AnswerRequest(ref: "dec_x", options: ["called"], note: "Spoke to Sara", cardVersion: "v1"),
            on: agentQuestion) == .queueIfOutOfReach)

    // 7. "Something else" is absent on every excluded kind: draft, Life's own, sign-in, admin, Face ID, unlock.
    let withDraft = try decodeCard(extra: #""draft":{"channel":"whatsapp","to":"Lena","text":"Hi"}"#)
    #expect(withDraft.takesSomethingElse == false)
    let call = try decodeCard(ref: callEdit.ref)
    cards.keep(matterChecks: [withDraft, call], of: "m1")
    cards.beginDraftEdit(callEdit)
    cards.setDraftEditWords("Call back later")
    cards.reconcileMountedAskPages(mountedIDs: [], mountedRefs: [call.ref, withDraft.ref])
    #expect(cards.draftEdit() == nil)
    #expect(cards.composerRef(onMatter: [withDraft, call]) == withDraft.ref)
    cards.beginDraftEdit(callEdit)
    #expect(cards.draftEditWords() == "Call back later")
    #expect(cards.composerRef(onMatter: [withDraft, call]) == callEdit.ref)
    #expect(cards.composerRef(onMatter: [withDraft]) == nil)
    cards.beginDraftEdit(revised)
    #expect(cards.composerRef(onMatter: [call]) == nil)
    let lifesOwnJson = """
        {"ref":"dec_l","cardVersion":"v1","group":"agent question","title":"T","question":"Q","asker":"life",
         "clips":[],"likelyPeople":[],"links":[],"needs":[],"options":[]}
        """
    #expect(
        try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(lifesOwnJson.utf8)).takesSomethingElse == false)
    let signIn = try decodeCard(
        needs: #"[{"kind":"signin","line":"Sign in to bank.example","url":"https://bank.example/login"}]"#)
    #expect(signIn.takesSomethingElse == false)
    let admin = try decodeCard(
        needs: #"[{"kind":"admin","line":"Run command","commandLine":"/bin/ls"}]"#)
    #expect(admin.takesSomethingElse == false)
    let faceIdJson = """
        {"ref":"dec_f","cardVersion":"v1","group":"agent question","title":"T","question":"Q","asker":"planner",
         "clips":[],"likelyPeople":[],"links":[],"needs":[],"options":[{"id":"ok","label":"It's me","verifiesOwner":true}]}
        """
    #expect(try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(faceIdJson.utf8)).takesSomethingElse == false)
    let unlockJson = """
        {"ref":"dec_u","cardVersion":"v1","group":"agent question","title":"T","question":"Q","asker":"planner",
         "clips":[],"likelyPeople":[],"links":[],"needs":[],"options":[{"id":"unlock","label":"Unlock","unlocksHost":true}]}
        """
    #expect(try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(unlockJson.utf8)).takesSomethingElse == false)
}

// Scheduled sends (plan 2026-12-31): approved now, sent by Life at its time, with Cancel and Send now until then.

private func answered(_ json: String) throws -> ActionState<ActionProof> {
    .succeeded(.answered(try JSONDecoder.wire.decode(AnswerResult.self, from: Data(json.utf8))), steps: [])
}

@Test func aSendWithATimeAheadIsScheduledNeverSent() throws {
    let at = try #require(try? Date("2027-01-01T08:00:00Z", strategy: .iso8601))
    let state = try answered(
        #"{"ref":"dec_1","kind":"agent question","scheduledFor":"2027-01-01T08:00:00.000Z"}"#)
    let bar = DraftBarState.of(action: state, tapped: "send", send: "send", isRedrafting: false)
    #expect(bar == .scheduled(at: at) && bar.controls == [.unschedule, .sendNow])
    // Nothing went: its bubble stays a draft, and its row never settles as sent.
    #expect(DraftDelivery(state) == .notSent)
    #expect(!ThreadRequests.settles(by: AnswerRequest(ref: "dec_1", options: ["send"]), as: state))
    #expect(state.sendOutcome(to: "Ana", title: "Reply", channel: "whatsapp").word == "Scheduled.")
}

@Test func aScheduledDraftOffersCancelAndSendNow() throws {
    let at = Date(timeIntervalSince1970: 1_800_000_000)
    func bar(_ action: ActionState<ActionProof>, tapped: String?, scheduledFor: Date?) -> DraftBarState {
        DraftBarState.of(
            action: action, tapped: tapped, send: "send", isRedrafting: false, isAnswerable: false,
            scheduledFor: scheduledFor)
    }
    let cancel = AnswerRequest.unscheduleTap
    #expect(bar(.idle, tapped: nil, scheduledFor: at) == .scheduled(at: at))
    #expect(
        bar(.running(steps: [], limit: nil), tapped: cancel, scheduledFor: at) == .scheduled(at: at, isCancelling: true)
    )
    // Too late: it says so and stays as Life holds it.
    let late = ActionFailure(reason: "It is being sent", retry: .no)
    #expect(
        bar(.failed(late, steps: []), tapped: cancel, scheduledFor: at)
            == .scheduled(at: at, failure: "It is being sent"))
    #expect(bar(.running(steps: [], limit: nil), tapped: "send", scheduledFor: at) == .sending)
}

@Test func cancelAndSendNowNameWhatTheyDoOnTheWire() throws {
    func wire(_ request: AnswerRequest) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any])
    }
    let cancel = try wire(.unscheduling("dec_1"))
    #expect(cancel["unschedule"] as? Bool == true && cancel["sendAtOnce"] == nil)
    #expect((cancel["options"] as? [String])?.isEmpty == true)
    #expect(AnswerRequest.unscheduling("dec_1").changesDraft)
    var now = AnswerRequest(ref: "dec_1", options: ["send"], cardVersion: "v1")
    now.sendAtOnce = true
    #expect(try wire(now)["sendAtOnce"] as? Bool == true)
}

@Test func aNotificationNeverSendsAMessageWithATimeAhead() throws {
    func card(_ more: String) throws -> RequestForOwner {
        let json =
            #"{"ref":"dec_1","cardVersion":"v1","group":"agent question","title":"Reply","question":"Send?","#
            + #""asker":"owner","options":[{"id":"send","label":"Send","outgoing":true}],"clips":[],"#
            + #""likelyPeople":[],"links":[],"draft":{"to":"Ana","channel":"whatsapp","text":"Hi"}\#(more)}"#
        return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
    }
    let send = OwnerRequestNotification.send
    #expect(OwnerRequestNotification.answer(send, typed: nil, to: try card("")) != nil)
    let timed = try card(#","sendAt":"2027-01-01T08:00:00.000Z""#)
    #expect(OwnerRequestNotification.answer(send, typed: nil, to: timed) == nil)
    #expect(!WatchSnapshotBuilder.canSendOnWatch(timed))
}

@Test func aScheduledItemIsNoLongerWaitingOnHim() throws {
    let json =
        #"{"ref":"dec_1","isOpen":true,"state":"scheduled","requestForOwner":{"ref":"dec_1","cardVersion":"v1","#
        + #""group":"agent question","title":"Reply","question":"Send?","asker":"owner","options":[],"clips":[],"#
        + #""likelyPeople":[],"links":[],"scheduledFor":"2027-01-01T08:00:00.000Z"}}"#
    let item = try JSONDecoder.wire.decode(RequestThreadItem.self, from: Data(json.utf8))
    #expect(item.state == .scheduled && !item.isAnswerable && item.requestForOwner?.scheduledFor != nil)
    #expect(item.marker(isQueued: false) == .later)
}

@Test func theWordsSayWhenItGoes() throws {
    let calendar = Calendar.current
    let now = try #require(calendar.date(from: DateComponents(year: 2027, month: 3, day: 3, hour: 12)))
    let tomorrow = try #require(calendar.date(from: DateComponents(year: 2027, month: 3, day: 4, hour: 9)))
    #expect(ScheduleWords.goes(tomorrow, now: now) == "Goes tomorrow at 09:00")
    #expect(ScheduleWords.send("Send", at: tomorrow) == "Send at 09:00")
    #expect(ScheduleWords.dayBefore(tomorrow, now: now) == "Tomorrow")
    #expect(ScheduleWords.dayBefore(now.addingTimeInterval(3600), now: now) == "Today")
}
