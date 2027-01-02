@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeWire
import Foundation
import Testing
import Wire

private func decoded<V: Decodable>(_ type: V.Type, _ name: String) throws -> V {
    try JSONDecoder.wire.decode(type, from: Data(wireText("life/\(name).json").utf8))
}

private let kit = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent()
private let lifeFixtures = kit.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
    .appending(path: "fixtures/wire/life")

/// Every key of every ask fixture, at any depth.
private func keys(in value: Any) -> Set<String> {
    switch value {
    case let object as [String: Any]: Set(object.keys).union(object.values.flatMap(keys(in:)))
    case let array as [Any]: Set(array.flatMap(keys(in:)))
    default: []
    }
}

/// Keys the phone leaves unread on purpose: a done line's internals (`via`, `schemaVersion`, `seenAt`, and
/// `draftVersion`, the server's own send check: the result's own fields say the outcome), a started worker's own id
/// (`assignment`, for the main session's follow-ups), and `pushLevel`, for a phone that notifies from its own read
/// (Android): this one is told by push.
private let notFields: Set<String> = ["via", "schemaVersion", "seenAt", "draftVersion", "assignment", "pushLevel"]

/// A fixture the server wrote holds a key no Kit type names: the phone would drop what Life sent.
@Test func noAskFixtureKeyIsDroppedByTheKit() throws {
    let source = try ["LifeWire", "LifeThreadState", "LifeActions"].flatMap { target in
        let root = (target == "LifeWire" ? kit.deletingLastPathComponent().appending(path: "LifeWire") : kit)
            .appending(path: "Sources/\(target)")
        return try FileManager.default.subpathsOfDirectory(atPath: root.path).filter { $0.hasSuffix(".swift") }
            .map { try String(contentsOf: root.appending(path: $0), encoding: .utf8) }
    }.joined(separator: "\n")
    let namedKeys = Set(source.matches(of: /\b[A-Za-z_][A-Za-z_0-9]*\b/).map { String($0.output) })
    let names = try FileManager.default.contentsOfDirectory(atPath: lifeFixtures.path)
    var dropped: [String] = []
    for name in names
    where name.hasPrefix("ask_") || name.hasPrefix("read_life_conversation")
        || name.hasPrefix("answer_request_for_owner")
    {
        let object = try JSONSerialization.jsonObject(with: Data(wireText("life/\(name)").utf8))
        for key in keys(in: object).subtracting(notFields)
        where !namedKeys.contains(key) {
            dropped.append("\(name): \(key)")
        }
    }
    #expect(dropped.isEmpty, "keys no Kit type reads: \(dropped)")
}

/// A card's parts (flags, edits, changed) all decode from what the server wrote.
@Test func aCardWithEveryPartDecodes() throws {
    let cards = try decoded([RequestForOwner].self, "ask_request_parts")
    let options = cards.flatMap(\.options)
    #expect(options.contains { $0.adds == true })
    #expect(options.contains { $0.looks == true })
    #expect(cards.contains { $0.edits != nil })
    #expect(cards.contains { !($0.changed ?? []).isEmpty })
    // "Change something…": one card being redone (Send waits), one that answered his change.
    #expect(cards.contains { $0.isRedoing && $0.revision?.words == "Shorter, please" })
    #expect(cards.contains { $0.revised?.words == "In Thai, please" })
}

/// An `adds` answer wrote one calendar event: the result says which, so it is never written twice.
@Test func anAddsAnswerCarriesItsEvent() throws {
    let result = try decoded(AnswerResult.self, "answer_request_for_owner_added")
    #expect(result.changed?.added?.eventId == "evt_made_up")
    #expect(result.done?.contains { $0.kind == "added" } == true)
}

/// His rating of a closed card goes out as `rate`, and the answer's `done` line says it was kept.
@Test func aRatingIsSentAndRecorded() throws {
    let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(AnswerRequest.rating("dec_1", .good)))
    #expect((body as? [String: Any])?["rate"] as? String == "good")
    let result = try decoded(AnswerResult.self, "answer_request_for_owner_rated")
    #expect(result.done?.contains { $0.kind == "rated" } == true)
}

