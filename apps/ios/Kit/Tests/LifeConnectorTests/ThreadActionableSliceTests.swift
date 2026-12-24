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
    let withReviewFiles = try parsedItem(draftItemJSON(ref: "dec_proof", extraRequestFields: reviewField))
    #expect(ThreadRequestPresentation.evaluate(ask: withReviewFiles, latestRef: "dec_proof") == .row)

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
