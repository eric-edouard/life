import Foundation
import Testing
import Wire

@testable import LifeConnector

private func decoded<V: Decodable>(_ type: V.Type, _ name: String) throws -> V {
    try JSONDecoder.wire.decode(type, from: Data(wireText("life/\(name).json").utf8))
}

private let kit = URL(filePath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
    .deletingLastPathComponent()
private let kitSources = kit.appending(path: "Sources/LifeConnector")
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
    let source = try FileManager.default.subpathsOfDirectory(atPath: kitSources.path).filter { $0.hasSuffix(".swift") }
        .map { try String(contentsOf: kitSources.appending(path: $0), encoding: .utf8) }.joined(separator: "\n")
    let names = try FileManager.default.contentsOfDirectory(atPath: lifeFixtures.path)
    var dropped: [String] = []
    for name in names where name.hasPrefix("ask_") || name.hasPrefix("read_thread") || name.hasPrefix("answer_decision")
    {
        let object = try JSONSerialization.jsonObject(with: Data(wireText("life/\(name)").utf8))
        for key in keys(in: object).subtracting(notFields)
        where source.range(of: "\\b\(key)\\b", options: .regularExpression) == nil {
            dropped.append("\(name): \(key)")
        }
    }
    #expect(dropped.isEmpty, "keys no Kit type reads: \(dropped)")
}

/// A card's parts (flags, edits, changed) all decode from what the server wrote.
@Test func aCardWithEveryPartDecodes() throws {
    let cards = try decoded([Decision].self, "ask_decision_parts")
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
    let result = try decoded(AnswerResult.self, "answer_decision_added")
    #expect(result.changed?.added?.eventId == "evt_made_up")
    #expect(result.done?.contains { $0.kind == "added" } == true)
}

/// A `runs` answer started one Apify run, once.
@Test func aRunsAnswerCarriesItsRun() throws {
    let result = try decoded(AnswerResult.self, "answer_decision_ran")
    #expect(result.changed?.ran?.runId != nil)
    #expect(result.done?.contains { $0.kind == "ran" } == true)
}

/// His rating of a closed card goes out as `rate`, and the answer's `done` line says it was kept.
@Test func aRatingIsSentAndRecorded() throws {
    let body = try JSONSerialization.jsonObject(with: JSONEncoder().encode(AnswerRequest.rating("dec_1", .good)))
    #expect((body as? [String: Any])?["rate"] as? String == "good")
    let result = try decoded(AnswerResult.self, "answer_decision_rated")
    #expect(result.done?.contains { $0.kind == "rated" } == true)
}

/// A thread entry carries what was handed on from it, with the estimate, and its reactions.
@Test func aThreadEntryCarriesItsHandedWorkAndReactions() throws {
    let read = try decoded(ThreadRead.self, "read_thread_handed")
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
@Test func everyThreadAskDecodesWithOrWithoutIsOpen() throws {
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
        guard var object = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any],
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
        #expect(read.asks.count >= items.filter { $0["kind"] as? String == "ask" }.count, "\(path)")
        #expect(old.asks.map(\.ref) == read.asks.map(\.ref), "\(path)")
        #expect(old.asks.allSatisfy { $0.closed == nil }, "\(path)")
        #expect(old.entries.count == items.filter { $0["kind"] as? String == "entry" }.count, "\(path)")
        checked += 1
    }
    #expect(checked > 20)
}

/// Only an answer that settles a card is kept as settled on the phone; the rest leave it open or as it was.
@Test func whatLeavesACardOpen() {
    #expect(AnswerRequest(ref: "r", options: ["done"]).leavesOpen == false)
    for request in [
        AnswerRequest.undoing("r"), .later("r"), .editing("r", bubbles: [.init(i: 0, text: "t")]), .rating("r", .good), .revising("r", "shorter"),
    ] {
        #expect(request.leavesOpen)
    }
}

/// An answered draft card stays the card he was asked: its draft and chat beside his answer and what came of it.
@Test func anAnsweredCardKeepsTheCardHeWasAsked() throws {
    let ask = try #require(decoded(ThreadRead.self, "read_thread_settled_imessage").asks.first)
    #expect(ask.decision == nil)
    #expect(ask.closed?.sent != nil)
    #expect(ask.asked?.draft?.text == "Can you come Friday?")
    #expect(ask.asked?.head?.name == "Kit Moreau")
}

/// Regression case fix-at-mac-answer-decodes: the Messages fix's At my Mac, as the server answered it, reads as the
/// phone's `AnswerResult` (a plain sentence in `done` failed the whole answer): started, his tap is done and the card
/// goes; Accessibility asked on his Mac, the card stays open with Life's words, as an access card's look.
@Test func theMessagesFixAtMyMacAnswerReads() throws {
    let started = try decoded(AnswerResult.self, "answer_decision_fix_checking")
    #expect(started.done?.map(\.kind) == ["messages-check"] && !started.leavesOpen)
    let option = try JSONDecoder.wire.decode(
        Decision.Option.self, from: Data(#"{"id":"mac","label":"At my Mac","looks":true}"#.utf8))
    let running = AnswerOutcome.of(.running(steps: [], limit: nil), option: option, needs: nil, doneSeenBy: .access)
    #expect(running?.line == "Checking your computer…")
    #expect(
        AnswerOutcome.of(.succeeded(.answered(started), steps: []), option: option, needs: nil, doneSeenBy: .access)
            == nil)
    let asked = try decoded(AnswerResult.self, "answer_decision_fix_asked_on_mac")
    #expect(asked.leavesOpen)
    let outcome = AnswerOutcome.of(
        .succeeded(.answered(asked), steps: []), option: option, needs: nil, doneSeenBy: .access)
    #expect(outcome?.state == AnswerOutcome.State.waitingOnSomeone)
    #expect(outcome?.line == "Asked on your Mac: allow Life under Accessibility, then tap again")
}