/// A thread entry carries what was handed on from it, with the estimate, and its reactions.
@Test func aThreadEntryCarriesItsHandedWorkAndReactions() throws {
    let read = try decoded(ThreadRead.self, "read_life_conversation_handed")
    let handed = read.entries.flatMap(\.handed)
    #expect(!handed.isEmpty && handed.contains { $0.estimateMs != nil })
    // Its row says what is being done and opens the matter its work is on.
    #expect(handed.map(\.matter) == ["matter_plumber", nil])
    #expect(handed.map(\.running) == [true, false])
    #expect(handed.map(\.title) == ["Researching it", "Reply"])
    #expect(read.entries.contains { !$0.reactions.isEmpty })
}

/// An ask missing `isOpen` is read as open, never dropped (5 Dec 2026: a build that required it showed his thread
/// empty). Every thread fixture of `fixtures/` (the server's `wire/life/`, the E2E's `e2e/`): `ThreadRead` drops an item it can't read.
@Test func everyRequestThreadItemDecodesWithOrWithoutIsOpen() throws {
    let root = lifeFixtures.deletingLastPathComponent().deletingLastPathComponent()
    let paths = try ["wire/life", "e2e"].flatMap { dir in
        try FileManager.default.subpathsOfDirectory(atPath: root.appending(path: dir).path())
            .filter { $0.hasSuffix(".json") }.map { "\(dir)/\($0)" }
    }
    func withoutIsOpen(_ items: Any?) -> [[String: Any]] {
        (items as? [[String: Any]] ?? []).map { $0.filter { $0.key != "isOpen" } }
    }
    var checked = 0
    for path in paths {
        let text = try String(contentsOf: root.appending(path: path), encoding: .utf8)
        let json = try JSONSerialization.jsonObject(with: Data(text.utf8), options: .fragmentsAllowed)
        guard var object = json as? [String: Any],
            let items = object["items"] as? [[String: Any]],
            let read = try? JSONDecoder.wire.decode(ThreadRead.self, from: Data(text.utf8))
        else { continue }
        object["items"] = withoutIsOpen(items)
        let old = try JSONDecoder.wire.decode(
            ThreadRead.self, from: JSONSerialization.data(withJSONObject: object))
        #expect(read.cards.count >= items.filter { $0["kind"] as? String == "ask" }.count, "\(path)")
        #expect(old.cards.map(\.ref) == read.cards.map(\.ref), "\(path)")
        #expect(old.cards.allSatisfy { $0.closed == nil }, "\(path)")
        #expect(old.entries.count == items.filter { $0["kind"] as? String == "entry" }.count, "\(path)")
        checked += 1
    }
    #expect(checked > 20)
}

/// Only an answer that settles a card is kept as settled on the phone; the rest leave it open or as it was.
@Test func whatLeavesACardOpen() {
    #expect(AnswerRequest(ref: "r", options: ["done"]).leavesOpen == false)
    for request in [
        AnswerRequest.undoing("r"), .later("r"), .editing("r", bubbles: [.init(i: 0, text: "t")]), .rating("r", .good),
        .revising("r", "shorter"),
    ] {
        #expect(request.leavesOpen)
    }
}

/// An answered draft card stays the card he was asked: its draft and chat beside his answer and what came of it.
@Test func anAnsweredCardKeepsTheCardHeWasAsked() throws {
    let ask = try #require(decoded(ThreadRead.self, "read_life_conversation_settled_imessage").cards.first)
    #expect(ask.requestForOwner == nil)
    #expect(ask.closed?.sent != nil)
    #expect(ask.asked?.draft?.text == "Can you come Friday?")
    #expect(ask.asked?.head?.name == "Kit Moreau")
}

/// Regression case fix-at-mac-answer-decodes: the Messages fix's At my Mac, as the server answered it, reads as the
/// phone's `AnswerResult` (a plain sentence in `done` failed the whole answer): started, his tap is done and the card
/// goes; Accessibility asked on his Mac, the card stays open with Life's words, as an access card's look.
@Test func theMessagesFixAtMyMacAnswerReads() throws {
    let started = try decoded(AnswerResult.self, "answer_request_for_owner_fix_checking")
    #expect(started.done?.map(\.kind) == ["messages-check"] && !started.leavesOpen)
    let option = try JSONDecoder.wire.decode(
        RequestForOwner.Option.self,
        from: Data(
            #"{"id":"show-on-computer","label":"Show on my computer","looks":true,"role":"show-on-computer"}"#.utf8))
    let running = AnswerOutcome.of(.running(steps: [], limit: nil), option: option, needs: nil, doneSeenBy: .access)
    #expect(running == nil)
    #expect(
        AnswerOutcome.of(.succeeded(.answered(started), steps: []), option: option, needs: nil, doneSeenBy: .access)
            == nil)
    let asked = try decoded(AnswerResult.self, "answer_request_for_owner_fix_shown_on_computer")
    #expect(asked.leavesOpen)
    #expect(asked.computerHandoff?.state == .shown)
    let outcome = AnswerOutcome.of(
        .succeeded(.answered(asked), steps: []), option: option, needs: nil, doneSeenBy: .access)
    #expect(outcome?.state == AnswerOutcome.State.waitingOnSomeone)
    #expect(
        outcome?.line == "Shown in Life's menu bar on your computer: allow Life under Accessibility, then tap again.")
}

