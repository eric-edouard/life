import Foundation
import LifeWire
import Testing
import Wire

@Suite("ThreadNotificationCache")
struct ThreadNotificationCacheTests {
    private func freshDefaults() -> UserDefaults {
        let suite = "life.test.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        return defaults
    }

    private func sampleEntry(id: Int, answer: String? = nil) throws -> ThreadWireEntry {
        let answerField = answer.map { #","answer":"\#($0)","answeredAt":787924805"# } ?? ""
        let json = """
            {"id":\(id),"at":787924800,"words":"Hey Life, weather?"\(answerField),"handed":[],"reactions":[],"refs":[]}
            """
        return try JSONDecoder.json().decode(ThreadWireEntry.self, from: Data(json.utf8))
    }

    @Test("scopes cached exchanges by pairing origin and clientID, expires after TTL, and clears on unpair")
    func pairingIsolationAndTTL() throws {
        let defaults = freshDefaults()
        let originA = URL(string: "https://a.example")!
        let originB = URL(string: "https://b.example")!
        let now = Date(timeIntervalSince1970: 1_700_000_100)

        ThreadNotificationCache.keep(
            CachedThreadExchange(
                pushId: "p1", origin: originA.absoluteString, clientID: "c1",
                savedAt: now, matchedEntryId: 42, entries: [try sampleEntry(id: 42, answer: "Sunny")]),
            in: defaults, now: now)

        #expect(
            ThreadNotificationCache.read(
                pushId: "p1", origin: originA, clientID: "c1", from: defaults, now: now)?
                .matchedEntryId == 42)
        #expect(
            ThreadNotificationCache.read(
                pushId: "p1", origin: originB, clientID: "c1", from: defaults, now: now) == nil)
        #expect(
            ThreadNotificationCache.read(
                pushId: "p1", origin: originA, clientID: "c2", from: defaults, now: now) == nil)
        #expect(
            ThreadNotificationCache.read(
                pushId: "p1", origin: originA, clientID: "c1", from: defaults,
                now: now.addingTimeInterval(ThreadNotificationCache.exchangeTTL + 1)) == nil)

        ThreadNotificationCache.clearExchanges(in: defaults)
        #expect(
            ThreadNotificationCache.read(
                pushId: "p1", origin: originA, clientID: "c1", from: defaults, now: now) == nil)
    }

    @Test("recent lists this pairing's unexpired exchanges only, oldest first")
    func recentIsPairingScopedAndFresh() throws {
        let defaults = freshDefaults()
        let origin = URL(string: "https://a.example")!
        let now = Date(timeIntervalSince1970: 1_700_000_100)
        func keep(_ pushId: String, origin: String = "https://a.example", client: String = "c1", at: Date) throws {
            ThreadNotificationCache.keep(
                CachedThreadExchange(
                    pushId: pushId, origin: origin, clientID: client, savedAt: at, matchedEntryId: 1,
                    entries: [try sampleEntry(id: 1, answer: "Sunny")]),
                in: defaults, now: at)
        }
        try keep("old", at: now.addingTimeInterval(-ThreadNotificationCache.exchangeTTL - 1))
        try keep("p1", at: now.addingTimeInterval(-5))
        try keep("other-life", origin: "https://b.example", at: now)
        try keep("other-client", client: "c2", at: now)
        try keep("p2", at: now)

        let recent = ThreadNotificationCache.recent(origin: origin, clientID: "c1", from: defaults, now: now)
        #expect(recent.map(\.pushId) == ["p1", "p2"])
    }

    @Test("pending spoken wake record respects pairing scope and lasts as long as a wake waits for news")
    func pendingWakeScopeAndTTL() {
        let defaults = freshDefaults()
        let origin = URL(string: "https://a.example")!
        let now = Date(timeIntervalSince1970: 1_700_000_200)

        ThreadNotificationCache.keepPendingWake(
            PendingSpokenWakeRecord(at: now, origin: origin.absoluteString, clientID: "c1"),
            in: defaults)

        #expect(
            ThreadNotificationCache.readPendingWake(
                origin: origin, clientID: "c1", from: defaults,
                now: now.addingTimeInterval(10)) != nil)
        #expect(
            ThreadNotificationCache.readPendingWake(
                origin: origin, clientID: "c2", from: defaults,
                now: now.addingTimeInterval(10)) == nil)
        #expect(
            ThreadNotificationCache.readPendingWake(
                origin: origin, clientID: "c1", from: defaults,
                now: now.addingTimeInterval(199)) != nil)
        #expect(
            ThreadNotificationCache.readPendingWake(
                origin: origin, clientID: "c1", from: defaults,
                now: now.addingTimeInterval(201)) == nil)
    }
}
