@testable import LifeThreadState
import Foundation
import LifeWire
import Synchronization
import Testing

@MainActor @Test func onlyConfirmedMemoryWritesSurviveMatchingThreadReads() async throws {
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"reply","entry":4,"text":"Saved to memory","refs":[],"acts":[{"kind":"done"},{"kind":"done","savedWords":"Window seat"},{"kind":"done","savedWords":"No ice"}]}"#
    }
    let thread = LifeThread(api: life)
    thread.ask("Remember my preferences", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    let entry = try #require(thread.entries.first)
    #expect(entry.memoryReceipt?.rows.map(\.title) == ["Window seat", "No ice"])
    var record = try wireEntry(4, words: entry.words, answer: entry.answer)
    record.askKey = entry.key
    for _ in 0..<2 {
        thread.adopt([record])
        #expect(thread.entries.first?.memoryReceipt == entry.memoryReceipt)
    }
    record.askKey = UUID().uuidString
    thread.adopt([record])
    #expect(thread.entries.first?.memoryReceipt == nil)
}

/// Turn 1523 (17 Dec 2026): a write that landed shows its writer's line; Life's stored receipt survives any reload.
@MainActor @Test func everyConfirmedChangeIsOnTheReceiptAndLifesStoredReceiptWins() async throws {
    let life = FakeLife()
    life.asked = { _ in
        #"{"kind":"reply","entry":5,"text":"Done","refs":[],"acts":[{"kind":"done","what":"Added project \"Tidy cards\""},{"kind":"done"}]}"#
    }
    let thread = LifeThread(api: life)
    thread.ask("Tidy the test cards", screen: MainSessionScreen())
    try await until { thread.entries.first?.phase == .answered }
    let entry = try #require(thread.entries.first)
    #expect(entry.memoryReceipt == MemoryReceipt(rows: [.init(what: #"Added project "Tidy cards""#)]))
    var record = try wireEntry(5, words: entry.words, answer: entry.answer)
    record.askKey = UUID().uuidString
    record.memoryReceipt = MemoryReceipt(rows: [.init(what: "Dropped a matter")])
    thread.adopt([record])
    #expect(thread.entries.first?.memoryReceipt?.rows.map(\.title) == ["Dropped a matter"])
}

