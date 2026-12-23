import Foundation
import Observation
import Synchronization
import Testing
@testable import LifeReadState
@testable import LifeWire

private final class ReadSnapshot: Sendable, VersionedRead {
    let version: String? = "v1"
}

@MainActor struct ReadStoreTests {
    @Test func unchangedPreservesIdentityAndSkipsDecoding() async {
        let store = ReadStore<ReadSnapshot>(generation: PairingGeneration())
        let held = ReadSnapshot()
        store.apply(.succeeded(held, .distantPast))
        let decodes = Mutex(0)
        let publications = Mutex(0)
        withObservationTracking {
            _ = store.value
        } onChange: {
            publications.withLock { $0 += 1 }
        }
        let outcome = await store.read(
            now: { Date() },
            parse: { _ in
                decodes.withLock { $0 += 1 }; return ReadSnapshot()
            },
            fetch: { version in
                #expect(version == "v1")
                return #"{"version":"v1","unchanged":true}"#
            })
        #expect(outcome == .succeeded)
        #expect(store.value === held)
        #expect(decodes.withLock { $0 } == 0)
        #expect(publications.withLock { $0 } == 0)
    }

    /// Regression case `checked-hours-ago` (23 Dec 2026): "Check now" answered "unchanged" kept saying "Checked 3 hours ago".
    /// `loadedAt` stays, so a look for news only stays quiet.
    @Test func unchangedMovesTheConfirmedTimeAndNotTheLoadedOne() async {
        let store = ReadStore<ReadSnapshot>(generation: PairingGeneration())
        let loaded = Date(timeIntervalSince1970: 1000)
        let checked = loaded.addingTimeInterval(3 * 3600)
        store.apply(.succeeded(ReadSnapshot(), loaded))
        #expect(store.confirmedAt() == loaded)
        let redraws = Mutex(0)
        withObservationTracking {
            _ = store[""]
        } onChange: {
            redraws.withLock { $0 += 1 }
        }
        await store.read(
            now: { checked }, parse: { _ in ReadSnapshot() }, fetch: { _ in #"{"version":"v1","unchanged":true}"# })
        #expect(store.confirmedAt() == checked)
        #expect(store[""].loadedAt == loaded)
        #expect(redraws.withLock { $0 } == 0)
        await store.read(
            now: { checked.addingTimeInterval(60) }, parse: { _ in ReadSnapshot() },
            fetch: { _ in throw MCPError.unreachable })
        #expect(store.confirmedAt() == checked)
        let news = checked.addingTimeInterval(120)
        store.apply(.succeeded(ReadSnapshot(), news))
        #expect(store.confirmedAt() == news)
        store.startOver()
        #expect(store.confirmedAt() == nil)
    }

    @Test func keyedReadsKeepFortyAndRetainTheNewestKey() {
        let store = ReadStore<Int>(generation: PairingGeneration(), capacity: 40)
        for i in 0..<100 { store.apply(.succeeded(i, Date(timeIntervalSince1970: Double(i))), key: String(i)) }
        #expect(store.pages.count == 40)
        #expect(store["99"].value == 99)
        #expect(store["0"].value == nil)
        store.startOver()
        #expect(store.pages.isEmpty)
    }

    @Test func pairingChangeFencesAnInflightSuccessAndFailure() async {
        let generation = PairingGeneration()
        let store = ReadStore<Int>(generation: generation)
        let outcome = await store.read(
            now: { Date() }, parse: { _ in 1 },
            fetch: { _ in
                await generation.next()
                return "1"
            })
        #expect(outcome == .stalePairing)
        #expect(store.value == nil)
    }
}
