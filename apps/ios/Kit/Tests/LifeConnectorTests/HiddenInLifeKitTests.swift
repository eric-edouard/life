import Foundation
@testable import LifeCache
@testable import LifeMessaging
@testable import LifeNavigation
@testable import LifeReadState
@testable import LifeThreadState
@testable import LifeTransport
@testable import LifeWire
import Synchronization
import Testing
import Wire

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

        // Purging hidden caches wipes both in-memory rows and disk cache cleanly.
        revealed.withLock { $0 = false }
        store.purgeHiddenCaches()
        #expect(store.list.rows.isEmpty)
        #expect(store.list.read.value == nil)
        #expect(cache.load("chat-list-false-chat-") == nil)
    }

    @Test @MainActor func staleInFlightChatListAndReadStoreResponsesCannotRepopulateAfterPurge() async throws {
        let life = FakeLife()
        let revealed = Mutex(true)
        let cache = ReadCache(
            directory: FileManager.default.temporaryDirectory.appending(path: "hidden-stale-chat-\(UUID())"),
            secret: Data(repeating: 7, count: 32), pairing: credentials(host: newHost()).endpoint)
        defer { cache.clear() }

        let (started, markStarted) = AsyncStream<Void>.makeStream()
        let (release, markRelease) = AsyncStream<Void>.makeStream()
        life.listed = { ask in
            markStarted.yield()
            for await _ in release { break }
            return try listText(["public", "hidden"], version: ask.includeHidden ? "v-hidden" : "v-public")
        }

        let store = MessagingStore(api: life, generation: PairingGeneration(), cache: cache, now: { epoch })
        store.pairedLife = { PairedLife(origin: lifeA, generation: 0) }
        store.showsHiddenInLife = { revealed.withLock { $0 } }
        store.list.didRead = {}

        let inFlight = Task { await store.list.refresh(isWhole: true, isAfterChange: true) }
        for await _ in started { break }

        // Background reset turns off reveal and purges while the `includeHidden: true` request is still in flight.
        revealed.withLock { $0 = false }
        store.purgeHiddenCaches()
        markRelease.yield()
        markRelease.finish()
        await inFlight.value

        #expect(store.list.rows.isEmpty)
        #expect(store.list.read.value == nil)
        #expect(cache.load("chat-list-false-chat-") == nil)

        // Same invariant for `ReadStore` (people / thread / agent work): in-flight read before `startOver()` cannot
        // repopulate memory or invoke disk `keep`.
        let peopleStore = ReadStore<PeopleList>(generation: PairingGeneration())
        let (readStarted, markReadStarted) = AsyncStream<Void>.makeStream()
        let (readRelease, markReadRelease) = AsyncStream<Void>.makeStream()
        let keptToDisk = Mutex(false)
        let rawPeople = #"{"people":[{"ref":"person:birch","name":"Birch","kind":"person"}]}"#
        let parsedPeople = try PeopleList.parsed(rawPeople)

        let inFlightRead = Task {
            await peopleStore.read(
                now: { epoch },
                fetch: { _ in
                    markReadStarted.yield()
                    for await _ in readRelease { break }
                    return .value(parsedPeople, raw: rawPeople)
                },
                keep: { _, _ in keptToDisk.withLock { $0 = true } }
            )
        }
        for await _ in readStarted { break }
        peopleStore.startOver()
        markReadRelease.yield()
        markReadRelease.finish()
        let outcome = await inFlightRead.value

        #expect(outcome == .stalePairing)
        #expect(peopleStore.value == nil)
        #expect(!keptToDisk.withLock { $0 })
    }

    @Test @MainActor func lifeThreadSuppressesDiskCacheDuringRevealAndClearsHistoryAndNotificationCache() async throws {
        let dir = FileManager.default.temporaryDirectory.appending(path: "hidden-thread-\(UUID())")
        let cache = ReadCache(directory: dir)
        defer { cache.clear() }
        let defaultsSuite = "hidden-notif-cache-\(UUID().uuidString)"
        let defaults = try #require(UserDefaults(suiteName: defaultsSuite))
        defer { defaults.removePersistentDomain(forName: defaultsSuite) }

        let api = FakeLife()
        let revealed = Mutex(true)
        let thread = LifeThread(api: api, cache: cache, now: { epoch })
        thread.suppressesDiskCache = { revealed.withLock { $0 } }

        let wireEntry = try JSONDecoder.wire.decode(
            ThreadWireEntry.self,
            from: Data(
                #"{"id":7,"at":"2026-12-24T10:00:00Z","words":"Secret note","answer":"Kept quiet","handed":[],"reactions":[],"refs":[]}"#
                    .utf8))
        thread.adopt([wireEntry])
        await thread.savesWritten()
        // Temporary reveal holds entries in memory only and never writes to `lifelog/life-thread` disk.
        #expect(thread.entries.count == 1)
        #expect(cache.load("thread") == nil)

        // Simulate prior disk cache + ThreadNotificationCache entry, then run background reset cleanup.
        revealed.withLock { $0 = false }
        thread.keep(read: #"{"entries":[]}"#, at: epoch)
        await thread.savesWritten()
        #expect(cache.load("thread") != nil)

        ThreadNotificationCache.keep(
            CachedThreadExchange(
                pushId: "push_secret", origin: lifeA.absoluteString, clientID: "c1", savedAt: epoch,
                matchedEntryId: 7, entries: [wireEntry]),
            in: defaults, now: epoch)
        #expect(
            ThreadNotificationCache.read(
                pushId: "push_secret", origin: lifeA, clientID: "c1", from: defaults, now: epoch) != nil)

        thread.clearRevealedHistory()
        ThreadNotificationCache.clearExchanges(in: defaults)

        #expect(thread.entries.isEmpty)
        #expect(thread.keptRead == nil)
        #expect(cache.load("thread") == nil)
        #expect(
            ThreadNotificationCache.read(
                pushId: "push_secret", origin: lifeA, clientID: "c1", from: defaults, now: epoch) == nil)
    }

    @Test @MainActor func badgeAndHomeGlanceExcludeTemporarilyRevealedAndAffectedMatterCards() throws {
        let hidden = SettingsView.HiddenInLife(
            people: [.init(ref: "person:birch", name: "Birch")],
            matters: [.init(id: "matter_explicit", name: "Explicit")],
            affectedMatters: ["matter_linked"]
        )
        let raw = """
            {
              "items": [
                {
                  "kind": "ask",
                  "ref": "dec_public",
                  "state": "needs_you",
                  "isOpen": true,
                  "requestForOwner": {
                    "ref": "dec_public", "cardVersion": "v1", "group": "agent question",
                    "isWaitingOnOwner": true, "title": "Public ask", "question": "Go?",
                    "asker": "Agent", "matter": { "id": "matter_public", "name": "Public" },
                    "options": [], "clips": [], "likelyPeople": [], "links": []
                  }
                },
                {
                  "kind": "ask",
                  "ref": "dec_explicit",
                  "state": "needs_you",
                  "isOpen": true,
                  "requestForOwner": {
                    "ref": "dec_explicit", "cardVersion": "v1", "group": "agent question",
                    "isWaitingOnOwner": true, "title": "Explicit hidden", "question": "Go?",
                    "asker": "Agent", "matter": { "id": "matter_explicit", "name": "Explicit" },
                    "options": [], "clips": [], "likelyPeople": [], "links": []
                  }
                },
                {
                  "kind": "ask",
                  "ref": "dec_affected",
                  "state": "needs_you",
                  "isOpen": true,
                  "requestForOwner": {
                    "ref": "dec_affected", "cardVersion": "v1", "group": "agent question",
                    "isWaitingOnOwner": true, "title": "Linked to Birch", "question": "Go?",
                    "asker": "Agent", "matter": { "id": "matter_linked", "name": "Shared deal" },
                    "options": [], "clips": [], "likelyPeople": [], "links": []
                  }
                }
              ]
            }
            """
        let read = try ThreadRead.parsed(raw)
        let cards = ThreadRequests(cache: nil)
        cards.read.apply(.succeeded(read, epoch))

        // App icon badge count excludes both explicit hidden matters and person-linked `affectedMatters`.
        let badge = cards.waitingCount(isDiscarded: { _ in false }, isHidden: { hidden.hides(card: $0) })
        #expect(badge == 1)

        // HomeGlance excludes the exact same hidden and affected-matter cards.
        let glanceCards = HomeGlance.waiting(
            in: read,
            isGone: { item in item.requestForOwner.map(hidden.hides(card:)) == true },
            make: { HomeGlance.Card(ref: $0.ref, title: $0.title, face: .init(), link: nil) })
        #expect(glanceCards.map(\.ref) == ["dec_public"])
    }

    @Test @MainActor func backgroundResetDismissesHiddenPagesChildPagesModalsAndHiddenSettingsPath() {
        enum TestPage: TabbedPage, Equatable {
            case publicProfile
            case hiddenMatter
            case fileOverHidden
            case publicChat
            case hiddenChat
            case settingsSheet
            case hiddenChatInfo

            var tab: AppTab? {
                switch self {
                case .publicChat, .hiddenChat: .messaging
                default: nil
                }
            }
            var isPushed: Bool {
                switch self {
                case .settingsSheet, .hiddenChatInfo: false
                default: true
                }
            }
            var isFieldPage: Bool { true }
            var askID: UUID? { nil }
            var hidesTabs: Bool { false }
            var modalNavigation: ModalNavigation? { self == .settingsSheet ? .settings : nil }
        }

        let pages = TabbedPages<TestPage>(drop: { _ in })
        pages.open(.publicProfile)
        pages.open(.hiddenMatter)
        pages.open(.fileOverHidden)
        pages.open(.publicChat)
        pages.open(.hiddenChat)
        pages.open(.settingsSheet)
        pages.settingsPath = [.init(.area(.privacy)), .init(.privacy(.hidden))]
        pages.open(.hiddenChatInfo)

        let dismissed = pages.dismissPages(
            where: { $0 == .hiddenMatter || $0 == .hiddenChat || $0 == .hiddenChatInfo },
            popHiddenSettingsPath: { $0 == .privacy(.hidden) })

        #expect(dismissed)
        #expect(pages.lifePath.map(\.what) == [.publicProfile])
        #expect(pages.messagingPath.map(\.what) == [.publicChat])
        #expect(pages.modals.map(\.what) == [.settingsSheet])
        #expect(pages.settingsPath.map(\.page) == [.area(.privacy)])
    }
}
