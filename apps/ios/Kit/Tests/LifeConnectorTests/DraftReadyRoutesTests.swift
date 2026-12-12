@testable import LifeMessaging
@testable import LifeNavigation
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import UserNotifications
import Wire

private let origin = URL(string: "https://life.example")!
private let ben = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")
private func suggestions(_ name: String) throws -> QuickSuggestions {
    try JSONDecoder.wire.decode(QuickSuggestions.self, from: Data(wireText("life/\(name).json").utf8))
}
/// What the service keeps for the ready fixture's first suggestion.
private let shown = DraftReadyNotification.Kept(
    suggestion: "sug_c27e8d7c817597e2a06d92ace7754775_0",
    digest: DraftReadyNotification.digest(of: ["Parfait", "à 8h alors"]))

/// An agent's card to Mai, Send, Don't send and Later, into her WhatsApp chat.
private func card(draft: String = #"{"to":"Mai Tran","channel":"whatsapp","text":"On my way"}"#) throws
    -> RequestForOwner
{
    let options =
        #"[{"id":"send","label":"Send","outgoing":true},{"id":"drop","label":"Don't send","plainNo":true},"#
        + #"{"id":"later","label":"Later","role":"later"}]"#
    let json =
        #"{"ref":"dec_1","cardVersion":"0000000000000000","pushId":"push_1","group":"agent question","title":"Reply","question":"Send this?","#
        + #""asker":"desk","options":\#(options),"clips":[],"likelyPeople":[],"links":[],"recommended":"send","#
        + #""networkIdentity":{"chat":"166@s.whatsapp.net","network":"WhatsApp"},"draft":\#(draft)}"#
    return try JSONDecoder.wire.decode(RequestForOwner.self, from: Data(json.utf8))
}

// Case `draft-ready-opens-chat`: a suggestion's push never reads as a card; a chat-draft card and a suggestion keep
// only their draft-ready ids and the pairing stamp; the tap lands on the chat page; a changed draft answers nothing.

@Test func aSuggestionPushParsesAsASuggestionNeverACard() {
    let info: [AnyHashable: Any] = [
        "kind": DraftReadyNotification.suggestionKind, "pushId": "push_9",
        DraftReadyNotification.keptKey: DraftReadyNotification.keptText(shown),
        OwnerRequestNotification.lifeKey: origin.absoluteString, OwnerRequestNotification.pairingKey: "c1",
    ]
    let route = NotificationRoute(userInfo: info)
    #expect(
        route
            == .suggestion(
                "push_9", kept: DraftReadyNotification.keptText(shown), life: origin.absoluteString, client: "c1"))
    #expect(route?.pushId == "push_9" && route?.cardPushId == nil)
    #expect(DraftReadyNotification.kept(in: info) == shown)
}

@Test func aChatDraftCardKeepsOnlyItsDigest() throws {
    let note = OwnerRequestNotification.of(try card(), card: "{}")
    #expect(
        note.title == "Draft for Mai Tran is ready" && note.body == "On my way"
            && note.category == OwnerRequestNotification.sendCategory)
    #expect(Set(note.kept.keys) == [DraftReadyNotification.keptKey])
    #expect(note.kept.values.allSatisfy { !$0.contains("chat:") && !$0.contains("166@") && !$0.contains("Mai") })
    #expect(
        DraftReadyNotification.kept(in: note.kept) == .init(digest: DraftReadyNotification.digest(of: ["On my way"])))
    // A mail, or a draft with files, is an ordinary card: kept whole, its draft drawn from it.
    let mail = try card(draft: #"{"to":"Mai Tran","channel":"mail","from":"me@example.test","text":"Signed."}"#)
    #expect(Set(OwnerRequestNotification.of(mail, card: "{}").kept.keys) == [OwnerRequestNotification.userInfoKey])
}

@Test func aSuggestionIsWrittenWithEveryBubbleAndKeepsItsIds() throws {
    let written = try #require(DraftReadyNotification.written(try suggestions("read_quick_suggestions_ready")))
    #expect(written.title == "Draft for Ben is ready" && written.body == "Parfait\nà 8h alors" && written.kept == shown)
    let kept = DraftReadyNotification.keptText(written.kept)
    #expect(!kept.contains("chat:") && !kept.contains("msg:") && !kept.contains("Ben"))
    #expect(DraftReadyNotification.written(try suggestions("read_quick_suggestions_none")) == nil)
    #expect(DraftReadyNotification.written(try suggestions("read_quick_suggestions_gone")) == nil)
}

