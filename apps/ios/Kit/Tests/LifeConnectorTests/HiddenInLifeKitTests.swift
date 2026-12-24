import Foundation
@testable import LifeCache
@testable import LifeMessaging
@testable import LifeNavigation
@testable import LifeReadState
@testable import LifeTransport
@testable import LifeWire
import Synchronization
import Testing

struct HiddenInLifeKitTests {
    @Test func privacyHiddenLinkResolvesToHiddenSettingsPath() {
        #expect(SettingsLinks.path(of: "privacy/hidden") == [.area(.privacy), .privacy(.hidden)])
    }

    @Test @MainActor func temporaryRevealPassesIncludeHiddenSkipsDiskCacheAndPurgeClearsCaches() async throws {
        let life = FakeLife()
        let revealed = Mutex(false)
        let cache = ReadCache(
            directory: FileManager.default.temporaryDirectory.appending(path: "hidden-cache-\(UUID())"),
            secret: Data(repeating: 9, count: 32), pairing: credentials(host: newHost()).endpoint)
        defer { cache.clear() }

        life.listed = { ask in
            try listText(
                ask.includeHidden ? ["public", "hidden"] : ["public"], version: ask.includeHidden ? "v2" : "v1")
        }

        let store = MessagingStore(api: life, generation: PairingGeneration(), cache: cache, now: { epoch })
        store.pairedLife = { PairedLife(origin: lifeA, generation: 0) }
        store.showsHiddenInLife = { revealed.withLock { $0 } }
        store.list.didRead = {}

        // Normal read caches the non-hidden view and omits includeHidden.
        await store.list.refresh(isWhole: true)
        #expect(life.listAsks.withLock { $0.last?.includeHidden } == false)
        #expect(store.list.rows.map(\.name) == ["Chat public"])
        #expect(cache.load("chat-list-false-chat-") != nil)

        // Turning on temporary reveal requests includeHidden: true and never writes revealed rows to disk cache.
        revealed.withLock { $0 = true }
        await store.list.refresh(isWhole: true, isAfterChange: true)
        #expect(life.listAsks.withLock { $0.last?.includeHidden } == true)
        #expect(store.list.rows.map(\.name) == ["Chat public", "Chat hidden"])
        let cachedAfterReveal = try #require(cache.load("chat-list-false-chat-"))
        #expect(!cachedAfterReveal.text.contains("Chat hidden"))

        // Purging hidden caches wipes disk cache and held pages cleanly.
        revealed.withLock { $0 = false }
        store.purgeHiddenCaches()
        #expect(cache.load("chat-list-false-chat-") == nil)
    }
}
