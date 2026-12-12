@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Foundation
import Testing
import Wire

private let reply = #"{"kind":"reply","entry":4,"text":"Done.","refs":[],"acts":[]}"#

private func record(_ id: Int, words: String, answer: String) throws -> ThreadWireEntry {
    let fields: [String: Any] = [
        "id": id, "at": ISO8601DateFormatter().string(from: Date()), "words": words, "answer": answer, "handed": [],
        "reactions": [], "refs": [],
    ]
    return try JSONDecoder.wire.decode(ThreadWireEntry.self, from: JSONSerialization.data(withJSONObject: fields))
}

/// Regression thread-row-keeps-identity-on-adopt: a read adopting his answered ask swapped its row's id for Life's, so the
/// row was rebuilt (a note typed in it lost) and the scroll had to be retargeted. The row keeps its id, across launches.
@MainActor @Test func threadRowKeepsIdentityOnAdopt() async throws {
    let life = FakeLife()
    life.asked = { _ in reply }
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    let thread = LifeThread(api: life, cache: cache)
    let id = try #require(thread.ask("Hello", screen: MainSessionScreen()))
    let deadline = ContinuousClock.now + .seconds(10)
    while thread.entries.first?.phase != .answered, ContinuousClock.now < deadline {
        try await Task.sleep(for: .milliseconds(1))
    }
    try #require(thread.entries.first?.phase == .answered)
    let rows: [String] = thread.timeline(calendar: .current).lines.map(\.id)
    #expect(rows.contains(id.uuidString))
    thread.adopt([try record(4, words: "Hello", answer: "Done.")])
    #expect(thread.timeline(calendar: .current).lines.map(\.id) == rows)
    #expect(thread.entries.map(\.id) == [id])
    #expect(thread.scroll.target == .follow(id))
    #expect(LifeThread(api: life, cache: cache).entries.map(\.id) == [id])
}

/// A thread cache saved before row ids were kept still opens, whole.
@MainActor @Test func aCacheSavedBeforeRowIDsStillOpens() throws {
    let cache = ReadCache(directory: FileManager.default.temporaryDirectory.appending(path: "adopt-\(UUID())"))
    // The cache as an earlier build wrote it: its own encoder, no `rowIDs` key.
    let wire = String(decoding: try JSONEncoder().encode([record(4, words: "Hi", answer: "Yes.")]), as: UTF8.self)
    cache.store(#"{"pending":[],"wire":\#(wire)}"#, key: "thread")
    #expect(LifeThread(api: FakeLife(), cache: cache).entries.map(\.entry) == [4])
}
