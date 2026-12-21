import Foundation
import Testing

@testable import LifeTransport

struct HostUnlockTests {
    @Test func signsExactlyTheVersionHostAndNonce() throws {
        let challenge = HostUnlock.Challenge(
            host: String(repeating: "01", count: 16), nonce: String(repeating: "ff", count: 32))
        let message = try #require(HostUnlock.messageOf(challenge))
        #expect(message.count == 13 + 16 + 32)
        #expect(message.prefix(13) == Data("life-unlock/2".utf8))
        #expect(message.suffix(32) == Data(repeating: 0xff, count: 32))
    }

    @Test func refusesAWrongSizedOrNonHexChallenge() {
        #expect(HostUnlock.messageOf(.init(host: "01", nonce: String(repeating: "ff", count: 32))) == nil)
        #expect(HostUnlock.messageOf(.init(host: String(repeating: "zz", count: 16), nonce: "")) == nil)
        #expect(HostUnlock.messageOf(.init(host: String(repeating: "0", count: 31), nonce: "")) == nil)
    }

    @Test func hexRoundTrips() {
        #expect(HostUnlock.hexOf(Data([0x04, 0xab, 0x00])) == "04ab00")
    }

    /// The same code the Mac's admin prompt shows (`shortCodeOf` in unlock-mac.ts gives 6686-34 for this key).
    @Test func shortCodeMatchesTheMacs() {
        let key = Data([0x04] + Array(repeating: 0x11, count: 64))
        #expect(HostUnlock.shortCodeOf(key) == "6686-34")
    }
}