@Test func aSuggestionLandsOnItsChatWithItsBubblesInTheComposer() throws {
    let landing = NotifiedDraft.of(try suggestions("read_quick_suggestions_ready"), kept: shown)
    guard case .chat(let target, let name, let composer?, nil) = landing else {
        Issue.record("\(String(describing: landing))")
        return
    }
    #expect(target == .chat(ben) && name == "Ben" && composer.suggestion.bubbles == ["Parfait", "à 8h alors"])
    #expect(composer.seenUpTo?.description == "msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3")
    // Changed since it was shown, or none made: the chat, an empty composer. Gone: its chat, if the read still names
    // it, with "That draft was already handled"; else nothing (Messaging's list says it).
    let changed = DraftReadyNotification.Kept(suggestion: shown.suggestion, digest: "other")
    #expect(
        NotifiedDraft.of(try suggestions("read_quick_suggestions_ready"), kept: changed)
            == .chat(.chat(ben), name: "Ben", composer: nil))
    #expect(
        NotifiedDraft.of(try suggestions("read_quick_suggestions_none"), kept: shown)
            == .chat(.chat(ben), name: "Ben", composer: nil))
    #expect(NotifiedDraft.of(try suggestions("read_quick_suggestions_gone"), kept: shown) == nil)
    let goneInBen = try JSONDecoder.wire.decode(
        QuickSuggestions.self,
        from: Data(
            (#"{"state":"gone","chat":{"ref":"chat:whatsapp|33600000001@s.whatsapp.net","#
                + #""name":"Ben","source":"whatsapp"}}"#).utf8))
    #expect(
        NotifiedDraft.of(goneInBen, kept: shown)
            == .chat(.chat(ben), name: "Ben", composer: nil, notice: "That draft was already handled"))
}

@Test func aChatDraftCardLandsOnItsChatPageAndAnOrdinaryCardOnItself() throws {
    let mai = ChatRef(source: "whatsapp", key: "166@s.whatsapp.net")
    #expect(NotifiedDraft.of(try card()) == .chat(.chat(mai), name: "Mai Tran", composer: nil))
    let mail = try card(draft: #"{"to":"Mai Tran","channel":"mail","from":"me@example.test","text":"Signed."}"#)
    #expect(NotifiedDraft.of(mail) == .card)
}

@Test func aCardWhoseDraftChangedAnswersNothing() throws {
    let note = OwnerRequestNotification.of(try card(), card: "{}")
    #expect(DraftReadyNotification.refusal(of: try card(), in: note.kept) == nil)
    let redone = try card(draft: #"{"to":"Mai Tran","channel":"whatsapp","text":"On my way, 10 min"}"#)
    #expect(DraftReadyNotification.refusal(of: redone, in: note.kept) == "That draft changed. Open the chat")
    // An ordinary card kept whole has no digest to check.
    #expect(DraftReadyNotification.refusal(of: redone, in: [OwnerRequestNotification.userInfoKey: "{}"]) == nil)
}

@Test func aSuggestionHasSendAndEditButNoLater() {
    #expect(DraftReadyNotification.actions(isSuggestion: true).map(\.identifier) == ["send", "edit"])
    #expect(DraftReadyNotification.actions(isSuggestion: false).map(\.identifier) == ["send", "edit", "later"])
}

// Case `suggestion-sent-from-notification`: Send re-reads the suggestion in memory, asks his typed card from it, and
// asks nothing when the bubbles changed, the suggestion went or the kept ids are another pairing's.

private func ask(_ life: FakeLife, kept: DraftReadyNotification.Kept? = shown, client: String? = "c1") async
    -> SuggestionNotificationAnswer.Asked
{
    await SuggestionNotificationAnswer.ask(
        pushId: "push_9", kept: kept, stamp: PairingStamp(life: origin.absoluteString, client: client),
        pairedWith: PairingTarget(origin: origin, clientID: "c1"), api: life)
}

@Test func sendSubmitsOwnerMessageFromSuggestion() async throws {
    let life = FakeLife()
    #expect(await ask(life) == .card(ref: "dec_000000000001", to: "Ben"))
    let typed = try #require(life.typedAsks.withLock { $0.first })
    #expect(typed.draft.channel == "whatsapp" && typed.draft.to == ben.key)
    #expect(typed.draft.bubbles == ["Parfait", "à 8h alors"] && typed.draft.translations == ["Perfect", "8 then"])
    #expect(
        typed.draft.text == nil && typed.seenUpTo?.description == "msg:whatsapp|whatsapp:33600000001@s.whatsapp.net/3")
    #expect(typed.fromSuggestion == shown.suggestion)
    let json = String(decoding: try JSONEncoder().encode(typed), as: UTF8.self)
    #expect(!json.contains("\"text\"") && json.contains("\"fromSuggestion\":\"sug_"))
}

@Test func oneBubbleGoesAsTextWithItsTranslation() {
    let suggestion = QuickSuggestions.Suggestion(id: "sug_1", bubbles: ["Parfait"], translations: ["Perfect"])
    let one = OwnerComposedMessage(suggestion, in: ben, forMessage: nil)
    #expect(one.draft.text == "Parfait" && one.draft.translation == "Perfect" && one.draft.bubbles == nil)
}

@Test func sendAsksNothingWhenTheDraftChangedWentOrIsAnotherPairings() async {
    let life = FakeLife()
    #expect(
        await ask(life, kept: .init(suggestion: shown.suggestion, digest: "other"))
            == .refused("That draft changed. Open the chat"))
    #expect(await ask(life, client: "c2") == .refused(SuggestionNotificationAnswer.openIt))
    #expect(await ask(life, kept: nil) == .refused(SuggestionNotificationAnswer.openIt))
    life.suggested = { try wireText("life/read_quick_suggestions_gone.json") }
    #expect(await ask(life) == .refused("That draft was already handled"))
    #expect(life.typedAsks.withLock { $0.isEmpty })
}

@Test func aWroteSinceRefusalShowsAsLifeWordsIt() {
    for reason in ["Not sent: Mai wrote since you started typing", "Not sent: you wrote since you started typing"] {
        var failure = ActionFailure(reason: reason, retry: .no)
        failure.wrote = .init(at: nil, by: "Mai", text: nil)
        #expect(SuggestionNotificationAnswer.outcome(.failed(failure, steps: []), to: "Ben").line == reason)
    }
}
