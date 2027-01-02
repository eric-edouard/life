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
        let started = reveal.begin("a", pairing: pairing)
        let token = try #require(started)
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
        let firstStarted = reveal.begin("a", pairing: Self.home)
        let first = try #require(firstStarted)
        reveal.finish(first, passed: true, pairing: next, read: noRead)
        let secondStarted = reveal.begin("a", pairing: Self.home)
        let second = try #require(secondStarted)
        reveal.pause(background: false)
        reveal.finish(second, passed: true, pairing: Self.home, read: noRead)
        reveal.resume(pairing: next, read: noRead)
        #expect(reveal.shown == nil)
    }

    @Test func lateChecksDoNothingAfterBackgroundDisappearanceOrAnotherTap() throws {
        var reveal = BackupKeyReveal(canKeep: true)
        reveal.resume(pairing: nil, read: noRead)
        let firstStarted = reveal.begin("a", pairing: nil)
        let first = try #require(firstStarted)
        reveal.pause(background: true)
        reveal.resume(pairing: nil, read: noRead)
        reveal.finish(first, passed: true, pairing: nil, read: noRead)
        let secondStarted = reveal.begin("a", pairing: nil)
        let second = try #require(secondStarted)
        reveal.reset()
        reveal.finish(second, passed: true, pairing: nil, read: noRead)
        let earlierStarted = reveal.begin("a", pairing: nil)
        let earlier = try #require(earlierStarted)
        let latestStarted = reveal.begin("b", pairing: nil)
        let latest = try #require(latestStarted)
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
        let cancelledStarted = reveal.begin("a", pairing: nil)
        let cancelled = try #require(cancelledStarted)
        reveal.finish(cancelled, passed: false, pairing: nil, read: noRead)
        #expect(reveal.failure?.reason == .refused)
        let approvedStarted = reveal.begin("a", pairing: nil)
        let approved = try #require(approvedStarted)
        reveal.finish(approved, passed: true, pairing: nil) { _ in nil }
        #expect(reveal.failure?.reason == .unreadable)
        reveal.reset()
        #expect(reveal.failure == nil)
    }
}
