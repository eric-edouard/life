import Foundation
import LifeActions
import LifeWire
import Testing

struct VaultLoginVisitTests {
    private static let home = PairedLife(origin: URL(fileURLWithPath: "/computer"), clientID: "one", generation: 1)

    @Test func aReadFinishingAfterLockCannotReopenOrReplaceANewerAttempt() throws {
        var visit = VaultLoginVisit()
        visit.begin(pairing: Self.home)
        let first = try #require(visit.checking)
        visit.lock()
        visit.open(first, pairing: Self.home)
        #expect(visit.opened == nil)
        visit.begin(pairing: Self.home)
        let second = try #require(visit.checking)
        visit.open(first, pairing: Self.home)
        #expect(visit.checking == second)
        #expect(visit.opened == nil)
        visit.open(second, pairing: Self.home)
        #expect(visit.opened == second)
        visit.lock()
        #expect(visit.opened == nil)
    }

    @Test func anotherPairingCannotReuseAnOwnerCheck() throws {
        var visit = VaultLoginVisit()
        visit.begin(pairing: Self.home)
        let attempt = try #require(visit.checking)
        let pairedAgain = PairedLife(origin: Self.home.origin, clientID: Self.home.clientID, generation: 2)
        visit.open(attempt, pairing: pairedAgain)
        #expect(visit.opened == nil)
        visit.open(attempt, pairing: nil)
        #expect(visit.opened == nil)
    }
}
