@testable import LifeMessaging
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing
import Wire

// A chat draft's composer, design A (docs/design/2026-12-30-draft-composer): words typed for a draft never become his own
// message, and his own never a draft's edit. Made-up people.

private let nora = ChatRef(source: "whatsapp", key: "nora")
private let chat = ChatPageTarget.chat(nora)
private let at = Date(timeIntervalSince1970: 1_800_000_000)

private func edit(_ kind: DraftEdit.Kind, bubble: Int = 0) -> DraftEdit {
    .init(ref: "dec_1", title: "Nora", matter: nil, kind: kind, cardVersion: "v1", bubble: bubble)
}

private func read(isOpen: Bool) throws -> ThreadRead {
    let item =
        isOpen
        ? #"{"kind":"ask","ref":"dec_1","at":"2026-12-24T10:00:00.000Z","state":"needs_you","isOpen":true,"requestForOwner":{"ref":"dec_1","cardVersion":"v1","isWaitingOnOwner":true,"group":"agent question","title":"Reply to Nora","question":"Send?","asker":"agent","options":[{"id":"send","label":"Send","outgoing":true}],"clips":[],"likelyPeople":[],"links":[],"needs":[]}}"#
        : #"{"kind":"ask","ref":"dec_1","at":"2026-12-24T10:00:00.000Z","state":"done","isOpen":false,"requestForOwner":{"title":"Reply to Nora"}}"#
    return try ThreadRead.parsed(#"{"version":"r1","items":[\#(item)]}"#)
}

/// The draft reads otherwise while he edits it in its chat: his edit goes on over the new words, still the draft's.
@MainActor @Test func aDraftChangedUnderHisEditInItsChatIsFollowed() {
    let cards = ThreadRequests(cache: nil)
    cards.beginDraftEdit(edit(.byHand(original: ["Friday works", "See you"])), in: chat)
    cards.setDraftEditWords("Friday at eight", in: chat)
    cards.draftShown("dec_1", words: ["Friday works", "See you there"], cardVersion: "v2")
    #expect(cards.captureDraftEditSubmission(in: chat)?.words == ["Friday at eight", "See you there"])
    #expect(cards.draftEdit(in: chat)?.cardVersion == "v2")

    cards.cancelDraftEdit(in: chat)
    cards.beginDraftEdit(edit(.byWords), in: chat)
    cards.setDraftEditWords("make it shorter", in: chat)
    cards.draftShown("dec_1", words: ["Friday works"], cardVersion: "v2")
    #expect(cards.draftEditWords(in: chat) == "make it shorter")
    #expect(cards.draftEdit(in: chat)?.cardVersion == "v2")
    #expect(cards.strandedEdits.isEmpty)
}

/// The draft went while he edited it: what he wrote is his to copy, and his own parked words are as he left them.
@MainActor @Test(arguments: [true, false])
func aGoneDraftNeverLeavesItsEditInHisComposer(isByHand: Bool) {
    let (cards, composers) = (ThreadRequests(cache: nil), ComposerStore<String>())
    composers[chat].text = "On my way"
    cards.beginDraftEdit(edit(isByHand ? .byHand(original: ["Friday works", "See you"]) : .byWords), in: chat)
    if isByHand { cards.editDraftBubble(1, in: chat) }
    cards.setDraftEditWords("shorter", in: chat)
    #expect(composers[chat].text == "On my way")
    cards.draftGone("dec_1")
    #expect(cards.draftEdit(in: chat) == nil)
    #expect(cards.strandedEdits == [chat: "shorter"])
    #expect(composers[chat].bubbles.map(\.words) == ["On my way"])
    cards.forgetStrandedEdit(in: chat)
    #expect(cards.strandedEdits.isEmpty)
}

/// Whichever read says first that the card closed, the thread's too, his words are kept to copy; a new pairing drops them.
@MainActor @Test func aCardTheThreadSaysClosedKeepsHisEditToCopy() throws {
    let cards = ThreadRequests(cache: nil)
    cards.read.apply(.succeeded(try read(isOpen: true), at))
    cards.beginDraftEdit(edit(.byHand(original: ["Friday works"])), in: chat)
    cards.setDraftEditWords("Friday at eight", in: chat)
    let closed = try read(isOpen: false)
    cards.read.apply(.succeeded(closed, at + 1))
    cards.reconcile(closed, asked: at + 1)
    #expect(cards.draftEdit(in: chat) == nil)
    #expect(cards.strandedEdits == [chat: "Friday at eight"])
    cards.startOver()
    #expect(cards.strandedEdits.isEmpty)
}

/// Nothing of his is kept from an edit he hadn't changed, nor from Life's own field.
@MainActor @Test func anUntouchedEditOfAGoneDraftLeavesNothing() {
    let cards = ThreadRequests(cache: nil)
    cards.beginDraftEdit(edit(.byHand(original: ["Friday works"])), in: chat)
    cards.draftGone("dec_1")
    #expect(cards.strandedEdits.isEmpty)
    cards.beginDraftEdit(edit(.byWords))
    cards.setDraftEditWords("shorter")
    cards.draftGone("dec_1")
    #expect(cards.draftEdit() == nil && cards.strandedEdits.isEmpty)
}

/// Which words of his remove a waiting draft, as Life withdraws it once they go.
@MainActor @Test func onlyHisNewMessageOnTheDraftsNetworkRemovesIt() throws {
    let composers = ComposerStore<String>()
    let draft = RequestForOwner.Draft(to: "Nora", channel: "whatsapp", words: ["Friday works"])
    let reaction = try JSONDecoder.wire.decode(
        RequestForOwner.Draft.self, from: Data(#"{"to":"Nora","channel":"whatsapp","reaction":"👍"}"#.utf8))
    let rewrite = try JSONDecoder.wire.decode(
        RequestForOwner.Draft.self,
        from: Data(#"{"to":"Nora","channel":"whatsapp","text":"Friday","replacesMessage":"1"}"#.utf8))
    let mail = try JSONDecoder.wire.decode(
        RequestForOwner.Draft.self, from: Data(#"{"to":"nora@example.com","text":"Friday"}"#.utf8))
    composers.destinations[chat] = nora
    #expect(!composers.removes(draft, in: chat))
    composers[chat].text = "  \n"
    #expect(!composers.removes(draft, in: chat))
    composers[chat].text = "On my way"
    #expect(composers.removes(draft, in: chat))
    #expect(![reaction, rewrite, mail].contains { composers.removes($0, in: chat) })
    composers.destinations[chat] = ChatRef(source: "imessage", key: "nora")
    #expect(!composers.removes(draft, in: chat))

    composers.destinations[chat] = nora
    composers[chat].text = ""
    composers[chat].attachments = ["photo-1"]
    #expect(composers.removes(draft, in: chat))
    let sent = try #require(MessageRef("msg:whatsapp|whatsapp:nora/1"))
    composers[chat].edit(sent, in: nora, words: "Fixed")
    #expect(!composers.removes(draft, in: chat))
}