@Test func continuedRuntimeApprovalDoesNotOfferAnotherContinuation() throws {
    let ask = try #require(decoded(ThreadRead.self, "read_life_conversation_continued").cards.first)
    #expect(ask.state == .outdated)
    #expect(ask.closed?.runtimeApproval?.requestId == "req-1")
    #expect(ask.closed?.continuedAt != nil)
    #expect(!ask.canContinueRuntimeApproval)
}

/// Regression closed-card-keeps-outcome: a closed card's calendar add was drawn only from the live answer,
/// so a reopened page lost it; Life's read now keeps it on the closed card.
@Test func closedCardKeepsOutcome() throws {
    let ask = try #require(decoded(ThreadRead.self, "read_life_conversation_closed_outcomes").cards.first)
    #expect(ask.closed?.added?.eventId == "ev-made-up")
    #expect(AnswerOutcome.of(closed: ask.closed, asked: ask.asked)?.state == .settled)
    let outdated = try #require(decoded(ThreadRead.self, "read_life_conversation_outdated").cards.first)
    #expect(outdated.closed?.added == nil && AnswerOutcome.of(closed: outdated.closed, asked: outdated.asked) == nil)
}

/// Regression case `own-message-over-draft`: a draft his own message took the place of settles as answered by him, with
/// his words, never as out of date nor with Life's own reason for closing it.
@Test @MainActor func aDraftHisOwnMessageReplacedSettlesAsAnswered() throws {
    let text = try wireText("life/read_life_conversation_own_message.json")
    func read(_ text: String) throws -> ThreadRead {
        try JSONDecoder.wire.decode(ThreadRead.self, from: Data(text.utf8))
    }
    let ask = try #require(read(text).cards.first)
    #expect(ask.state == .settled)
    #expect(ask.ownMessageLine == "You answered Kit Moreau")
    #expect(ask.ownMessage?.words == ["Can’t do Friday", "Saturday?"])
    #expect(ThreadRequestPresentation.settledSummary(for: ask) == "You answered Kit Moreau")
    #expect(
        ask.standingLine(now: ask.ownMessage?.at ?? .now, recipient: nil, waitingOn: nil)?
            .hasPrefix("You answered Kit Moreau · ") == true)
    #expect(ask.ended(now: .now) == nil && ask.replyLine == "Answered")
    let own = try #require(ask.asked?.withOwnMessage(["Can’t do Friday", "Saturday?"]))
    let draft = try #require(own.draft)
    #expect(own.options.isEmpty, "no Send, not even a done one")
    #expect(draft.bubbleWords == ["Can’t do Friday", "Saturday?"] && draft.to == "Kit Moreau")

    let cards = ThreadRequests(cache: nil)
    cards.read.apply(.succeeded(try read(text), .now))
    #expect(cards.threadRows { _ in false }.map(\.ref) == [ask.ref])

    // It may have gone: never a tick, and never out of date.
    let unsure = try #require(
        read(text.replacingOccurrences(of: #""isSent": true"#, with: #""isSent": false"#)).cards.first)
    #expect(unsure.state != .settled && unsure.ownMessageLine == "Your message may have gone")
    let other = ThreadRequests(cache: nil)
    other.read.apply(
        .succeeded(try read(text.replacingOccurrences(of: #""isSent": true"#, with: #""isSent": false"#)), .now))
    #expect(other.threadRows { _ in false }.map(\.ref) == [ask.ref])
}

/// Regression case `own-message-moves-nothing`: a card his own message ends while he looks at requests stands open until
/// he looks elsewhere, with no answer to give; unseen, it ends at once.
@MainActor @Test(arguments: [true, false]) func aCardHeLooksAtStandsAsItWas(isSeen: Bool) throws {
    func read(_ text: String) throws -> ThreadRead {
        try JSONDecoder.wire.decode(ThreadRead.self, from: Data(text.utf8))
    }
    let ended = try read(wireText("life/read_life_conversation_own_message.json"))
    let open = try read(
        wireText("life/read_life_conversation_own_message.json")
            .replacingOccurrences(of: #""isOpen": false"#, with: #""isOpen": true"#)
            .replacingOccurrences(of: #""state": "outdated""#, with: #""state": "needs_you""#))
    let before = try #require(open.cards.first)
    try #require(before.isAnswerable)
    let ref = before.ref
    let cards = ThreadRequests(cache: nil)
    cards.isLookedAt = isSeen
    cards.read.apply(.succeeded(open, .now))
    cards.reconcile(open, asked: .now)
    #expect(cards.replacedInView(ref) == nil)
    #expect(cards.withReplacedInView(["ask_a", ref, "ask_b"], of: "mat_a") == ["ask_a", ref, "ask_b"])
    cards.read.apply(.succeeded(ended, .now))
    // Before `reconcile` too: no frame between them shows it closed.
    #expect(cards.ask(ref)?.isAnswerable == isSeen)
    for _ in 0..<2 { cards.reconcile(ended, asked: .now) }
    #expect(cards.ask(ref)?.isAnswerable == isSeen)
    #expect(cards.replacedInView(ref)?.ownMessageLine == (isSeen ? "You answered Kit Moreau" : nil))
    let listed = isSeen ? ["ask_a", ref, "ask_b"] : ["ask_a", "ask_b"]
    #expect(cards.withReplacedInView(["ask_a", "ask_b"], of: "mat_a") == listed, "its matter keeps its row's place")
    #expect(!cards.canAnswerCardInThread(ref, cardVersion: nil))
    #expect(!cards.canEditDraftInThread(ref) { _ in false })
    cards.isLookedAt = false
    cards.isLookedAt = true
    #expect(cards.ask(ref)?.ownMessage != nil && cards.replacedInView(ref) == nil, "compact when he comes back")
}

/// Regression closed-card-ignores-stale-done-seen: a withdrawn card kept the not_found or maybe it had when it was
/// withdrawn, so its page read "Not seen yet. I look again" instead of why it was withdrawn.
@Test func closedCardIgnoresStaleDoneSeen() throws {
    let text = try wireText("life/read_life_conversation_outdated.json")
    func outcome(_ state: String, withdrawn: Bool = true) throws -> AnswerOutcome? {
        var json = text.replacingOccurrences(
            of: #""doneSeen": null"#, with: #""doneSeen": {"state": "\#(state)", "line": "Paid on Tue"}"#)
        if !withdrawn {
            json = json.replacingOccurrences(
                of: #""withdrawn": \{[^}]*\}"#, with: #""withdrawn": null"#, options: .regularExpression)
        }
        let ask = try #require(JSONDecoder.wire.decode(ThreadRead.self, from: Data(json.utf8)).cards.first)
        #expect(ask.asked?.doneSeen?.line == "Paid on Tue")
        #expect((ask.closed?.withdrawn == nil) == !withdrawn)
        return AnswerOutcome.of(closed: ask.closed, asked: ask.asked)
    }
    for state in ["not_found", "maybe", "seen"] { #expect(try outcome(state) == nil) }
    #expect(try outcome("not_found", withdrawn: false) == nil)
    #expect(try outcome("maybe", withdrawn: false) == nil)
    #expect(try outcome("seen", withdrawn: false) == AnswerOutcome(state: .settled, line: "Paid on Tue"))
}

/// Green reads as success, so an admin command shows it only once Life wrote `done`; anything else says so in a
/// block of its own.
@Test func adminRunShowsSuccessOnlyWhenDone() throws {
    let option = #"{"id":"run","label":"Run once","runsAdmin":true}"#
    let titles: [(ran: String?, title: String?)] = [
        (nil, nil), (#"{"result":"done"}"#, nil), (#"{"result":"failed"}"#, "It ended with an error"),
        (#"{"result":"nothing"}"#, "Nothing ran"), (#"{"result":"unknown"}"#, "No result yet"),
    ]
    for (ran, title) in titles {
        let closed = try JSONDecoder.wire.decode(
            RequestThreadItem.Closed.self,
            from: Data(
                #"{"question":"Restart?","options":[\#(option)],"answer":{"options":["run"]},"ran":\#(ran ?? "null")}"#
                    .utf8))
        #expect(AnswerOutcome.isRunNotDone(closed: closed) == (ran?.contains("done") != true))
        #expect(AnswerOutcome.of(closed: closed, asked: nil)?.title == title)
    }
}
