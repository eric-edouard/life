import Foundation
import Testing
@testable import LifeWire

@Suite("HomeGlanceStore")
struct HomeGlanceStoreTests {
    private let now = Date(timeIntervalSince1970: 1_800_000_000)
    private let target = PairingTarget(origin: URL(string: "https://a.example")!, clientID: "c1")
    private let folder = FileManager.default.temporaryDirectory.appending(path: "home-glance-\(UUID().uuidString)")
    private var store: HomeGlanceStore { HomeGlanceStore(in: folder) }
    private var event: HomeGlance.Event {
        .init(title: "Piano lesson", startsAt: now.addingTimeInterval(5 * 3600), location: nil)
    }

    private func ago(_ minutes: Double) -> Date { now.addingTimeInterval(-minutes * 60) }

    private func cards(_ refs: [String], read: Double = 0) -> HomeGlance.Cards {
        .init(readAt: ago(read), cards: refs.map { .init(ref: $0, title: $0, face: .init(), link: nil) })
    }

    private func glance(_ refs: [String], read: Double = 0, work: [String]? = nil) -> HomeGlance {
        var glance = HomeGlance(for: target)
        glance.cards = cards(refs, read: read)
        glance.work = work.map { .init(readAt: ago(read), doing: $0) }
        return glance
    }

    // MARK: News

    @Test("work under way alone is never worth a reload, but is kept for the next look")
    func workIsNoNews() throws {
        let drawn = glance(["a"], work: ["Booking"])
        #expect(!glance(["a"], work: ["Paying"]).isNews(over: drawn, at: now))
        #expect(!glance(["a"], work: []).isNews(over: drawn, at: now))
        #expect(glance(["b"], work: ["Booking"]).isNews(over: drawn, at: now))
        defer { store.clear() }
        store.saveDrawn(drawn)
        let kept = try #require(
            store.keep(for: target, now: now, reloaded: nil) { $0 = glance(["a"], work: ["Paying"]) })
        #expect(!kept.isNews)
        #expect(store.load()?.work?.doing == ["Paying"])
    }

    @Test("a fresh copy is news once the drawn one is past its last look, though both still show the same")
    func pastItsLastLook() {
        let (fresh, late) = (glance(["a"]), glance(["a"], read: 55))
        #expect(fresh.shown(at: now) == late.shown(at: now))
        #expect(fresh.isNews(over: late, at: now))
        #expect(!fresh.isNews(over: glance(["a"], read: 45), at: now))
        // One already shown as old.
        #expect(fresh.isNews(over: glance(["a"], read: 70), at: now))
        // As late itself, it would change nothing.
        #expect(!late.isNews(over: late, at: now))
    }

    @Test("a copy that could not be read at the start keeps its event when the cards are read")
    func readWhenNeeded() throws {
        defer { store.clear() }
        // Made before the first unlock: there is no file to read yet.
        let early = store
        #expect(early.load() == nil)
        _ = store.keep(for: target, now: now, reloaded: nil) { $0.nextEvent = .init(readAt: now, event: event) }
        _ = early.keep(for: target, now: now, reloaded: nil) { $0.cards = cards(["a"]) }
        let kept = try #require(early.load())
        #expect(kept.nextEvent?.event == event)
        #expect(kept.cards?.first.map(\.ref) == ["a"])
    }

    // MARK: What stays on the phone

    @Test("another pairing's copy is left behind, never added to")
    func anotherPairing() throws {
        defer { store.clear() }
        _ = store.keep(for: target, now: now, reloaded: nil) { $0.nextEvent = .init(readAt: now, event: event) }
        let other = PairingTarget(origin: target.origin, clientID: "c2")
        let kept = try #require(store.keep(for: other, now: now, reloaded: nil) { $0.cards = cards(["b"]) })
        #expect(kept.glance.nextEvent == nil)
        #expect(kept.lastReadAt == nil)
        #expect(store.load()?.isFrom(other) == true)
    }

    @Test("a widget that draws nothing deletes the copy it drew before, and clearing deletes both")
    func nothingStays() {
        let files = { (try? FileManager.default.contentsOfDirectory(atPath: folder.path()).sorted()) ?? [] }
        store.saveDrawn(glance(["a"]))
        _ = store.keep(for: target, now: now, reloaded: nil) { $0.cards = cards(["b"]) }
        #expect(files() == ["home-glance-drawn.json", "home-glance.json"])
        store.saveDrawn(nil)
        #expect(files() == ["home-glance.json"])
        store.saveDrawn(glance(["a"]))
        store.clear()
        #expect(files().isEmpty)
    }
}
