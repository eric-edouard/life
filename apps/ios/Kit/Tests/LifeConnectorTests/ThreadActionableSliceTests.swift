@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing
import UserNotifications
import Wire

// Plan 2026-12-24-conversation-requests (D1–D4 first actionable thread slice):
// - Independent approaches carry `isIndependent == true`; replies attached to an explicit answer stay in that turn.
// - One live revision per replacement chain across standalone `threadRows` and grouped `CardRow.resolved`.
// - Complete short drafts act in place via the shared `DraftCard`; long drafts require in-place expansion before
//   approval; stale, withdrawn, guessed-recipient, or check-gated drafts defer to the full request screen.
// - Ordinary links remain intact; only directly attached draft destinations suppress duplicate inline links.

private let sliceNow = Date(timeIntervalSince1970: 1_766_500_000)

private func draftItemJSON(
    ref: String,
    cardVersion: String = "v1",
    state: String = "needs_you",
    isOpen: Bool = true,
    waits: Bool = true,
    title: String = "Reply to Dinner group",
    question: String = "Send this reply?",
    context: String? = "Avery asked about dessert. You offered to bring it earlier.",
    to: String = "Dinner group",
    channel: String? = "whatsapp",
    bubbles: [String]? = ["I can bring the dessert. Does 7 still work?"],
    chatKey: String? = "group-1",
    from: String? = nil,
    replaces: String? = nil,
    replacedBy: String? = nil,
    extraRequestFields: String = "",
    extraClosedFields: String = ""
) -> String {
    let contextPart = context.map { #","context":\#(jsonString($0))"# } ?? ""
    let channelPart = channel.map { #","channel":\#(jsonString($0))"# } ?? ""
    let fromPart = from.map { #","from":\#(jsonString($0))"# } ?? ""
    let bubblesJSON = bubbles.map { list in
        "[" + list.map(jsonString).joined(separator: ",") + "]"
    }
    let bubblesPart = bubblesJSON.map { #","bubbles":\#($0)"# } ?? ""
    let networkIdentityPart: String =
        if let chatKey, let channel {
            #","networkIdentity":{"network":\#(jsonString(channel)),"chat":\#(jsonString(chatKey)),"name":\#(jsonString(to))}"#
        } else {
            ""
        }
    let replacesPart = replaces.map { #","replaces":\#(jsonString($0))"# } ?? ""
    let replacedByPart = replacedBy.map { #","replacedBy":\#(jsonString($0))"# } ?? ""
    if !isOpen {
        let closedBody = #"{"title":\#(jsonString(title))\#(extraClosedFields)}"#
        return
            #"{"kind":"ask","ref":\#(jsonString(ref)),"at":"2026-12-24T10:00:00.000Z","state":\#(jsonString(state)),"isOpen":false,"requestForOwner":\#(closedBody)}"#
    }
    let requestBody =
        #"{"ref":\#(jsonString(ref)),"cardVersion":\#(jsonString(cardVersion)),"isWaitingOnOwner":\#(waits),"group":"agent question","#
        + #""title":\#(jsonString(title)),"question":\#(jsonString(question)),"asker":"agent","options":[{"id":"send","label":"Send","outgoing":true},{"id":"discard","label":"Discard","role":"discard"}],"#
        + #""clips":[],"likelyPeople":[],"links":[],"needs":[]"#
        + contextPart + networkIdentityPart + replacesPart + replacedByPart + extraRequestFields
        + #","draft":{"to":\#(jsonString(to))\#(channelPart)\#(fromPart)\#(bubblesPart)}}"#
    return
        #"{"kind":"ask","ref":\#(jsonString(ref)),"at":"2026-12-24T10:00:00.000Z","state":\#(jsonString(state)),"isOpen":true,"requestForOwner":\#(requestBody)}"#
}

private func jsonString(_ value: String) -> String {
    let data = (try? JSONEncoder().encode(value)) ?? Data("\"\"".utf8)
    return String(decoding: data, as: UTF8.self)
}

private func parsedItem(_ json: String) throws -> RequestThreadItem {
    try #require(ThreadRead.parsed(#"{"items":[\#(json)]}"#).cards.first)
}

@MainActor @Test func threadRowsAndGroupedRowsResolveToOneLiveRevision() throws {
    let cards = ThreadRequests(cache: nil)
    let olderOpen = draftItemJSON(ref: "dec_1", cardVersion: "v1", replacedBy: "dec_2")
    let newerLive = draftItemJSON(ref: "dec_2", cardVersion: "v2", replaces: "dec_1")
    let orphanReplaced = draftItemJSON(ref: "dec_stale", cardVersion: "v1", replacedBy: "dec_missing")
    let read = try ThreadRead.parsed(#"{"items":[\#(olderOpen),\#(newerLive),\#(orphanReplaced)]}"#)
    cards.read.apply(.succeeded(read, sliceNow))

    #expect(cards.latestRef(from: "dec_1") == "dec_2")
    #expect(cards.threadRows { _ in false }.map(\.ref) == ["dec_2"])

    // Grouped `items` rows deduplicate superseded refs to the single live revision without dropping matters.
    let resolved = CardRow.resolved(
        [.ask("dec_1"), .ask("dec_2"), .matter("m_1"), .ask("dec_1")],
        latestRef: cards.latestRef(from:)
    )
    #expect(resolved == [.ask("dec_2"), .matter("m_1")])
    let listed = try #require(try parsedItem(olderOpen).requestForOwner)
    cards.beginDraftEdit(
        DraftEdit(
            ref: "dec_2", title: "Call", matter: "m_1", kind: .answeringCard(option: "called", label: "Called"),
            cardVersion: "v2"))
    #expect(cards.composerRef(onMatter: [listed]) == "dec_2")
}

/// Regression `thread-rows-cost` (29 Dec 2026): each row scanned every card for a remainder, so a long thread froze up to
/// a second as it scrolled. Four times the cards may cost about four times the work, never sixteen.
@MainActor @Test func threadRowsCostGrowsWithTheCardsNotTheirSquare() throws {
    func cost(of count: Int) throws -> Duration {
        let items = (0..<count).map { draftItemJSON(ref: "dec_\($0)", cardVersion: "v1") }.joined(separator: ",")
        let cards = ThreadRequests(cache: nil)
        cards.read.apply(.succeeded(try ThreadRead.parsed(#"{"items":[\#(items)]}"#), sliceNow))
        #expect(cards.threadRows { _ in false }.count == count)
        let clock = ContinuousClock()
        return try #require((0..<5).map { _ in clock.measure { _ = cards.threadRows { _ in false } } }.min())
    }
    let ratio = try cost(of: 1200) / cost(of: 300)
    #expect(ratio < 9, "1200 cards cost \(ratio) times 300")
}

@Test func independentApproachesCarrySeparatorFlagWhileExplicitRepliesStayInTurn() throws {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = try #require(TimeZone(identifier: "UTC"))
    let draftV2 = try parsedItem(draftItemJSON(ref: "dec_2", cardVersion: "v2", replaces: "dec_1"))
    let at = try #require(draftV2.at)

    // Unrelated turn above: independent arrival gets the From Life separator and leaves links intact.
    var unrelated = ThreadEntry(id: UUID(), at: at - 60, words: "How does weather work?", key: "", phase: .answered)
    unrelated.refs = ["matter_other"]
    unrelated.answer = "See [Forecast](life:matter_other) and [site](https://example.test)."
    let independentTimeline = ThreadTimeline(
        entries: [unrelated], lateReplies: { _ in [] }, calendar: calendar, requests: [draftV2])
    guard case .turn(let unrelatedTurn, _, _, _) = independentTimeline.lines[0],
        case .request(let arrived, _, _, let isIndependent) = independentTimeline.lines[1]
    else {
        Issue.record("expected turn followed by request")
        return
    }
    #expect(arrived.ref == "dec_2")
    #expect(isIndependent)
    #expect(unrelatedTurn.draftDestinations.isEmpty)

    // Explicit turn that created/referenced the earlier revision `dec_1`: replacement `dec_2` stays attached to
    // that turn (`isIndependent == false`), suppresses duplicate draft links, and leaves ordinary links alone.
    var explicit = ThreadEntry(id: UUID(), at: at - 5, words: "Draft a reply", key: "", phase: .answered)
    explicit.refs = ["dec_1", "matter_keep"]
    explicit.answer = "Prepared [reply](life:dec_1) for [dinner](life:matter_keep)."
    let attachedTimeline = ThreadTimeline(
        entries: [explicit], lateReplies: { _ in [] }, calendar: calendar, requests: [draftV2])
    guard case .turn(let explicitTurn, _, _, _) = attachedTimeline.lines[0],
        case .request(_, _, _, let attachedIndependent) = attachedTimeline.lines[1]
    else {
        Issue.record("expected explicit turn followed by attached request")
        return
    }
    #expect(!attachedIndependent)
    #expect(explicitTurn.draftDestinations == ["dec_1"])
    #expect(!explicitTurn.draftDestinations.contains("matter_keep"))
}

@Test func completeShortDraftIsImmediatelyActionableAndLongDraftRequiresExpansion() throws {
    let shortChat = try parsedItem(draftItemJSON(ref: "dec_short", chatKey: "group-1"))
    let shortEval = ThreadRequestPresentation.evaluate(ask: shortChat, latestRef: "dec_short")
    guard case .inlineDraft(let info) = shortEval else {
        Issue.record("expected short draft to be inline actionable")
        return
    }
    #expect(info.ref == "dec_short")
    #expect(info.cardVersion == "v1")
    #expect(info.reason == "Avery asked about dessert. You offered to bring it earlier.")
    #expect(info.recipientName == "Dinner group")
    #expect(info.channelName == "WhatsApp")
    #expect(!info.isMail)
    #expect(info.chatTarget != nil)
    #expect(!info.needsExpansionBeforeApproval)

    // Mail draft has optional nil chatTarget and Mail channel.
    let mail = try parsedItem(
        draftItemJSON(
            ref: "dec_mail", to: "nora@example.test", channel: nil, chatKey: nil, from: "owner@example.test"))
    guard case .inlineDraft(let mailInfo) = ThreadRequestPresentation.evaluate(ask: mail, latestRef: "dec_mail") else {
        Issue.record("expected short mail draft to be inline actionable")
        return
    }
    #expect(mailInfo.isMail)
    #expect(mailInfo.channelName == "Mail")
    #expect(mailInfo.chatTarget == nil)

    // Long draft (> 280 chars or > 2 bubbles) must expand in place before showing send controls.
    let longText = String(repeating: "We can confirm the reservation and dessert plan for Friday evening. ", count: 6)
    let longDraft = try parsedItem(draftItemJSON(ref: "dec_long", bubbles: [longText]))
    guard case .inlineDraft(let longInfo) = ThreadRequestPresentation.evaluate(ask: longDraft, latestRef: "dec_long")
    else {
        Issue.record("expected long draft to use expandable inline draft")
        return
    }
    #expect(longInfo.needsExpansionBeforeApproval)
    #expect(!longInfo.collapsedPreview.isEmpty)

    let multiBubble = try parsedItem(draftItemJSON(ref: "dec_multi", bubbles: ["One", "Two", "Three"]))
    guard
        case .inlineDraft(let multiInfo) = ThreadRequestPresentation.evaluate(
            ask: multiBubble, latestRef: "dec_multi")
    else {
        Issue.record("expected 3-bubble draft to require expansion")
        return
    }
    #expect(multiInfo.needsExpansionBeforeApproval)
}

@Test func staleOrCheckGatedDraftsNeverAuthorizeInlineSend() throws {
    let base = try parsedItem(draftItemJSON(ref: "dec_live"))
    #expect(ThreadRequestPresentation.evaluate(ask: base, latestRef: "dec_newer") == .row)
    #expect(ThreadRequestPresentation.evaluate(ask: base, latestRef: "dec_live", isWithdrawn: true) == .row)
    #expect(ThreadRequestPresentation.evaluate(ask: base, latestRef: "dec_live", isQueued: true) == .row)
    #expect(ThreadRequestPresentation.evaluate(ask: base, latestRef: "dec_live", isDiscarded: true) == .row)

    let replaced = try parsedItem(draftItemJSON(ref: "dec_old", replacedBy: "dec_new"))
    #expect(ThreadRequestPresentation.evaluate(ask: replaced, latestRef: "dec_old") == .row)

    let closed = try parsedItem(draftItemJSON(ref: "dec_done", state: "settled", isOpen: false))
    #expect(ThreadRequestPresentation.evaluate(ask: closed, latestRef: "dec_done") == .row)

    // Unresolved/guessed recipient (`confirm` non-empty) or empty recipient must stay on full request screen.
    let guessedRecipient = try parsedItem(
        draftItemJSON(
            ref: "dec_guess",
            extraRequestFields:
                #","confirm":[{"ref":"dec_confirm","cardVersion":"0","group":"guessed person","title":"Is this Kit?","question":"Is this Kit?","asker":"life","options":[],"clips":[],"likelyPeople":[],"links":[],"needs":[]}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: guessedRecipient, latestRef: "dec_guess") == .row)

    let emptyRecipient = try parsedItem(draftItemJSON(ref: "dec_empty_to", to: "   "))
    #expect(ThreadRequestPresentation.evaluate(ask: emptyRecipient, latestRef: "dec_empty_to") == .row)

    // Draft with matter-ending option or extra needs defers to full request screen.
    let matterEnding = try parsedItem(
        draftItemJSON(ref: "dec_end").replacingOccurrences(
            of: #""role":"discard""#, with: #""role":"discard","ends":"matter""#))
    #expect(ThreadRequestPresentation.evaluate(ask: matterEnding, latestRef: "dec_end") == .row)

    let withNeeds = try parsedItem(
        draftItemJSON(ref: "dec_needs").replacingOccurrences(
            of: #""needs":[]"#,
            with: #""needs":[{"kind":"text","rows":[{"label":"Amount","text":"€45"}]}]"#))
    #expect(ThreadRequestPresentation.evaluate(ask: withNeeds, latestRef: "dec_needs") == .row)

    // Option requiring owner verification stays on full request screen.
    let verifiesOwner = try parsedItem(
        draftItemJSON(ref: "dec_faceid").replacingOccurrences(
            of: #""outgoing":true"#, with: #""outgoing":true,"verifiesOwner":true"#))
    #expect(ThreadRequestPresentation.evaluate(ask: verifiesOwner, latestRef: "dec_faceid") == .row)

    // Draft carrying bound proof/reviewFiles never renders inline or unlocks in-thread composer edits.
    let sha = String(repeating: "a", count: 64)
    let reviewField =
        #","reviewFiles":[{"index":0,"id":"file_\#(sha)","name":"proof.png","mime":"image/png","size":128,"sha256":"\#(sha)","available":true}]"#
    let withReviewFiles = try parsedItem(
        draftItemJSON(ref: "dec_proof", extraRequestFields: reviewField)
            .replacingOccurrences(of: #""outgoing":true"#, with: #""outgoing":true,"requiresProofReview":true"#)
            .replacingOccurrences(of: #""role":"discard""#, with: #""role":"discard","requiresProofReview":false"#))
    #expect(ThreadRequestPresentation.evaluate(ask: withReviewFiles, latestRef: "dec_proof") == .row)

    // Draft with sendBlocked, plan steps, ends:step, or extra options hidden in `.matter` context defers to detail.
    let sendBlocked = try parsedItem(
        draftItemJSON(ref: "dec_blocked").replacingOccurrences(
            of: #""to":"Dinner group""#, with: #""to":"Dinner group","sendBlocked":"LINE isn't on this Mac""#))
    #expect(ThreadRequestPresentation.evaluate(ask: sendBlocked, latestRef: "dec_blocked") == .row)

    let draftWithPlan = try parsedItem(
        draftItemJSON(
            ref: "dec_draft_plan",
            extraRequestFields: #","plan":[{"text":"Send reply","by":"agent"}]"#))
    #expect(ThreadRequestPresentation.evaluate(ask: draftWithPlan, latestRef: "dec_draft_plan") == .row)

    let draftEndsStep = try parsedItem(
        draftItemJSON(ref: "dec_draft_step").replacingOccurrences(
            of: #""role":"discard""#, with: #""role":"discard","ends":"step""#))
    #expect(ThreadRequestPresentation.evaluate(ask: draftEndsStep, latestRef: "dec_draft_step") == .row)

    // Extra non-outgoing options on a draft (No reply needed, custom choice, Drop) stay inline beside Later (or •••).
    let draftWithNoReply = try parsedItem(
        draftItemJSON(ref: "dec_draft_noreply").replacingOccurrences(
            of: #""role":"discard"}]"#,
            with: #""role":"discard"},{"id":"nr","label":"No reply needed","role":"no-reply"}]"#))
    if case .inlineDraft = ThreadRequestPresentation.evaluate(ask: draftWithNoReply, latestRef: "dec_draft_noreply") {
        // Rendered inline via `DraftAnswerBar` quiet row.
    } else {
        Issue.record("expected draft with No reply needed to stay inline actionable")
    }

    let draftWithExtraChoice = try parsedItem(
        draftItemJSON(ref: "dec_draft_extra").replacingOccurrences(
            of: #""role":"discard"}]"#,
            with: #""role":"discard"},{"id":"wait","label":"Wait"}]"#))
    if case .inlineDraft = ThreadRequestPresentation.evaluate(ask: draftWithExtraChoice, latestRef: "dec_draft_extra") {
        #expect(
            ThreadRequestPresentation.verb(
                for: draftWithExtraChoice,
                presentation: ThreadRequestPresentation.evaluate(
                    ask: draftWithExtraChoice, latestRef: "dec_draft_extra")
            ) == .review)
    } else {
        Issue.record("expected draft with extra non-outgoing choice to stay inline actionable")
    }

    let draftWithDrop = try parsedItem(
        draftItemJSON(ref: "dec_draft_drop").replacingOccurrences(
            of: #""role":"discard"}]"#,
            with: #""role":"discard"},{"id":"drop","label":"Drop","icon":"drop"}]"#))
    if case .inlineDraft = ThreadRequestPresentation.evaluate(ask: draftWithDrop, latestRef: "dec_draft_drop") {
        // Rendered inline via `DraftAnswerBar` quiet row.
    } else {
        Issue.record("expected draft with Drop to stay inline actionable")
    }

    let draftWithLater = try parsedItem(
        draftItemJSON(ref: "dec_draft_later").replacingOccurrences(
            of: #""role":"discard"}]"#,
            with:
                #""role":"discard"},{"id":"later","label":"Later","role":"later","askAgainAt":"2026-12-25T09:00:00Z"}]"#
        ))
    if case .inlineDraft = ThreadRequestPresentation.evaluate(ask: draftWithLater, latestRef: "dec_draft_later") {
        // Send + Discard + Later is completely represented by `DraftCard(context: .matter)`.
    } else {
        Issue.record("expected draft with Send, Discard, and Later to stay inline actionable")
    }

    // Notification quick actions never expose proof-bound approvals/sends while preserving decline/drop.
    let proofCard = try #require(withReviewFiles.requestForOwner)
    #expect(proofCard.requiresProofReview(forOption: "send"))
    #expect(!proofCard.requiresProofReview(forOption: "discard"))
    let actionIDs = OwnerRequestNotification.actions(proofCard).map(\.identifier)
    #expect(!actionIDs.contains(OwnerRequestNotification.send))
    #expect(actionIDs.contains("option:discard"))
}

@MainActor @Test func inThreadDraftEditHonorsLiveSafeguardsAndTracksRevisions() throws {
    let cards = ThreadRequests(cache: nil)
    let live = draftItemJSON(ref: "dec_1", cardVersion: "v1")
    let sha = String(repeating: "b", count: 64)
    let proofDraft = draftItemJSON(
        ref: "dec_proof", cardVersion: "v1",
        extraRequestFields:
            #","reviewFiles":[{"index":0,"id":"file_\#(sha)","name":"proof.pdf","mime":"application/pdf","size":256,"sha256":"\#(sha)","available":true}]"#
    )
    cards.read.apply(.succeeded(try ThreadRead.parsed(#"{"items":[\#(live),\#(proofDraft)]}"#), sliceNow))

    #expect(cards.canEditDraftInThread("dec_1", isDiscarded: { _ in false }))
    #expect(!cards.canEditDraftInThread("dec_proof", isDiscarded: { _ in false }))
    #expect(!cards.canEditDraftInThread("dec_1", isDiscarded: { $0.ref == "dec_1" }))

    cards.beginDraftEdit(
        .init(
            ref: "dec_1", title: "Dinner group", matter: nil, kind: .byHand(original: ["Original"]), cardVersion: "v1"))
    cards.setDraftEditWords("Updated in thread")
    #expect(cards.isEditingDraft("dec_1"))
    #expect(cards.editedWords(of: "dec_1", cardVersion: "v1")?.map(\.text) == ["Updated in thread"])

    // A newer revision arriving while editing keeps the owner's in-progress words over the updated cardVersion.
    cards.draftShown("dec_1", words: ["Server revised"], cardVersion: "v2", isInLifesField: true)
    #expect(cards.draftEdit()?.cardVersion == "v2")
    #expect(cards.editedWords(of: "dec_1", cardVersion: "v2")?.map(\.text) == ["Updated in thread"])

    // Once answered or queued, the thread composer can no longer edit that ref.
    let shown = try #require(cards.ask("dec_1"))
    cards.keepAnswered(shown, by: AnswerRequest(ref: "dec_1", options: ["send"]), at: sliceNow, pairing: cards.pairing)
    #expect(!cards.canEditDraftInThread("dec_1", isDiscarded: { _ in false }))
}

private func nonDraftItemJSON(
    ref: String,
    cardVersion: String = "v1",
    group: String = "agent question",
    state: String = "needs_you",
    isOpen: Bool = true,
    title: String = "Pick transport",
    question: String = "Train or flight?",
    context: String? = "Train saves 35 EUR and arrives before lunch.",
    optionsJSON: String = #"[{"id":"train","label":"Train"},{"id":"flight","label":"Flight"}]"#,
    needsJSON: String = "[]",
    extraRequestFields: String = ""
) -> String {
    if !isOpen {
        return
            #"{"kind":"ask","ref":\#(jsonString(ref)),"at":"2026-12-24T10:00:00.000Z","state":\#(jsonString(state)),"isOpen":false,"requestForOwner":{"title":\#(jsonString(title))}}"#
    }
    let contextPart = context.map { #","context":\#(jsonString($0))"# } ?? ""
    let body =
        #"{"ref":\#(jsonString(ref)),"cardVersion":\#(jsonString(cardVersion)),"isWaitingOnOwner":true,"group":\#(jsonString(group)),"#
        + #""title":\#(jsonString(title)),"question":\#(jsonString(question)),"asker":"agent","options":\#(optionsJSON),"#
        + #""clips":[],"likelyPeople":[],"links":[],"needs":\#(needsJSON)"#
        + contextPart + extraRequestFields + "}"
    return
        #"{"kind":"ask","ref":\#(jsonString(ref)),"at":"2026-12-24T10:00:00.000Z","state":\#(jsonString(state)),"isOpen":true,"requestForOwner":\#(body)}"#
}

@Test func simpleChoicesMultiSelectNoteAndVisualAreInlineActionable() throws {
    let simple = try parsedItem(nonDraftItemJSON(ref: "dec_choice"))
    guard case .inlineAction(let info) = ThreadRequestPresentation.evaluate(ask: simple, latestRef: "dec_choice") else {
        Issue.record("expected simple choice to be inline actionable")
        return
    }
    #expect(info.ref == "dec_choice")
    #expect(info.cardVersion == "v1")
    #expect(info.kind == .choice)
    #expect(!info.isMultiSelect)
    #expect(!info.takesNote)
    #expect(!info.needsExpansionBeforeApproval)

    let multi = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_multi",
            optionsJSON:
                #"[{"id":"tue","label":"Tue"},{"id":"wed","label":"Wed"},{"id":"none","label":"None","plainNo":true}]"#,
            extraRequestFields: #","multiSelect":true"#
        ))
    guard case .inlineAction(let multiInfo) = ThreadRequestPresentation.evaluate(ask: multi, latestRef: "dec_multi")
    else {
        Issue.record("expected multi-select choice to be inline actionable")
        return
    }
    #expect(multiInfo.isMultiSelect)
    #expect(multiInfo.kind == .choice)

    let withNote = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_note",
            optionsJSON: #"[{"id":"ok","label":"Sounds good"},{"id":"custom","label":"Other","takes":"note"}]"#
        ))
    guard case .inlineAction(let noteInfo) = ThreadRequestPresentation.evaluate(ask: withNote, latestRef: "dec_note")
    else {
        Issue.record("expected note-taking choice to be inline actionable")
        return
    }
    #expect(noteInfo.takesNote)

    let withVisual = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_visual",
            extraRequestFields:
                #","visual":{"html":"<div>Train vs Flight</div>","fallback":"Train saves 35 EUR"}"#
        ))
    guard
        case .inlineAction(let visualInfo) = ThreadRequestPresentation.evaluate(
            ask: withVisual, latestRef: "dec_visual")
    else {
        Issue.record("expected visual comparison choice to be inline actionable")
        return
    }
    #expect(visualInfo.hasVisual)
    #expect(visualInfo.context == nil)

    // Long prose collapses before exposing action controls so clipped details never authorize an answer.
    let longContext = String(repeating: "Detailed itinerary note for Friday departure and return schedule. ", count: 8)
    let longChoice = try parsedItem(nonDraftItemJSON(ref: "dec_long_choice", context: longContext))
    guard
        case .inlineAction(let longInfo) = ThreadRequestPresentation.evaluate(
            ask: longChoice, latestRef: "dec_long_choice")
    else {
        Issue.record("expected long choice to be expandable inline action")
        return
    }
    #expect(longInfo.needsExpansionBeforeApproval)

    // The collapsed preview is a few plain lines: Markdown's marks never show in it.
    let marked =
        "**Changed:** see [the *new* plan](life:matter_1).\n\n- keep `Friday`\n\n*Mail, 7 Dec*\n\n" + longContext
    let markedChoice = try parsedItem(nonDraftItemJSON(ref: "dec_marked", context: marked))
    guard
        case .inlineAction(let markedInfo) = ThreadRequestPresentation.evaluate(
            ask: markedChoice, latestRef: "dec_marked")
    else {
        Issue.record("expected a formatted long choice to be expandable inline action")
        return
    }
    #expect(markedInfo.collapsedPreview.hasPrefix("Changed: see the new plan. keep Friday Mail, 7 Dec Detailed"))
}

@Test func paymentCopyBankHandoffAndQRChecksStayIntactInline() throws {
    let thaiNeeds =
        #"[{"kind":"account","line":"Kasikornbank 012-3-45678-9, Studio North","bank":"Kasikornbank","number":"012-3-45678-9","holder":"Studio North","scheme":"th_account"},"#
        + #"{"kind":"amount","line":"4,500 THB","value":4500,"currency":"THB"},"#
        + #"{"kind":"text","line":"Reference: INV-2041","label":"Reference","text":"INV-2041","copy":true}]"#
    let options =
        #"[{"id":"paid","label":"Paid"},{"id":"later","label":"Later","role":"later","askAgainAt":"2026-12-25T09:00:00Z"},{"id":"drop","label":"Drop","icon":"drop"}]"#
    let thaiPayment = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_pay_th", group: "your move", title: "Pay Studio North", question: "Pay the deposit?",
            optionsJSON: options, needsJSON: thaiNeeds, extraRequestFields: #","doneSeenBy":"payment""#
        ))
    guard
        case .inlineAction(let thInfo) = ThreadRequestPresentation.evaluate(
            ask: thaiPayment, latestRef: "dec_pay_th")
    else {
        Issue.record("expected Thai payment to be inline actionable")
        return
    }
    #expect(thInfo.kind == .payment)
    #expect(thInfo.hasBankApp)
    #expect(thInfo.hasOverflowActions)
    let thCard = try #require(thaiPayment.requestForOwner)
    #expect(thCard.bankApp == .kplus)
    #expect(thCard.needsFoot == "I watch your bank and close this when the transfer shows.")
    let thRows = thCard.shownNeedRows
    #expect(thRows.first { $0.glyph == .person }?.action == nil)
    #expect(thRows.first { $0.glyph == .card }?.action == .copy("0123456789", label: "Copy the account number"))
    #expect(thRows.first { $0.glyph == .amount }?.action == .copy("4500", label: "Copy the amount"))
    #expect(thRows.first { $0.glyph == .note }?.action == .copy("INV-2041", label: "Copy Reference"))

    // IBAN routes to Revolut; unsupported schemes omit bank shortcut; QR mismatch warning stays preserved.
    let ibanQRNeeds =
        #"[{"kind":"account","line":"Revolut DE00 1234, Studio North","bank":"Revolut","number":"DE00 1234","holder":"Studio North","scheme":"iban"},"#
        + #"{"kind":"amount","line":"85 EUR","value":85,"currency":"EUR"},"#
        + #"{"kind":"qr","line":"QR code","source":"Their email","payload":"000201","asks":"95 EUR","asksOther":true}]"#
    let ibanPayment = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_pay_eu", title: "Pay deposit", optionsJSON: options, needsJSON: ibanQRNeeds,
            extraRequestFields: #","doneSeenBy":"tap""#
        ))
    guard
        case .inlineAction(let euInfo) = ThreadRequestPresentation.evaluate(
            ask: ibanPayment, latestRef: "dec_pay_eu")
    else {
        Issue.record("expected IBAN QR payment to be inline actionable")
        return
    }
    #expect(euInfo.kind == .payment)
    #expect(euInfo.hasBankApp)
    #expect(euInfo.hasPayCode)
    #expect(ibanPayment.requestForOwner?.bankApp == .revolut)
    #expect(ibanPayment.requestForOwner?.payCode?.invoiceAmount == "85 EUR")
    #expect(ibanPayment.requestForOwner?.payCode?.amount == "95 EUR")

    let unsupportedScheme = thaiNeeds.replacingOccurrences(of: "th_account", with: "other")
    let otherPayment = try parsedItem(
        nonDraftItemJSON(ref: "dec_pay_other", optionsJSON: options, needsJSON: unsupportedScheme))
    guard
        case .inlineAction(let otherInfo) = ThreadRequestPresentation.evaluate(
            ask: otherPayment, latestRef: "dec_pay_other")
    else {
        Issue.record("expected payment without supported bank app to stay inline actionable without shortcut")
        return
    }
    #expect(!otherInfo.hasBankApp)
    #expect(otherPayment.requestForOwner?.bankApp == nil)
}

@Test func linkPlaceEventAndCallNeedsReuseExistingComponentsInline() throws {
    let placeNeeds =
        #"[{"kind":"place","line":"Studio North","name":"Studio North","address":"12 Market Lane","googleMapsUrl":"https://maps.example.test/g","appleMapsUrl":"https://maps.apple.com/?q=Studio","boltUrl":"http://insecure.example.test/r"}]"#
    let placeAsk = try parsedItem(nonDraftItemJSON(ref: "dec_place", needsJSON: placeNeeds))
    guard case .inlineAction(let placeInfo) = ThreadRequestPresentation.evaluate(ask: placeAsk, latestRef: "dec_place")
    else {
        Issue.record("expected place request to be inline actionable")
        return
    }
    #expect(placeInfo.kind == .place)
    let placeCard = try #require(placeAsk.requestForOwner)
    guard case .place(let placeNeed)? = placeCard.needParts.first else {
        Issue.record("expected NeedPart.place for RequestCard reuse")
        return
    }
    #expect(placeNeed.placeBlock == LifeBlock.Place(address: "12 Market Lane", name: "Studio North"))
    #expect(placeNeed.httpsGoogleMapsURL == URL(string: "https://maps.example.test/g"))
    #expect(placeNeed.httpsAppleMapsURL == URL(string: "https://maps.apple.com/?q=Studio"))
    #expect(placeNeed.httpsBoltURL == nil)
    #expect(
        MapsApp.apple.url(for: LifeBlock.Place(address: "", name: "Studio North"))?.absoluteString
            == "https://maps.apple.com/?q=Studio%20North")

    let linkAsk = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_link",
            needsJSON: #"[{"kind":"link","line":"Winter menu","vendor":"Studio","url":"https://studio.example/menu"}]"#
        ))
    guard case .inlineAction(let linkInfo) = ThreadRequestPresentation.evaluate(ask: linkAsk, latestRef: "dec_link")
    else {
        Issue.record("expected link request to be inline actionable")
        return
    }
    #expect(linkInfo.kind == .link)

    let eventAsk = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_event",
            optionsJSON: #"[{"id":"ok","label":"Sounds good"},{"id":"no","label":"No"}]"#,
            needsJSON: #"[{"kind":"event","line":"Dinner · 19:00","place":"Studio North","reminders":[30]}]"#
        ))
    guard case .inlineAction(let eventInfo) = ThreadRequestPresentation.evaluate(ask: eventAsk, latestRef: "dec_event")
    else {
        Issue.record("expected event request to be inline actionable")
        return
    }
    #expect(eventInfo.kind == .event)

    let callAsk = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_call",
            optionsJSON: #"[{"id":"called","label":"I called"}]"#,
            needsJSON:
                #"[{"kind":"call","line":"Call Kit, +33 1 99 00 12 34","name":"Kit","number":"+33199001234","source":"Mail"}]"#
        ))
    guard case .inlineAction(let callInfo) = ThreadRequestPresentation.evaluate(ask: callAsk, latestRef: "dec_call")
    else {
        Issue.record("expected call request to be inline actionable")
        return
    }
    #expect(callInfo.kind == .call)
}

@Test func reviewFilesPrivilegedOutgoingMatterClosingAndCheckGatedRequestsStayInDetail() throws {
    // Bound card.reviewFiles gate applies to BOTH drafts and non-drafts so proof inspection stays on detail.
    let sha = String(repeating: "c", count: 64)
    let reviewField =
        #","reviewFiles":[{"index":0,"id":"file_\#(sha)","name":"proof.pdf","mime":"application/pdf","size":256,"sha256":"\#(sha)","available":true}]"#
    let draftWithProof = try parsedItem(draftItemJSON(ref: "dec_draft_proof", extraRequestFields: reviewField))
    #expect(ThreadRequestPresentation.evaluate(ask: draftWithProof, latestRef: "dec_draft_proof") == .row)

    let choiceWithProof = try parsedItem(nonDraftItemJSON(ref: "dec_choice_proof", extraRequestFields: reviewField))
    #expect(ThreadRequestPresentation.evaluate(ask: choiceWithProof, latestRef: "dec_choice_proof") == .row)

    // Stale revision, withdrawn, queued, closed, or context pictures stay gated via detail.
    let simpleChoice = try parsedItem(nonDraftItemJSON(ref: "dec_simple_gate"))
    #expect(ThreadRequestPresentation.evaluate(ask: simpleChoice, latestRef: "dec_newer") == .row)
    #expect(
        ThreadRequestPresentation.evaluate(ask: simpleChoice, latestRef: "dec_simple_gate", isWithdrawn: true) == .row)
    #expect(
        ThreadRequestPresentation.evaluate(ask: simpleChoice, latestRef: "dec_simple_gate", isQueued: true) == .row)

    let withContextPic = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_pic",
            extraRequestFields:
                #","lifeLinks":[{"ref":"file:file_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","kind":"file"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: withContextPic, latestRef: "dec_pic") == .row)

    // Non-draft outgoing option (order/purchase/booking/delete), Face ID, host unlock, sign-in, admin, computer handoff.
    let outgoing = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_order",
            optionsJSON: #"[{"id":"order","label":"Order","outgoing":true},{"id":"no","label":"No"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: outgoing, latestRef: "dec_order") == .row)

    let verifiesOwner = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_biometric",
            optionsJSON: #"[{"id":"ok","label":"Confirm","verifiesOwner":true}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: verifiesOwner, latestRef: "dec_biometric") == .row)

    let unlocksHost = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_unlock",
            optionsJSON: #"[{"id":"ok","label":"Unlock","unlocksHost":true}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: unlocksHost, latestRef: "dec_unlock") == .row)

    let signIn = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_signin",
            optionsJSON: #"[{"id":"in","label":"Sign in","signsIn":true}]"#,
            needsJSON: #"[{"kind":"signin","line":"Sign in to bank.example","url":"https://bank.example/login"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: signIn, latestRef: "dec_signin") == .row)

    let admin = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_admin",
            optionsJSON: #"[{"id":"run","label":"Run once","runsAdmin":true}]"#,
            needsJSON: #"[{"kind":"admin","line":"Run command","commandLine":"/bin/ls"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: admin, latestRef: "dec_admin") == .row)

    let access = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_access",
            optionsJSON: #"[{"id":"show","label":"Show on computer","role":"show-on-computer"}]"#,
            needsJSON: #"[{"kind":"access","line":"Allow Photos"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: access, latestRef: "dec_access") == .row)

    let unknownNeed = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_unknown_need",
            needsJSON: #"[{"kind":"future_wallet","line":"Verify wallet"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: unknownNeed, latestRef: "dec_unknown_need") == .row)

    // Step/matter-ending options (`ends: "step"`, `ends: "matter"`, or `closes.matterOutcome == "closes_matter"`)
    // and `adds` / `looks` actions stay on detail.
    let endsStep = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_end_step",
            optionsJSON: #"[{"id":"done","label":"Done","ends":"step"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: endsStep, latestRef: "dec_end_step") == .row)

    let addsEvent = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_adds_event",
            optionsJSON: #"[{"id":"add","label":"Add to calendar","adds":true},{"id":"no","label":"No"}]"#,
            needsJSON: #"[{"kind":"event","line":"Dinner · 19:00"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: addsEvent, latestRef: "dec_adds_event") == .row)

    let looksPayment = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_looks_pay",
            optionsJSON: #"[{"id":"paid","label":"I’ve paid","looks":true}]"#,
            extraRequestFields: #","doneSeenBy":"payment""#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: looksPayment, latestRef: "dec_looks_pay") == .row)

    let endsMatter = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_end_matter",
            optionsJSON: #"[{"id":"done","label":"Done","ends":"matter"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: endsMatter, latestRef: "dec_end_matter") == .row)

    let closesMatter = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_closes_matter",
            optionsJSON:
                #"[{"id":"drop","label":"Drop","icon":"drop","closes":{"action":"drop","matterOutcome":"closes_matter","remainingSteps":0,"steps":[],"todoItems":[]}}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: closesMatter, latestRef: "dec_closes_matter") == .row)

    // Person/voice/fix/unknown groups, plan cards, and non-note `takes` stay on detail.
    for group in [
        "voice", "name", "guessed person", "same person", "contacts card", "at organization", "fix", "future",
    ] {
        let item = try parsedItem(nonDraftItemJSON(ref: "dec_g_\(group)", group: group))
        #expect(ThreadRequestPresentation.evaluate(ask: item, latestRef: item.ref) == .row, "group \(group)")
    }

    let planCard = try parsedItem(
        nonDraftItemJSON(ref: "dec_plan", extraRequestFields: #","isPlan":true"#))
    #expect(ThreadRequestPresentation.evaluate(ask: planCard, latestRef: "dec_plan") == .row)

    let planStepsOnly = try parsedItem(
        nonDraftItemJSON(ref: "dec_plan_steps", extraRequestFields: #","plan":[{"text":"Book train","by":"agent"}]"#))
    #expect(ThreadRequestPresentation.evaluate(ask: planStepsOnly, latestRef: "dec_plan_steps") == .row)

    let takesPerson = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_person_opt",
            optionsJSON: #"[{"id":"who","label":"Pick","takes":"person"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: takesPerson, latestRef: "dec_person_opt") == .row)

    let takesUnknown = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_unknown_takes",
            optionsJSON: #"[{"id":"file","label":"Attach","takes":"file"}]"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: takesUnknown, latestRef: "dec_unknown_takes") == .row)

    let multiWithNote = try parsedItem(
        nonDraftItemJSON(
            ref: "dec_multi_note",
            optionsJSON: #"[{"id":"a","label":"A","takes":"note"},{"id":"b","label":"B"}]"#,
            extraRequestFields: #","multiSelect":true"#
        ))
    #expect(ThreadRequestPresentation.evaluate(ask: multiWithNote, latestRef: "dec_multi_note") == .row)
}
