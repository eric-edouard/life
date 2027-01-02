@testable import LifeActions
@testable import LifeMessaging
import LifeNavigation
@testable import LifeReadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Synchronization
import Testing
import Wire

// A long-pressed message's acts (§10.5, §5.5): which the menu offers, and what each asks, with a fake Life.

private let ben = ChatRef(source: "whatsapp", key: "33600000001@s.whatsapp.net")
private let cleo = ChatRef(source: "telegram", key: "4400000002")
private let sentAt = Date(timeIntervalSince1970: 1_796_000_000)

/// The fixture's page: Ben's sticker (3), his photo with words (2), his own "Dinner on friday?" (1), his voice note (0).
private func fixturePage() throws -> ChatPage { try ChatPage.parsed(wireText("life/read_messaging_chat_page.json")) }

private func message(_ n: Int) throws -> ChatMessage {
    try #require(try fixturePage().messages.first { $0.id.description.hasSuffix("/\(n)") })
}

private func takes(edit: ChatTakes.Window? = nil, unsend: ChatTakes.Window? = nil, reply: Bool = true) -> ChatTakes {
    ChatTakes(file: true, mentions: false, reaction: .any, reply: reply, typing: false, edit: edit, unsend: unsend)
}

/// A value a test changes, read from any closure.
private final class Box<T>: @unchecked Sendable {
    var value: T
    init(_ value: T) { self.value = value }
}

@MainActor private func messaging(
    _ life: FakeLife, outOfReach: Box<Bool> = Box(false), forwardClaims: UserDefaults? = nil
)
    async -> MessagingStore
{
    let store = MessagingStore(api: life, generation: PairingGeneration(), forwardClaims: forwardClaims) {
        Date(timeIntervalSince1970: 0)
    }
    store.pairedLife = { PairedLife(origin: lifeA, generation: 0) }
    store.isOutOfReach = { outOfReach.value }
    await store.page(.chat(ben)).open()
    return store
}

/// merged-page-acts-own-chat: capabilities and typed cards stay with the message's member chat.
@Test func mergedPageActsOwnChat() throws {
    let head = try ChatPage.parsed(wireText("life/read_messaging_chat_page_person.json")).chat
    let mine = try message(1)
    let ownTakes = try #require(head.takes(in: mine.chat))
    #expect(ownTakes.reaction == .any && ownTakes.reply)
    let acts = mine.acts(takes: ownTakes, isTranslated: false, now: mine.at.addingTimeInterval(60))
    #expect(acts.contains(.reply) && acts.contains(.edit) && acts.contains(.unsend(window: 172800)))
    let other = try #require(head.merged?.first { $0.ref != mine.chat })
    #expect(head.takes(in: other.ref) == nil)
    #expect(head.signals(in: mine.chat)?.typing == false)
    let reaction = OwnerComposedMessage.reaction("👍", on: mine)
    #expect(reaction.draft.channel == mine.chat.source && reaction.draft.to == mine.chat.key)
}

/// Which menu items show, by `takes`, `fromMe` and age: Reply where the chat takes replies; Edit and Unsend only on
/// his own message inside each window (Edit also within its count); Forward when its words or files are all here;
/// Translate on theirs, in a language he reads translated.
@Test func theMenuOffersWhatTheChatTakesNow() throws {
    let mine = try message(1)
    let theirs = try message(2)
    let window = takes(edit: .init(maxAgeS: 900, maxCount: 5), unsend: .init(maxAgeS: 120))
    let now = mine.at.addingTimeInterval(60)
    #expect(mine.acts(takes: window, isTranslated: false, now: now) == [.reply, .edit, .unsend(window: 120), .forward])
    // Past Unsend's two minutes, inside Edit's fifteen.
    #expect(
        mine.acts(takes: window, isTranslated: false, now: now.addingTimeInterval(120)) == [.reply, .edit, .forward])
    // Past both; a chat that takes no replies; a merged page (no takes); Translate also shows on his own translated message.
    #expect(mine.acts(takes: takes(reply: false), isTranslated: false, now: now) == [.forward])
    #expect(mine.acts(takes: nil, isTranslated: true, now: now) == [.forward, .translate])
    #expect(mine.translatable == mine.text)
    // Theirs: never Edit or Unsend; Translate only when translated for him.
    #expect(theirs.acts(takes: window, isTranslated: true, now: now) == [.reply, .forward, .translate])
    #expect(theirs.acts(takes: window, isTranslated: false, now: now) == [.reply, .forward])
    // Unsend with no limit.
    #expect(
        mine.acts(takes: takes(unsend: .init(maxAgeS: nil)), isTranslated: false, now: .distantFuture).contains(
            .unsend(window: nil)))
}

