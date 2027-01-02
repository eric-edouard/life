@testable import LifeMessaging
@testable import LifeNavigation
@testable import LifeNotifications
import LifeTransport
@testable import LifeWire
import Foundation
import Testing
import UserNotifications
import Wire

/// An agent's card to Mai, Send, Don't send and Later, into her WhatsApp chat.
private func card(draft: String = #"{"to":"Mai Tran","channel":"whatsapp","text":"On my way"}"#) throws
    -> RequestForOwner
{
    let options =
        #"[{"id":"send","label":"Send","outgoing":true},{"id":"drop","label":"Don't send","plainNo":true},"#
        + #"{"id":"later","label":"Later","role":"later"}]"#
    let json =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","pushId":"push_1","group":"agent question","title":"Reply","question":"Send this?","#
        + #""asker":"agent_service","options":\#(options),"clips":[],"likelyPeople":[],"links":[],"recommended":"send","#
        + #""networkIdentity":{"chat":"166@s.whatsapp.net","network":"WhatsApp"},"draft":\#(draft)}"#
    return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}

// Case `draft-ready-opens-chat`: a chat-draft card keeps only its digest and the pairing stamp; the tap lands on the
// chat page; a changed draft answers nothing.

@Test func aChatDraftCardKeepsOnlyItsDigest() throws {
    let note = OwnerRequestNotification.of(try card(), card: "{}")
    #expect(
        note.title == "Draft for Mai Tran is ready" && note.body == "On my way"
            && note.category == OwnerRequestNotification.sendCategory)
    // Beside the digest: the card's id and the version shown, which its Send names (never a chat ref or a name).
    #expect(
        Set(note.kept.keys)
            == [
                DraftReadyNotification.keptKey, OwnerRequestNotification.refKey,
                OwnerRequestNotification.cardVersionKey,
            ])
    #expect(note.kept.values.allSatisfy { !$0.contains("chat:") && !$0.contains("166@") && !$0.contains("Mai") })
    #expect(
        DraftReadyNotification.kept(in: note.kept)
            == .init(digest: DraftReadyNotification.digest(of: ["On my way"]), isSendable: true))
    // A mail, or a draft with files, is an ordinary card: kept whole, its draft drawn from it.
    let mail = try card(draft: #"{"to":"Mai Tran","channel":"mail","from":"me@example.test","text":"Signed."}"#)
    #expect(
        Set(OwnerRequestNotification.of(mail, card: "{}").kept.keys)
            == [
                OwnerRequestNotification.userInfoKey, OwnerRequestNotification.refKey,
                OwnerRequestNotification.cardVersionKey,
            ])
}

@Test func aChatDraftCardLandsOnItsChatPageAndAnOrdinaryCardOnItself() throws {
    let mai = ChatRef(source: "whatsapp", key: "166@s.whatsapp.net")
    #expect(NotifiedDraft.of(try card()) == .chat(.chat(mai), name: "Mai Tran"))
    let mail = try card(draft: #"{"to":"Mai Tran","channel":"mail","from":"me@example.test","text":"Signed."}"#)
    #expect(NotifiedDraft.of(mail) == .card)
}

@Test func aChatDraftWithReviewFilesRoutesToCardAndNeverBecomesDraftReady() throws {
    let sha = String(repeating: "a", count: 64)
    let options =
        #"[{"id":"send","label":"Send","outgoing":true,"requiresProofReview":true},"#
        + #"{"id":"drop","label":"Don't send","plainNo":true,"requiresProofReview":false},"#
        + #"{"id":"later","icon":"later","label":"Later","role":"later","requiresProofReview":false}]"#
    let json =
        #"{"ref":"dec_proof","cardVersion":"0000000000000000","pushId":"push_proof","group":"agent question","#
        + #""title":"Approve flyer reply","question":"Send this flyer?","asker":"agent_service","options":\#(options),"#
        + #""clips":[],"likelyPeople":[],"links":[],"recommended":"send","#
        + #""networkIdentity":{"chat":"166@s.whatsapp.net","network":"WhatsApp"},"#
        + #""draft":{"to":"Mai Tran","channel":"whatsapp","text":"Attached is the final flyer"},"#
        + #""reviewFiles":[{"index":0,"id":"file_\#(sha)","name":"flyer.png","mime":"image/png","size":128,"sha256":"\#(sha)","available":true}]}"#
    let proofCard = try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
    // Hidden from chat pages, so tapping the notification must route to `.card`, never `.chat`.
    #expect(NotifiedDraft.of(proofCard) == .card)
    let note = OwnerRequestNotification.of(proofCard, card: json)
    #expect(note.draftReady == nil)
    #expect(note.title == "Approve flyer reply")
    #expect(DraftReadyNotification.name(inTitle: note.title) == nil)
    #expect(note.category == OwnerRequestNotification.category)
    #expect(note.kept[OwnerRequestNotification.userInfoKey] == json)
    #expect(note.kept[DraftReadyNotification.keptKey] == nil)
    let actionIDs = OwnerRequestNotification.expandedActions(userInfo: note.kept)?.map(\.identifier) ?? []
    #expect(!actionIDs.contains(OwnerRequestNotification.send))
    #expect(!actionIDs.contains(DraftReadyNotification.edit))
    #expect(actionIDs.contains("option:drop"))
}

@Test func aCardWhoseDraftChangedAnswersNothing() throws {
    let note = OwnerRequestNotification.of(try card(), card: "{}")
    #expect(DraftReadyNotification.refusal(of: try card(), in: note.kept) == nil)
    let redone = try card(draft: #"{"to":"Mai Tran","channel":"whatsapp","text":"On my way, 10 min"}"#)
    #expect(DraftReadyNotification.refusal(of: redone, in: note.kept) == "That draft changed. Open the chat")
    // An ordinary card kept whole has no digest to check.
    #expect(DraftReadyNotification.refusal(of: redone, in: [OwnerRequestNotification.userInfoKey: "{}"]) == nil)
}

@Test func aDraftReadyCardHasSendEditAndLater() {
    let kept = DraftReadyNotification.Kept(digest: "", isSendable: true)
    #expect(DraftReadyNotification.actions(kept).map(\.identifier) == ["send", "edit", "later"])
}

// Plan 2026-12-18-unified-draft, decision 5 and E'': a notification's Send names the `cardVersion` it showed, never
// the one read again; one that stored none (its read timed out) answers nothing that acts, and opens the card.
@Test func aNotificationsSendNamesTheVersionItShowed() throws {
    let note = OwnerRequestNotification.of(try card(), card: "{}")
    let shown: [AnyHashable: Any] = note.kept
    let send = AnswerRequest(ref: "dec_1", options: ["send"], cardVersion: "edited-since")
    #expect(OwnerRequestNotification.bound(send, shown: shown)?.cardVersion == note.cardVersion)
    #expect(OwnerRequestNotification.shownRef(in: shown) == note.ref)
    #expect(OwnerRequestNotification.bound(send, shown: [:]) == nil)
    // Later names no version: it goes as it is.
    #expect(OwnerRequestNotification.bound(.later("dec_1"), shown: [:]) == .later("dec_1"))
}

// E'': a refusal of the read is a failure, never "not found" (the tap still opens the card).
@Test func aRefusedReadIsAFailureNotAMiss() async {
    let target = PairingTarget(origin: URL(string: "https://life.example.test")!, clientID: "a")
    let lookup = await OwnerRequestNotification.lookup(
        pushId: "push_1", kept: nil, life: nil, pairedWith: target
    ) { _ in throw MCPError.refused("Not done: Life is busy.") }
    #expect(lookup == .failed("Not done: Life is busy."))
}
