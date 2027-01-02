import Foundation
import LifeActions
import LifeWire
import Testing

struct BackupKeyRevealTests {
    private static let home = PairedLife(origin: URL(fileURLWithPath: "/computer"), clientID: "one", generation: 1)
    private static let pairedAgain = PairedLife(origin: home.origin, clientID: "one", generation: 2)
    private static let other = PairedLife(origin: URL(fileURLWithPath: "/other"), clientID: "two", generation: 2)

    private func noRead(_: String) -> String? {
        Issue.record("Read a key without an active owner check")
        return nil
    }

    @Test(arguments: [nil, BackupKeyRevealTests.home] as [PairedLife?])
    func aSystemPromptMayReturnBeforeTheAppIsActive(_ pairing: PairedLife?) throws {
        var reveal = BackupKeyReveal(canKeep: true)
        reveal.resume(pairing: pairing, read: noRead)
        let token = try #require(reveal.begin("a", pairing: pairing))
        reveal.pause(background: false)
        reveal.finish(token, passed: true, pairing: pairing, read: noRead)
        #expect(reveal.shown == nil)
        reveal.resume(pairing: pairing) { $0 == "a" ? "example" : nil }
        #expect(reveal.shown?.key == "example")
        reveal.pause(background: false)
        reveal.resume(pairing: pairing, read: noRead)
        #expect(reveal.shown == nil)
    }

    @Test(arguments: [nil, BackupKeyRevealTests.pairedAgain, BackupKeyRevealTests.other] as [PairedLife?])
    func anotherPairingCannotUseTheOwnersCheck(_ next: PairedLife?) throws {
        var reveal = BackupKeyReveal(canKeep: true)
        reveal.resume(pairing: Self.home, read: noRead)
        let first = try #require(reveal.begin("a", pairing: Self.home))
        reveal.finish(first, passed: true, pairing: next, read: noRead)
        let second = try #require(reveal.begin("a", pairing: Self.home))
        reveal.pause(background: false)
        reveal.finish(second, passed: true, pairing: Self.home, read: noRead)
        reveal.resume(pairing: next, read: noRead)
        #expect(reveal.shown == nil)
    }

    @Test func lateChecksDoNothingAfterBackgroundDisappearanceOrAnotherTap() throws {
        var reveal = BackupKeyReveal(canKeep: true)
        reveal.resume(pairing: nil, read: noRead)
        let first = try #require(reveal.begin("a", pairing: nil))
        reveal.pause(background: true)
        reveal.resume(pairing: nil, read: noRead)
        reveal.finish(first, passed: true, pairing: nil, read: noRead)
        let second = try #require(reveal.begin("a", pairing: nil))
        reveal.reset()
        reveal.finish(second, passed: true, pairing: nil, read: noRead)
        let earlier = try #require(reveal.begin("a", pairing: nil))
        let latest = try #require(reveal.begin("b", pairing: nil))
        reveal.finish(earlier, passed: true, pairing: nil, read: noRead)
        reveal.finish(latest, passed: true, pairing: nil) { _ in "example" }
        #expect(reveal.shown?.id == "b")
        reveal.reset()
        #expect(reveal.shown == nil)
    }

    @Test func onlyAnEligiblePhoneWithOwnerApprovalReadsTheKey() throws {
        var mac = BackupKeyReveal(canKeep: false)
        mac.resume(pairing: nil, read: noRead)
        #expect(mac.begin("a", pairing: nil) == nil)
        var reveal = BackupKeyReveal(canKeep: true)
        reveal.resume(pairing: nil, read: noRead)
        let cancelled = try #require(reveal.begin("a", pairing: nil))
        reveal.finish(cancelled, passed: false, pairing: nil, read: noRead)
        #expect(reveal.failure?.reason == .refused)
        let approved = try #require(reveal.begin("a", pairing: nil))
        reveal.finish(approved, passed: true, pairing: nil) { _ in nil }
        #expect(reveal.failure?.reason == .unreadable)
        reveal.reset()
        #expect(reveal.failure == nil)
    }
}