/// Regression case `reaction-card-silent-two-calls`: a pick asks one typed card (a `reaction` on the message, in the
/// message's own chat, even on a merged page sending through another network), then answers it once, never through
/// the page's held Sends; a tap on his own reaction takes it back with `act_in_chat {unreact, key}`.
@Test @MainActor func aReactionIsOneOwnerMessageAnsweredAtOnce() async throws {
    let life = FakeLife()
    let store = await messaging(life)
    let answered = Box<[AnswerRequest]>([])
    store.answer = { request, _ in
        answered.value.append(request)
        return .idle
    }
    let photo = try message(2)
    await store.page(.person("person:ben")).open()
    let end = await store.react("❤️", on: photo, in: .person("person:ben"))
    let card = try #require(life.typedAsks.withLock { $0 }.only)
    #expect(card.draft.reaction == "❤️")
    // Life matches the bare read id (`e.id === draft.onMessage`), never the `msg:` ref.
    #expect(card.draft.onMessage == photo.id.id)
    #expect(card.chat == ben)
    #expect(card.draft.text == nil && card.draft.bubbles == nil && card.seenUpTo == nil)
    let askedCard = try JSONDecoder.wire.decode(
        OwnerMessageSubmission.self, from: Data(wireText("life/submit_request_for_owner_typed.json").utf8))
    #expect(
        answered.value == [
            AnswerRequest(
                ref: "dec_000000000001", options: [OwnerComposedMessage.send], cardVersion: askedCard.cardVersion)
        ])
    guard case .answered(let ref, _) = end else {
        Issue.record("\(end)")
        return
    }
    #expect(ref == "dec_000000000001")
    #expect(store.sends(.chat(ben)).outgoing.isEmpty)

    #expect(await store.act(.unreact("❤️", on: photo)) == .done)
    let act = try #require(life.chatActs.withLock { $0 }.only)
    #expect(act == ChatAct(chat: ben, act: .unreact, message: photo.id, key: "❤️"))
}

/// Regression case `unsend-needs-confirmation` (Kit's half; the app asks `act` only after the `.confirm` naming the
/// window): the act always says `confirmed: true`, Life's refusal comes back in its words, and out of reach nothing
/// is asked.
@Test @MainActor func anUnsendSaysItWasConfirmedAndShowsLifesRefusal() async throws {
    let life = FakeLife()
    let outOfReach = Box(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let mine = try message(1)
    life.actAnswer = { _ in try wireText("life/act_in_chat_refused.json") }
    #expect(
        await store.act(.unsend(mine))
            == .notDone("Not deleted: this chat allows unsending for 2 minutes after it was sent."))
    #expect(life.chatActs.withLock { $0 }.only == ChatAct(chat: ben, act: .unsend, message: mine.id, confirmed: true))
    life.actAnswer = { _ in try wireText("life/act_in_chat_unsure.json") }
    if case .unsure = await store.act(.unsend(mine)) {} else { Issue.record("not unsure") }
    outOfReach.value = true
    #expect(await store.act(.unsend(mine)) == .outOfReach)
    #expect(life.chatActs.withLock { $0 }.count == 2)
}

/// Regression case `edit-own-message-typed`: Edit fills his composer with the message's words; Send asks a typed card
/// with `replacesMessage` and `text` alone, into the message's own chat (on a merged page too); an edit takes one
/// bubble and no files; a Send given back returns to editing the same message.
@Test func editingHisMessageAsksOneReplacingCard() throws {
    var slot = ComposerStore<String>.Slot()
    slot.target = .editMessage(MessageRef("msg:telegram|telegram:4400000002/7")!, cleo)
    slot.text = "Dinner on Saturday?"
    let card = try #require(slot.ownerComposedMessage(into: ben, isTranslated: false, files: [], newest: nil))
    #expect(card.draft.replacesMessage == "telegram:4400000002/7")
    #expect(
        String(decoding: try JSONEncoder().encode(card), as: UTF8.self).contains(
            #""replacesMessage":"telegram:4400000002\/7""#))
    #expect(card.draft.text == "Dinner on Saturday?")
    #expect(card.chat == cleo)
    #expect(card.draft.onMessage == nil && card.draft.bubbles == nil && card.draft.files == nil)
    #expect(card.returned.target == slot.target)
    #expect(card.returned.bubbles.map(\.words) == ["Dinner on Saturday?"])
    #expect(
        slot.ownerComposedMessage(
            into: ben, isTranslated: false, files: [ThreadFile(id: "up_1", name: "a", type: "b")], newest: nil) == nil)
    slot.bubbles.insert(ComposerBubble(words: "Hi"), at: 0)
    #expect(slot.ownerComposedMessage(into: ben, isTranslated: false, files: [], newest: nil) == nil)
}

/// Regression case `forward-sent-as-previewed` (Kit's half): the digest is the Mac's `forwardDigestOf` over the words
/// and each file's bytes (the same value, checked against the server's function); Send asks a typed card with
/// `forwards: {message, digest}` into the picked chat, seen up to the newest the preview read there, and answers it;
/// Life's refusal ("changed since you previewed it") asks nothing more; out of reach, nothing is read or asked.
@Test @MainActor func aForwardGoesAsPreviewed() async throws {
    // `forwardDigestOf("Boat \"leaves\" at 7\n/ à bientôt 🙂\u0001", [sha256("photo bytes")])` on the Mac.
    #expect(
        ForwardDigest.of(text: "Boat \"leaves\" at 7\n/ à bientôt 🙂\u{01}", files: [Data("photo bytes".utf8)])
            == "fd2d66433354b7a3ea85aaa4b238e41de7b2b0bd408e729862335be6d9f822e6")
    #expect(
        ForwardDigest.of(text: "\u{FFFC} ", files: [])
            == "055539df4a0b804c58caf46c0cd2941af10d64c1395ddd8e50b5f55d945841e6")

    let life = FakeLife()
    let outOfReach = Box(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let answered = Box<[AnswerRequest]>([])
    store.answer = { request, _ in
        answered.value.append(request)
        return .failed(ActionFailure(reason: "Not sent", retry: .allowed), steps: [])
    }
    let photo = try message(2)
    let read = try #require(await store.newestSecond(in: ben))
    let newest = try #require(try read.get().first)
    let end = await store.forward(photo, into: ben, seen: [newest])
    let card = try #require(life.typedAsks.withLock { $0 }.only)
    #expect(
        card.draft.forwards
            == .init(message: photo.id.description, digest: ForwardDigest.of(text: photo.text, files: [Data()])))
    #expect(card.chat == ben && card.seenUpTo == newest.id && card.sameSecond == nil)
    #expect(card.draft.text == nil && card.draft.files == nil)
    #expect(answered.value.map(\.ref) == ["dec_000000000001"])
    guard case .answered = end else {
        Issue.record("\(end)")
        return
    }

    life.typedAnswer = { _ in throw MCPError.refused("Not asked: that message changed since you previewed it.") }
    #expect(
        await store.forward(photo, into: ben, seen: [newest])
            == .notAsked("Not asked: that message changed since you previewed it."))
    #expect(answered.value.count == 1)

    outOfReach.value = true
    let reads = life.chatFileReads.withLock { $0 }
    #expect(await store.forward(photo, into: ben, seen: [newest]) == .outOfReach)
    #expect(life.chatFileReads.withLock { $0 } == reads)
    #expect(life.typedAsks.withLock { $0 }.count == 2)
}