/// A receipt cached before rows had an id: the changes stay plain, the saved words still open to be read.
@Test func aReceiptCachedBeforeRowsKeepsItsLines() throws {
    let old = try JSONDecoder().decode(
        MemoryReceipt.self, from: Data(#"{"words":["No ice"],"changes":["Updated your instructions"]}"#.utf8))
    #expect(old.rows.map(\.title) == ["Updated your instructions", "No ice"])
    #expect(old.rows.map(\.destination) == [nil, .savedWords("No ice", ref: nil)])
    #expect(try JSONDecoder().decode(MemoryReceipt.self, from: JSONEncoder().encode(old)) == old)
    let older = try JSONDecoder().decode(MemoryReceipt.self, from: Data(#"{"words":["No ice"]}"#.utf8))
    #expect(older.rows.map(\.detail) == ["Saved to memory"])
}

/// Each confirmed change's words, muted line and what a tap opens; one with nothing to open is plain.
@Test func eachRowShowsItsWordsAndOpensWhatItChanged() throws {
    #expect(MemoryReceipt(rows: []).isEmpty)
    #expect(MemoryReceipt(acts: [.done(matter: nil), .setting]) == nil)
    let receipt = try #require(
        MemoryReceipt(acts: [
            .done(
                matter: nil, savedWords: "No parcels at night", what: "Instruction ended", ref: "ins_000000000001"),
            .done(matter: nil, savedWords: "Window seat", what: "Saved to memory", ref: "msg:told-life|told-life:x"),
            .done(matter: "matter_000000000001", what: #"Opened matter "Trip""#, ref: "matter_000000000001"),
            .done(matter: nil, what: #"Added to-do "Milk""#),
        ]))
    #expect(
        receipt.rows.map(\.title) == [
            "No parcels at night", "Window seat", #"Opened matter "Trip""#, #"Added to-do "Milk""#,
        ])
    #expect(receipt.rows.map(\.detail) == ["Instruction ended", "Saved to memory", nil, nil])
    #expect(
        receipt.rows.map(\.destination) == [
            .instruction("ins_000000000001"), .savedWords("Window seat", ref: "msg:told-life|told-life:x"),
            .record("matter_000000000001"), nil,
        ])
}

/// An instruction's row opens the line in force in its place; an ended or deleted one has none (Earlier instructions).
@Test func anInstructionRowOpensTheLineInForceInItsPlace() throws {
    func line(_ id: String, _ more: String = "") -> String {
        #"{"id":"\#(id)","scope":"all","label":"x","text":"t","said":"t","at":"2026-11-18T10:00:00Z"\#(more)}"#
    }
    let json = """
        {"groups":[{"kind":"all","title":"Everything","lines":[\(line("c"))]}],"history":[
        \(line("b", #","replacedBy":"c","restoreTarget":"c""#)),\(line("a", #","replacedBy":"b","restoreTarget":"c""#)),
        \(line("ended", #","until":"2026-11-18T10:00:00Z","restoreTarget":"ended""#))]}
        """
    let view = try InstructionsView.parsed(json)
    #expect(["a", "b", "c"].map { view.inForce(for: $0)?.id } == ["c", "c", "c"])
    #expect(["ended", "deleted"].allSatisfy { view.inForce(for: $0) == nil })
}

/// Before he confirms Remove, Life says what else holds the words and goes with them.
@Test func removingSavedWordsSaysWhatGoesWithThem() throws {
    func warning(_ copies: String) throws -> String {
        try JSONDecoder().decode(DeletionPreview.self, from: Data(#"{"confirm":"c","copies":[\#(copies)]}"#.utf8))
            .warning
    }
    #expect(try warning("") == "Life forgets this.")
    #expect(
        try warning(#"{"id":"ins_1","kind":"instruction"},{"id":"thread:4","kind":"thread entry"}"#)
            == "Life forgets this. Also removed: the messages in this chat that say it, instructions with the same words."
    )
}

@MainActor @Test func failedAndStoppedTurnsAdoptAuthoritativeWriteReceiptsOnRefresh() async throws {
    let receipt = MemoryReceipt(rows: [
        .init(what: "Saved to memory", savedWords: "No ice"), .init(what: #"Added project "Tidy cards""#),
    ])

    // Failed turn (server returned error with entry number): adopts receipt across refreshes, ignores unrelated keys.
    let failedLife = FakeLife()
    failedLife.asked = { _ in #"{"kind":"error","entry":11,"error":"Timed out"}"# }
    let failedThread = LifeThread(api: failedLife)
    failedThread.ask("Tidy the test cards", screen: MainSessionScreen())
    try await until { failedThread.entries.first?.phase == .failed }
    let failedEntry = try #require(failedThread.entries.first)
    #expect(failedEntry.memoryReceipt == nil)

    var unrelated = try wireEntry(12, words: "Other ask", error: "Timed out")
    unrelated.askKey = UUID().uuidString
    unrelated.memoryReceipt = receipt
    failedThread.adopt([unrelated])
    #expect(failedThread.entries.first(where: { $0.id == failedEntry.id })?.memoryReceipt == nil)

    var failedRecord = try wireEntry(11, words: failedEntry.words, error: "Timed out")
    failedRecord.askKey = failedEntry.key
    failedRecord.memoryReceipt = receipt
    for _ in 0..<2 {
        failedThread.adopt([failedRecord])
        let current = try #require(failedThread.entries.first(where: { $0.id == failedEntry.id }))
        #expect(current.phase == .failed && current.memoryReceipt == receipt)
    }

    // Stopped turn (cancelled before error/reply): adopts receipt by matching askKey and keeps .stopped status.
    let stoppedLife = FakeLife()
    let started = Mutex(false)
    let (stream, release) = AsyncStream<Void>.makeStream()
    stoppedLife.asked = { _ in
        let wasStarted = started.withLock { value in
            defer { value = true }
            return value
        }
        guard !wasStarted else { return "{}" }
        for await _ in stream {
            // Drained: only its end matters.
        }
        throw MCPError.cancelled
    }
    let stoppedThread = LifeThread(api: stoppedLife)
    stoppedThread.ask("Add milk then stop", screen: MainSessionScreen())
    try await until { started.withLock { $0 } }
    await stoppedThread.stop()
    release.finish()
    try await until { stoppedThread.entries.first?.phase == .stopped }
    let stoppedEntry = try #require(stoppedThread.entries.first)
    #expect(stoppedEntry.memoryReceipt == nil)

    var otherStopped = try wireEntry(22, words: "Unrelated")
    otherStopped.askKey = UUID().uuidString
    otherStopped.memoryReceipt = receipt
    stoppedThread.adopt([otherStopped])
    #expect(stoppedThread.entries.first(where: { $0.id == stoppedEntry.id })?.memoryReceipt == nil)

    var stoppedRecord = try wireEntry(21, words: stoppedEntry.words)
    stoppedRecord.askKey = stoppedEntry.key
    stoppedRecord.memoryReceipt = receipt
    for _ in 0..<2 {
        stoppedThread.adopt([stoppedRecord])
        let current = try #require(stoppedThread.entries.first(where: { $0.id == stoppedEntry.id }))
        #expect(current.phase == .stopped && current.memoryReceipt == receipt)
    }
}
