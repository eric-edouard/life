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

/// Keys the phone leaves unread on purpose: a done line's internals (`via`, `schemaVersion`, `seenAt`: the result's own
/// fields say the outcome) and an apify need's money (`estimateUsd`, `maxUsd`: its `line` says them in Life's words).
private let notFields: Set<String> = ["via", "schemaVersion", "seenAt", "estimateUsd", "maxUsd"]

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
    let cards = try decoded([RequestForOwner].self, "ask_decision_parts")
    let options = cards.flatMap(\.options)
    #expect(options.contains { $0.adds == true } && options.contains { $0.runs == true })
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

/// A `runs` answer started one Apify run, once.
@Test func aRunsAnswerCarriesItsRun() throws {
    let result = try decoded(AnswerResult.self, "answer_request_for_owner_ran")
    #expect(result.changed?.ran?.runId != nil)
    #expect(result.done?.contains { $0.kind == "ran" } == true)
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
    #expect(handed.map(\.title) == ["Researching it", "Writing the reply"])
    #expect(read.entries.contains { !$0.reactions.isEmpty })
}

/// An ask missing `isOpen` is read as open, never dropped (5 Dec 2026: a build that required it showed his thread
/// empty). Every thread fixture of `fixtures/` (the server's `wire/life/`, the E2E's `e2e/`), its opening's asks
/// included: `ThreadRead` drops an item it can't read.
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
        if var opening = object["opening"] as? [String: Any] {
            opening["asks"] = withoutIsOpen(opening["asks"])
            object["opening"] = opening
        }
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
    #expect(ask.decision == nil)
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
        RequestForOwner.Option.self, from: Data(#"{"id":"mac","label":"At my Mac","looks":true}"#.utf8))
    let running = AnswerOutcome.of(.running(steps: [], limit: nil), option: option, needs: nil, doneSeenBy: .access)
    #expect(running?.line == "Checking your computer…")
    #expect(
        AnswerOutcome.of(.succeeded(.answered(started), steps: []), option: option, needs: nil, doneSeenBy: .access)
            == nil)
    let asked = try decoded(AnswerResult.self, "answer_request_for_owner_fix_asked_on_mac")
    #expect(asked.leavesOpen)
    let outcome = AnswerOutcome.of(
        .succeeded(.answered(asked), steps: []), option: option, needs: nil, doneSeenBy: .access)
    #expect(outcome?.state == AnswerOutcome.State.waitingOnSomeone)
    #expect(outcome?.line == "Asked on your Mac: allow Life under Accessibility, then tap again")
}

/// Regression closed-card-keeps-outcome: a closed card's calendar add and paid run were drawn only from the live answer,
/// so a reopened page lost them; Life's read now keeps them on the closed card.
@Test func closedCardKeepsOutcome() throws {
    let ask = try #require(decoded(ThreadRead.self, "read_life_conversation_closed_outcomes").cards.first)
    #expect(ask.closed?.added?.eventId == "ev-made-up")
    #expect(ask.closed?.ran?.runId == "run-made-up")
    #expect(AnswerOutcome.of(closed: ask.closed, asked: ask.asked)?.state == .settled)
    let outdated = try #require(decoded(ThreadRead.self, "read_life_conversation_outdated").cards.first)
    #expect(outdated.closed?.added == nil && AnswerOutcome.of(closed: outdated.closed, asked: outdated.asked) == nil)
}

/// Regression settled-apify-run-not-running (#2762): a card whose paid run was started read "Running" forever, the
/// stored run winning over Life's read that its turn on the answer had ended.
@Test func settledApifyRunNotRunning() throws {
    let text = try wireText("life/read_life_conversation_closed_outcomes.json").replacing(
        /"added": \{[^}]*\},/, with: "")
    func ask(_ state: String) throws -> RequestThreadItem {
        let json = text.replacingOccurrences(of: #""state": "settled""#, with: #""state": "\#(state)""#)
        return try #require(JSONDecoder.wire.decode(ThreadRead.self, from: Data(json.utf8)).cards.first)
    }
    let running = AnswerOutcome(state: .running, line: "Running")
    #expect(AnswerOutcome.shown(live: nil, ask: try ask("settled")) == nil)
    #expect(AnswerOutcome.shown(live: running, ask: try ask("settled")) == nil)
    #expect(AnswerOutcome.shown(live: nil, ask: try ask("under_way")) == running)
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