/// A forward into a chat whose newest second holds two messages (an album, a burst) is seen up to the newest and names
/// the other in `sameSecond`, from the preview's own read: else the Mac counts it as written since, and refuses it.
@Test @MainActor func aForwardNamesTheNewestSecondItSaw() async throws {
    let life = FakeLife()
    // Ben's photo (2) stamped in the same second as his sticker (3), the newest.
    life.paged = { _ in
        try wireText("life/read_messaging_chat_page.json").replacingOccurrences(
            of: "09:12:00.000Z", with: "09:13:00.400Z"
        ).replacingOccurrences(of: #""state": "unknown""#, with: #""state": "ready""#)
    }
    // Ben's page never opened: only the list says WhatsApp is ready.
    let store = MessagingStore(api: life, generation: PairingGeneration()) { Date(timeIntervalSince1970: 0) }
    store.pairedLife = { PairedLife(origin: lifeA, generation: 0) }
    store.isOutOfReach = { false }
    store.answer = { _, _ in .idle }
    await store.list.refresh()
    let seen = try #require(await store.newestSecond(in: ben)).get()
    #expect(seen.map { String($0.id.description.suffix(2)) } == ["/3", "/2"])
    _ = await store.forward(try message(1), into: ben, seen: seen)
    let card = try #require(life.typedAsks.withLock { $0 }.only)
    #expect(card.seenUpTo == seen[0].id && card.sameSecond == [seen[1].id.description])
}

/// Regression case `offline-send-never-queued` (Kit's half, the chat's network down with Life in reach): no unsend,
/// unreact, reaction or forward is called, and a reaction says so.
/// spec 5.1: a phone not paired to send sends nothing and takes no chat act, whatever the network says.
@Test @MainActor func nothingGoesFromAPhoneNotPairedToSend() async throws {
    let life = FakeLife()
    life.listed = { _ in try wireText("life/read_chat_list.json") }  // written without the phone's claim
    let store = await messaging(life)
    #expect(store.canSend(in: .chat(ben), through: "whatsapp"))
    await store.list.refresh()
    #expect(store.isUnpairedToSend)
    #expect(store.canSend(in: .chat(ben), through: "whatsapp") == false)
    #expect(await store.act(.unsend(try message(1))) == .outOfReach)
}

/// A draft card's Send is never off without its reason under it: Life out of reach, then the draft's network down.
@Test @MainActor func aDraftsSendOffSaysWhy() async throws {
    let life = FakeLife()
    life.paged = { _ in
        try wireText("life/read_messaging_chat_page.json").replacingOccurrences(
            of: "\"state\": \"unknown\"", with: "\"state\": \"down\"")
    }
    let store = await messaging(life)
    #expect(store.whyNotSendDraft(through: nil) == nil)
    #expect(
        store.whyNotSendDraft(through: "whatsapp", in: .chat(ben)) == "WhatsApp isn’t connected.")
    store.isOutOfReach = { true }
    #expect(store.whyNotSendDraft(through: nil) == "Sending needs your computer.")
    #expect(store.whyNotSendDraft(through: "whatsapp", in: .chat(ben)) == "Sending needs your computer.")
}

/// The list as Life sends it, with this phone paired to send or not and WhatsApp in `state`.
private func listWhere(sendsFromHere: Bool = true, whatsapp state: String) throws -> String {
    try wireText("life/read_chat_list.json")
        .replacingOccurrences(of: #""state": "unknown""#, with: #""state": "\#(state)""#)
        .replacingOccurrences(of: #""sendsFromHere": false"#, with: #""sendsFromHere": \#(sendsFromHere)"#)
}

private func whatsappIntegration(_ more: String = #""requirements":[],"canReconnectFromPhone":true"#) throws
    -> IntegrationList
{
    try JSONDecoder.wire.decode(
        IntegrationList.self,
        from: Data(
            """
            [{"id":"network:whatsapp","name":"WhatsApp","group":"messaging","icon":"whatsapp","privacy":"",
              "state":"waiting_on_user",\(more)}]
            """.utf8))
}

/// A draft's or a forward's Send held by the pairing or a sign-in names its one way out, from typed facts alone;
/// anything else that holds it (out of reach, down, connecting, unknown, a permission of the computer) offers none.
@Test @MainActor func aHeldSendOffersPairReconnectOrThePIN() async throws {
    let life = FakeLife()
    let outOfReach = Box(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let integrations = try whatsappIntegration()
    func way(_ integrations: IntegrationList?, card: RequestForOwner? = nil) -> SendRecovery? {
        store.sendRecovery(through: "whatsapp", in: .chat(ben), integrations: integrations, card: card)
    }

    life.listed = { _ in try listWhere(whatsapp: "signed_out") }
    await store.list.refresh(isWhole: true)
    #expect(store.sendBlocker(through: "whatsapp", in: .chat(ben)) == .signedOut)
    #expect(way(integrations) == .reconnect(.reconnectNetwork("whatsapp")))
    // Not read yet: held, its way out still unknown.
    #expect(way(nil) == nil)
    #expect(way(try whatsappIntegration(#""requirements":[]"#)) == nil)
    let noAccess = #"{"kind":"permission","check":"full_disk_access","done":false}"#
    #expect(way(try whatsappIntegration(#""canReconnectFromPhone":true,"requirements":[\#(noAccess)]"#)) == nil)
    let pin = try JSONDecoder.wire.decode(
        RequestForOwner.self,
        from: Data(
            """
            {"ref":"fix:signed-out/whatsapp","cardVersion":"0123456789abcdef","group":"fix","title":"WhatsApp","asker":"life",
             "question":"Sign in","clips":[],"likelyPeople":[],"links":[],"options":[],
             "needs":[{"kind":"text","line":"PIN: 1234","label":"PIN","text":"1234"}]}
            """.utf8))
    #expect(way(integrations, card: pin) == .showPIN("fix:signed-out/whatsapp"))
    // Mail has no network of Life's to sign in to.
    #expect(store.sendBlocker(through: nil) == nil)
    outOfReach.value = true
    #expect(store.sendBlocker(through: "whatsapp", in: .chat(ben)) == nil && way(integrations) == nil)
    outOfReach.value = false

    for state in ["ready", "connecting", "down", "unknown"] {
        life.listed = { _ in try listWhere(whatsapp: state) }
        await store.list.refresh(isWhole: true)
        #expect(store.sendBlocker(through: "whatsapp", in: .chat(ben)) == nil && way(integrations) == nil)
    }

    life.listed = { _ in try listWhere(sendsFromHere: false, whatsapp: "signed_out") }
    await store.list.refresh(isWhole: true)
    #expect(store.sendBlocker(through: "whatsapp", in: .chat(ben)) == .unpaired)
    #expect(way(integrations, card: pin) == .pair)
}

/// Signing in again sends nothing by itself: the forward held meanwhile goes on his next Send alone.
@Test @MainActor func aForwardHeldBySignInWaitsForHisNextSend() async throws {
    let life = FakeLife()
    let store = await messaging(life)
    store.answer = { _, _ in .idle }
    life.listed = { _ in try listWhere(whatsapp: "signed_out") }
    await store.list.refresh(isWhole: true)
    let mine = try message(1)
    #expect(await store.forward(mine, into: ben, seen: []) == .outOfReach)
    life.listed = { _ in try listWhere(whatsapp: "ready") }
    await store.list.refresh(isWhole: true)
    #expect(store.canSend(in: .chat(ben), through: "whatsapp"))
    #expect(life.typedAsks.withLock { $0 }.isEmpty)
    _ = await store.forward(mine, into: ben, seen: [])
    #expect(life.typedAsks.withLock { $0 }.count == 1)
}

/// A forward is claimed before Life is asked to send it, so nothing he does meanwhile (a second tap, the sheet closed and
/// opened again, the app killed and relaunched) sends it twice. Another chat's and another message's are their own.
@Test @MainActor func aForwardIsClaimedBeforeItLeaves() async throws {
    let life = FakeLife()
    let suite = "forward-claims-\(UUID())"
    let claims = try #require(UserDefaults(suiteName: suite))
    defer { claims.removePersistentDomain(forName: suite) }
    let store = await messaging(life, forwardClaims: claims)
    let relaunched = await messaging(life, forwardClaims: claims)
    let mine = try message(1)
    let other = try message(2)
    let sent = ActionState<ActionProof>.succeeded(
        .answered(
            try JSONDecoder.wire.decode(
                AnswerResult.self, from: Data(#"{"ref":"dec_1","kind":"agent question","send":{"state":"sent"}}"#.utf8))
        ),
        steps: [])
    let sends = Box(0)
    let isHeldMeanwhile = Box(false)
    store.answer = { _, _ in
        sends.value += 1
        let again = await store.forward(mine, into: ben, seen: [])
        let afterRelaunch = await relaunched.forward(mine, into: ben, seen: [])
        if case .notAsked = again, case .notAsked = afterRelaunch {
            isHeldMeanwhile.value =
                store.isUnsureForward(mine, into: ben) && relaunched.isUnsureForward(mine, into: ben)
                && !store.isUnsureForward(mine, into: cleo) && !store.isUnsureForward(other, into: ben)
        }
        return sent
    }
    #expect(await store.forward(mine, into: ben, seen: []).whyNotSent == nil)
    #expect(isHeldMeanwhile.value && sends.value == 1 && life.typedAsks.withLock { $0 }.count == 1)
    // It surely went: forwarding it again is his to ask.
    #expect(!store.isUnsureForward(mine, into: ben) && !relaunched.isUnsureForward(mine, into: ben))
}

/// Only an end that settles it gives a forward back: a lost answer, one in part, handed over then refused, or with no
/// word of its end stays claimed after a relaunch; what surely did not go, or was never asked, is offered again. What is
/// kept names no chat, and another pairing starts with none.
@Test @MainActor func onlyASettledEndGivesAForwardBack() async throws {
    let life = FakeLife()
    let suite = "forward-claims-\(UUID())"
    let claims = try #require(UserDefaults(suiteName: suite))
    defer { claims.removePersistentDomain(forName: suite) }
    let store = await messaging(life, forwardClaims: claims)
    let mine = try message(1)
    let handed = ActionStep(id: "handed", passedAt: sentAt)
    var refused = ActionFailure(reason: "Refused", retry: .no)
    #expect(ChatAnswerEnd.answered(ref: "a", .failed(refused, steps: [handed])).isForwardSettled)
    refused.kind = "refused"
    let unsettled: [ActionState<ActionProof>] = [
        .failed(ActionFailure(reason: "Dropped", retry: .no, mayHaveHappened: true), steps: []),
        .failed(ActionFailure(reason: "Dropped", retry: .allowed, isSameTap: true), steps: []),
        .failed(refused, steps: [handed]), .idle, .running(steps: [handed], limit: nil),
    ]
    for state in unsettled {
        store.startOver()
        await store.page(.chat(ben)).open()
        store.answer = { _, _ in state }
        let asked = life.typedAsks.withLock { $0 }.count
        let end = await store.forward(mine, into: ben, seen: [])
        #expect(end != .outOfReach && life.typedAsks.withLock { $0 }.count == asked + 1, "\(state)")
        let relaunched = await messaging(life, forwardClaims: claims)
        #expect(store.isUnsureForward(mine, into: ben) && relaunched.isUnsureForward(mine, into: ben), "\(state)")
        let replay = await relaunched.forward(mine, into: ben, seen: [])
        guard case .notAsked = replay else {
            Issue.record("Expected blocked replay for \(state), got \(replay)")
            continue
        }
        #expect(life.typedAsks.withLock { $0 }.count == asked + 1, "\(state)")
    }
    #expect(!"\(claims.persistentDomain(forName: suite) ?? [:])".contains(ben.key))
    store.startOver()
    #expect(!store.isUnsureForward(mine, into: ben))
    #expect(!(await messaging(life, forwardClaims: claims)).isUnsureForward(mine, into: ben))

    await store.page(.chat(ben)).open()
    let sent = ActionState<ActionProof>.succeeded(
        .answered(
            try JSONDecoder.wire.decode(
                AnswerResult.self, from: Data(#"{"ref":"dec_1","kind":"agent question","send":{"state":"sent"}}"#.utf8))
        ),
        steps: [])
    store.answer = { _, _ in sent }
    let sentEnd = await store.forward(mine, into: ben, seen: [])
    #expect(sentEnd.whyNotSent == nil)
    #expect(
        !store.isUnsureForward(mine, into: ben)
            && !(await messaging(life, forwardClaims: claims)).isUnsureForward(mine, into: ben))

    store.answer = { _, _ in .failed(ActionFailure(reason: "Not sent", retry: .allowed), steps: []) }
    let notSent = await store.forward(mine, into: ben, seen: [])
    #expect(notSent.whyNotSent == "Not sent")
    #expect(
        !store.isUnsureForward(mine, into: ben)
            && !(await messaging(life, forwardClaims: claims)).isUnsureForward(mine, into: ben))

    life.typedAnswer = { _ in throw MCPError.refused("That message changed since you previewed it.") }
    let notAsked = await store.forward(mine, into: ben, seen: [])
    #expect(notAsked == .notAsked("That message changed since you previewed it."))
    #expect(
        !store.isUnsureForward(mine, into: ben)
            && !(await messaging(life, forwardClaims: claims)).isUnsureForward(mine, into: ben))
}

/// The first try was cut off before Life said it handed anything over, and its repeat was refused, the card being closed:
/// the first may still go, so the forward stays claimed. Refused with no try cut off, it surely did not go.
@Test(arguments: [(MCPError.streamDropped, true), (.unreachable, false)])
@MainActor func aForwardCutOffThenRefusedIsNeverSentAgain(first: MCPError, isHeld: Bool) async throws {
    let life = FakeLife()
    life.answers = [{ _ in throw first }, { _ in throw MCPError.refused("Not done: it is no longer open.") }]
    let store = await messaging(life)
    store.answer = { request, paired in
        let state = Mutex(ActionState<ActionProof>.idle)
        await LifeActions(api: life, pause: { _ in }).answer(request, key: "tap-1", for: paired) { event in
            state.withLock { $0.apply(event) }
        }
        return state.withLock { $0 }
    }
    let mine = try message(1)
    let end = await store.forward(mine, into: ben, seen: [])
    #expect(end.whyNotSent == "Not done: it is no longer open.")
    #expect(life.keys.withLock { $0 } == ["tap-1", "tap-1"])
    #expect(store.isUnsureForward(mine, into: ben) == isHeld)
}

/// How a forward's first try ended, how each repeat did (nil: the same), and whether it stays claimed.
private struct ForwardEnd: Sendable {
    let first: Reply
    var repeated: Reply?
    let isHeld: Bool

    static let refusal: Reply = .json(resultMessage("Not done: it is no longer open.", isError: true))
    static let lost: Reply = Reply(failure: .networkConnectionLost)
    static let unreached: Reply = Reply(failure: .cannotConnectToHost)
    static let turnedAway: Reply = Reply(failure: .userAuthenticationRequired)
    static let all: [Self] = [
        Self(first: lost, isHeld: true),
        Self(first: lost, repeated: refusal, isHeld: true),
        Self(first: lost, repeated: unreached, isHeld: true),
        Self(first: lost, repeated: turnedAway, isHeld: true),
        Self(first: Reply(status: 502), repeated: refusal, isHeld: true),
        Self(first: Reply(status: 504), repeated: refusal, isHeld: true),
        Self(first: Reply(failure: .timedOut), isHeld: true),
        Self(first: unreached, isHeld: false),
        Self(first: unreached, repeated: refusal, isHeld: false),
        Self(first: turnedAway, isHeld: false),
    ]
}

/// The real client under a forward, over a stub. A connection lost before any byte came back, or a proxy's page, may
/// have carried it, so a refusal of its repeat gives nothing back. No connection at all, or a phone turned away, surely
/// sent nothing: it is his to send again.
@Test(arguments: ForwardEnd.all)
@MainActor private func aForwardIsGivenBackOnlyWhenNothingCanHaveLeft(end: ForwardEnd) async throws {
    let host = newHost()
    let calls = Mutex(0)
    let session = Stub.session(host: host) { _ in
        let isFirst = calls.withLock { count in
            count += 1
            return count == 1
        }
        return isFirst ? end.first : end.repeated ?? end.first
    }
    let paired = LifeSession(
        store: MemoryStore(credentials(host: host)), oauth: LifeOAuth(session: session) { epoch }
    ) { epoch }
    let api = MCPLifeAPI(client: MCPClient(session: paired, urlSession: session))
    let store = await messaging(FakeLife())
    store.answer = { request, _ in
        let state = Mutex(ActionState<ActionProof>.idle)
        await LifeActions(api: api, pause: { _ in }).answer(
            request, key: "tap-1", for: PairedLife(origin: testURL("https://\(host)"), generation: 0)
        ) { event in
            state.withLock { $0.apply(event) }
        }
        return state.withLock { $0 }
    }
    let mine = try message(1)
    let whyNotSent = await store.forward(mine, into: ben, seen: []).whyNotSent
    #expect(whyNotSent != nil)
    #expect(Stub.requested(host))
    #expect(store.isUnsureForward(mine, into: ben) == end.isHeld)
}

@Test @MainActor func nothingGoesToAChatWhoseNetworkIsDown() async throws {
    let life = FakeLife()
    life.paged = { _ in
        try wireText("life/read_messaging_chat_page.json").replacingOccurrences(
            of: "\"state\": \"unknown\"", with: "\"state\": \"down\"")
    }
    let store = await messaging(life)
    let mine = try message(1)
    #expect(store.canSend(in: .chat(ben), through: "whatsapp") == false)
    #expect(await store.act(.unsend(mine)) == .outOfReach)
    #expect(await store.act(.unreact("❤️", on: mine)) == .outOfReach)
    #expect(await store.react("❤️", on: mine, in: .chat(ben)) == .outOfReach)
    #expect(await store.forward(mine, into: ben, seen: []) == .outOfReach)
    #expect(life.chatActs.withLock { $0 }.isEmpty && life.typedAsks.withLock { $0 }.isEmpty)
    #expect(ChatAnswerEnd.outOfReach.whyNotSent == "Life or the chat’s app is out of reach")
}

/// Edit keeps what he was writing in that chat (§10.5 "his words stay in the field"): back when he leaves the edit,
/// and once it went; a second Edit meanwhile keeps the first words, not the edit's.
@Test func anEditGivesBackWhatHeWasWriting() {
    var slot = ComposerStore<String>.Slot()
    slot.target = .reply(MessageRef("msg:telegram|telegram:4400000002/5")!)
    slot.text = "See you at 8, bring the keys"
    let before = slot
    slot.edit(MessageRef("msg:telegram|telegram:4400000002/7")!, in: cleo, words: "Dinner on friday?")
    #expect(slot.text == "Dinner on friday?" && slot.bubbles.count == 1)
    slot.edit(MessageRef("msg:telegram|telegram:4400000002/8")!, in: cleo, words: "Lunch?")
    slot.clear()
    #expect(slot == before)
    slot.edit(MessageRef("msg:telegram|telegram:4400000002/7")!, in: cleo, words: "Dinner on Saturday?")
    slot.clear()
    #expect(slot.text == "See you at 8, bring the keys")
    slot.clear()
    #expect(slot.isEmpty)
}

/// A voice note's timings come from `read_voice_note_transcript`; none out of reach.
@Test @MainActor func aVoiceNotesWordsAreReadOnPlay() async throws {
    let life = FakeLife()
    let outOfReach = Box(false)
    let store = await messaging(life, outOfReach: outOfReach)
    let note = try message(0)
    #expect(note.voice?.transcript == "On arrive dans 10 minutes")
    #expect(await store.voiceNoteWords(of: note.id) == [[0, 420, 7], [430, 910, 4]])
    outOfReach.value = true
    #expect(await store.voiceNoteWords(of: note.id) == nil)
}

extension Array {
    fileprivate var only: Element? { count == 1 ? first : nil }
}

@Test @MainActor internal func onlyConnectingAndReadyPermitASendAttempt() async throws {
    for state in ["unknown", "ok", "connecting", "ready", "down", "signed_out", "future"] {
        let life = FakeLife()
        life.paged = { _ in
            try wireText("life/read_messaging_chat_page.json").replacingOccurrences(
                of: #""state": "unknown""#, with: #""state": "\#(state)""#)
        }
        let store = await messaging(life)
        let accepted: Bool = ["connecting", "ready"].contains(state)
        #expect(store.canSend(in: .chat(ben), through: "whatsapp") == accepted)
    }
}

/// An edited draft's Send on a merged person page follows the draft's own network, never the composer's `into`:
/// WhatsApp (the draft's) up and Telegram down sends; flipped, it can't.
@Test @MainActor func anEditedDraftOnAPersonPageChecksTheDraftsOwnNetwork() async throws {
    func object(_ fixture: String) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: Data(wireText(fixture).utf8)) as? [String: Any])
    }
    func text(_ object: [String: Any]) throws -> String {
        try #require(String(data: try JSONSerialization.data(withJSONObject: object), encoding: .utf8))
    }
    func reach(whatsapp: String, telegram: String) throws -> String {
        var list = try object("life/read_chat_list.json")
        var up = try #require((list["networkReach"] as? [[String: Any]])?.first)
        up["state"] = whatsapp
        var other = up
        (other["source"], other["label"], other["state"]) = ("telegram", "Telegram", telegram)
        list["networkReach"] = [up, other]
        var owner = list["owner"] as? [String: Any] ?? [:]
        owner["sendsFromHere"] = true
        list["owner"] = owner
        return try text(list)
    }
    let person = ChatPageTarget.person("person:ben")
    var page = try object("life/read_messaging_chat_page_person.json")
    page["drafts"] = try object("life/read_messaging_chat_page_draft.json")["drafts"]
    let pageText = try text(page)
    let life = FakeLife()
    life.paged = { _ in pageText }
    let (draftsUp, draftsDown) = (
        try reach(whatsapp: "ready", telegram: "down"), try reach(whatsapp: "down", telegram: "ready")
    )
    life.listed = { _ in draftsUp }
    let store = await messaging(life)
    await store.page(person).open()
    let ref = "dec_000000000001"
    #expect(store.page(person).draftCard(ref)?.draft?.channel == "whatsapp")
    #expect(store.page(person).read.value?.chat.ref == nil)

    await store.list.refresh()
    let channel = store.page(person).draftCard(ref)?.draft?.channel
    #expect(store.canSendDraft(through: channel, in: person))
    #expect(store.canSend(in: person, through: "telegram") == false)

    life.listed = { _ in draftsDown }
    await store.list.refresh()
    #expect(store.canSendDraft(through: channel, in: person) == false)
    #expect(store.canSend(in: person, through: "telegram"))
}

@Test @MainActor func chatNoticeTracksSignOutAndRecoveryWhileThePageStaysOpen() async throws {
    let life = FakeLife()
    life.paged = { _ in try wireText("life/read_messaging_chat_page.json") }
    let store = await messaging(life)
    let page = store.page(.chat(ben))
    #expect(page.networkReach?.state == .unknown)
    for state in ["signed_out", "ready"] {
        life.listed = { _ in
            try wireText("life/read_chat_list.json").replacingOccurrences(
                of: #""state": "unknown""#, with: #""state": "\#(state)""#
            )
            .replacingOccurrences(of: #""sendsFromHere": false"#, with: #""sendsFromHere": true"#)
        }
        await store.list.refresh(isWhole: true)
        #expect(page.networkReach?.state.rawValue == state)
        #expect(store.canSend(in: .chat(ben), through: ben.source) == (state == "ready"))
        #expect(
            store.whyNotSendDraft(through: ben.source, in: .chat(ben))
                == (state == "ready" ? nil : "WhatsApp is signed out."))
    }
    #expect(page.networkReach?.notice("WhatsApp") == nil)
}

@Test @MainActor func mergedChatShowsTheSignedOutNetworkEvenWhenAnotherChatIsNewer() async throws {
    let life = FakeLife()
    life.paged = { _ in
        try wireText("life/read_messaging_chat_page_person.json").replacingOccurrences(
            of: #""state": "unknown""#, with: #""state": "ready""#)
    }
    let store = MessagingStore(api: life, generation: PairingGeneration()) { Date(timeIntervalSince1970: 0) }
    store.pairedLife = { PairedLife(origin: lifeA, generation: 0) }
    store.isOutOfReach = { false }
    let page = store.page(.person("person:ben"))
    await page.open()
    #expect(page.read.value?.chat.networks == ["telegram", "whatsapp"])
    life.listed = { _ in
        try wireText("life/read_chat_list.json").replacingOccurrences(
            of: #""state": "unknown""#, with: #""state": "signed_out", "reads": true"#)
    }
    await store.readListFirst(on: .messaging)
    #expect(page.networkReach?.state == .ready)
    #expect(page.networkNotices.map(\.source) == ["whatsapp"])
    #expect(page.networkNotices.first?.title == "WhatsApp sending paused")
    #expect(page.networkNotices.first?.reach.availability == "Read only")
    life.listed = { _ in
        try wireText("life/read_chat_list.json").replacingOccurrences(
            of: #""state": "unknown""#, with: #""state": "ready""#)
    }
    await store.list.refresh(isWhole: true)
    #expect(page.networkNotices.isEmpty)
}

/// R1: a person chat whose first/only member is WhatsApp carries that network's reach on the page itself, so a typed
/// reply stays sendable with or without a prior draft (and through draft discard + refresh) even before the chat list
/// loads or over a stale cached list; blocked cases still send nothing.
@Test @MainActor func personWhatsAppReplyStaysSendableBeforeListAndAfterDraftDiscard() async throws {
    func object(_ fixture: String) throws -> [String: Any] {
        try #require(try JSONSerialization.jsonObject(with: Data(wireText(fixture).utf8)) as? [String: Any])
    }
    func text(_ object: [String: Any]) throws -> String {
        try #require(String(data: try JSONSerialization.data(withJSONObject: object), encoding: .utf8))
    }
    func personWhatsAppPage(withDraft: Bool, reachState: String = "ready") throws -> String {
        var page = try object("life/read_messaging_chat_page_person.json")
        var chat = try #require(page["chat"] as? [String: Any])
        let merged = try #require(chat["merged"] as? [[String: Any]])
        let whatsapp = try #require(merged.first { ($0["ref"] as? String)?.hasPrefix("chat:whatsapp|") == true })
        chat["merged"] = [whatsapp]
        chat["sendVia"] = [ben.description]
        chat["networkReach"] = ["state": reachState]
        page["chat"] = chat
        page["drafts"] = withDraft ? try object("life/read_messaging_chat_page_draft.json")["drafts"] : []
        return try text(page)
    }

    let withDraftPage = try personWhatsAppPage(withDraft: true)
    let cleanPage = try personWhatsAppPage(withDraft: false)
    let downPage = try personWhatsAppPage(withDraft: false, reachState: "down")

    let clock = Box(Date(timeIntervalSince1970: 100))
    let outOfReach = Box(false)
    let life = FakeLife()
    life.paged = { _ in withDraftPage }
    let store = MessagingStore(api: life, generation: PairingGeneration(), now: { clock.value })
    store.pairedLife = { PairedLife(origin: lifeA, generation: 0) }
    store.isOutOfReach = { outOfReach.value }
    let sentProof = try JSONDecoder.wire.decode(
        AnswerResult.self, from: Data(wireText("life/answer_request_for_owner_sent.json").utf8))
    store.answer = { _, _ in .succeeded(.answered(sentProof), steps: []) }

    let person = ChatPageTarget.person("person:ben")
    let page = store.page(person)
    await page.open()
    #expect(page.read.value?.chat.ref == nil)
    #expect(page.drafts.count == 1)

    // Before chat list loads: both draft Send and typed reply Send must be enabled from the page's own reach.
    let into = try #require(page.read.value?.chat.sendsThrough(begun: nil))
    #expect(into == ben)
    #expect(store.canSendDraft(through: "whatsapp", in: person))
    #expect(store.canSend(in: person, through: into.source))

    // Discard the draft and refresh the page; a new typed reply must remain sendable with seenUpTo.
    let draft = try #require(page.drafts.first)
    let taps = DraftTaps()
    await taps.discard(draft.requestForOwner, cardVersion: draft.cardVersion, undoTime: {}, commit: { nil })
    #expect(taps.isDiscarded(draft.requestForOwner, cardVersion: draft.cardVersion))
    life.paged = { _ in cleanPage }
    await page.refreshDraftState()
    #expect(page.drafts.isEmpty)

    var slot = ComposerStore<String>.Slot()
    slot.seenUpTo = page.newest(in: into)
    slot.text = "On my way"
    let card = try #require(
        slot.ownerComposedMessage(into: into, isTranslated: false, files: [], newest: page.newest(in: into)))
    #expect(card.seenUpTo != nil)
    #expect(store.canSend(in: person, through: into.source))

    // Explicit valid send submits exactly one typed card.
    let isReadAgain = Box(false)
    life.listed = { _ in
        isReadAgain.value = true
        return try wireText("life/read_chat_list.json")
    }
    await store.sends(person).send(card)
    #expect(life.typedAsks.withLock { $0.count } == 1)
    // A send reads the page, then the list, again by itself: under way, it would take the place of the reads below.
    for _ in 0..<1000 where !isReadAgain.value { try await Task.sleep(for: .milliseconds(5)) }
    #expect(isReadAgain.value)

    // Stale list loaded earlier than the page must not disable Send when the page's own reach is ready.
    clock.value = Date(timeIntervalSince1970: 150)
    life.listed = { _ in
        try wireText("life/read_chat_list.json")
            .replacingOccurrences(of: #""sendsFromHere": false"#, with: #""sendsFromHere": true"#)
    }
    await store.list.refresh(isWhole: true)
    clock.value = Date(timeIntervalSince1970: 160)
    await page.refreshDraftState()
    #expect(store.canSend(in: person, through: into.source))

    // Blocked cases: offline, down network, and unpaired phone stay blocked and send nothing.
    outOfReach.value = true
    #expect(store.canSend(in: person, through: into.source) == false)
    outOfReach.value = false

    clock.value = Date(timeIntervalSince1970: 200)
    life.paged = { _ in downPage }
    await page.refreshDraftState()
    #expect(store.canSend(in: person, through: into.source) == false)
    #expect(store.canSendDraft(through: "whatsapp", in: person) == false)
    #expect(await store.answerSend(.typed(card), in: person) == .outOfReach)
    #expect(life.typedAsks.withLock { $0.count } == 1)

    life.paged = { _ in cleanPage }
    await page.refreshDraftState()
    life.listed = { _ in try wireText("life/read_chat_list.json") }  // sendsFromHere: false
    await store.list.refresh(isWhole: true)
    #expect(store.isUnpairedToSend)
    #expect(store.canSend(in: person, through: into.source) == false)
    #expect(await store.answerSend(.typed(card), in: person) == .outOfReach)
    #expect(life.typedAsks.withLock { $0.count } == 1)
}
